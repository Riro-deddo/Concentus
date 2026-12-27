import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ApiTransportError } from '../server/api-transport.mjs'
import { createCatalog } from '../server/catalog.mjs'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }
import { chooseModel } from '../shared/policy.mjs'

const provider = 'anthropic'
const path = '/api/network/' + provider
const key = (id = provider) => ({ provider: id, apiKey: 'local-key-marker-' + id })
const task = (id = provider) => ({ provider: id, model: cloud[id].models[0], prompt: 'task-marker' })
const runBody = (revision) => ({
  mode: 'single',
  prompt: task().prompt,
  steps: [{ provider, model: task().model }],
  apiApproval: {
    taskId: randomUUID(),
    attemptId: randomUUID(),
    routes: { [provider]: revision },
    part: 0,
    prior: {},
  },
})
const disabled = { enabled: false, autoRefresh: false }
const plain = {
  enabled: true,
  type: 'http',
  host: 'edge.invalid',
  port: 8118,
  auth: false,
  autoRefresh: false,
}
const secure = { ...plain, type: 'https', auth: true, username: 'proxy-login', password: 'proxy-password' }
const secrets = /local-key-marker|proxy-password|proxy-login|task-marker|upstream-marker/
const privateData = /local-key-marker|proxy-password|proxy-login|task-marker|upstream-marker|edge\.invalid/
const reply = ({ id }) => {
  if (id === 'anthropic')
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] })
  if (id === 'openai')
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
    })
  return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
}

function setup({ respond = reply, testTransport, ...options } = {}) {
  const calls = []
  const probes = []
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl() {
      throw Error('Unexpected direct network request')
    },
    transport(url, init, proxy, direct, id) {
      const call = { url, init, proxy, id }
      calls.push(call)
      return respond(call)
    },
    testTransport(proxy, signal, id) {
      probes.push({ proxy, id })
      return testTransport?.(proxy, signal, id)
    },
    ...options,
  })
  const read = (id = provider) => clients.apiSettings(id)
  const act = (action, settings, id = provider) =>
    clients.configureApi(id, { revision: read(id).settings.revision, action, settings })
  const save = (settings, id) => act('save', settings, id)
  return { clients, read, act, save, calls, probes }
}

async function local(t, clients) {
  const desktopSecret = 'd'.repeat(64)
  const library = createCatalog({
    file: null,
    fetchImpl() {
      throw Error('Unexpected catalog access')
    },
  })
  await library.action({ action: 'settings', auto: false, accounts: true })
  await library.start(clients.refreshModels)
  const server = createApp(clients, library, { desktopSecret })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.emit('shutdown')
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  return async (url, body, status = 200, overrides = {}, signal) => {
    const response = await fetch(origin + url, {
      signal,
      method: body === undefined ? 'GET' : 'POST',
      body: JSON.stringify(body),
      headers: {
        origin,
        'x-local-client': '1',
        'x-concentus-desktop': desktopSecret,
        'content-type': 'application/json',
        ...overrides,
      },
    })
    const data = await response.text()
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(data, url.startsWith('/api/network/') ? secrets : privateData)
    assert.equal(response.status, status, data.slice(0, 140))
    return response.headers.get('content-type').includes('ndjson') ? data : JSON.parse(data)
  }
}

test('every cloud provider owns an isolated route, probe, output ceiling and connection identity', async () => {
  const { clients, read, save, act, calls, probes } = setup()
  const providers = Object.keys(cloud)
  for (const id of providers) {
    const { settings } = read(id)
    assert.equal(settings.enabled, false)
    assert.equal(settings.auth, false)
    assert.equal(settings.autoRefresh, false)
    assert.equal(settings.maxCalls, undefined)
    assert.equal(settings.maxOutput, undefined)
    await clients.connect(key(id))
  }
  const versions = new Map(providers.map((id) => [id, clients.connectionRevision(id)]))
  for (const [i, id] of providers.entries()) {
    const config = { ...secure, host: id + '.edge.invalid', maxCalls: i + 1, maxOutput: 100 + i }
    await act('test', config, id)
    assert.equal(clients.connectionRevision(id), versions.get(id))
    assert.equal(read(id).settings.enabled, false)
    const { settings } = await save(config, id)
    assert.doesNotMatch(JSON.stringify(settings), secrets)
    assert.notEqual(clients.connectionRevision(id), versions.get(id))
    versions.set(id, clients.connectionRevision(id))
    await save(config, id)
    assert.equal(read(id).settings.revision, settings.revision)
  }
  assert.equal(calls.length, 0)
  assert.equal(probes.length, providers.length)
  for (const [i, id] of providers.entries()) {
    assert.equal(clients.connectionRevision(id), versions.get(id))
    assert.deepEqual(clients.apiLimits(id), { calls: i + 1, outputTokens: i + 100 })
    assert.equal(await clients.invoke(task(id)), 'ok')
    const { proxy, init, url } = calls[i]
    assert.equal(url, cloud[id].endpoint)
    assert.equal(proxy.host, id + '.edge.invalid')
    assert.deepEqual(probes[i], { id, proxy })
    assert.doesNotMatch(JSON.stringify(proxy), /local-key-marker|task-marker/)
    assert.doesNotMatch(JSON.stringify(init), /edge\.invalid|proxy-login|proxy-password/)
    const field =
      id === 'openai' ? 'max_output_tokens' : id === 'bedrock' ? 'max_completion_tokens' : 'max_tokens'
    assert.equal(JSON.parse(init.body)[field], 100 + i)
  }
  assert.equal(calls.length, providers.length)
  assert.doesNotMatch(JSON.stringify(await clients.discover()), privateData)
  for (const id of ['codex', 'claude', 'openwebui', 'ollama', 'pangu', 'unknown']) {
    assert.equal(read(id), undefined)
    await assert.rejects(clients.configureApi(id, { action: 'save', settings: secure }), { code: 'invalid' })
  }
})

test('local API authenticates reads and writes, tests drafts and keeps credentials out of responses', async (t) => {
  const { clients, probes, calls } = setup()
  const api = await local(t, clients)
  for (const header of [
    { origin: 'https://foreign.invalid' },
    { 'x-local-client': '' },
    { 'x-concentus-desktop': '' },
  ]) {
    await api(path, undefined, 403, header)
    await api(path, { action: 'test', settings: secure }, 403, header)
  }
  await api('/api/network/claude', undefined, 404)
  await api('/api/connect', key())
  const {
    settings: { revision },
  } = await api(path)
  await api(path, { revision, action: 'test', settings: secure })
  assert.equal((await api(path)).settings.enabled, false)
  assert.equal(probes.length, 1)
  const saved = await api(path, { revision, action: 'save', settings: secure })
  assert.equal(saved.settings.hasCredentials, true)
  assert.doesNotMatch(JSON.stringify(saved.client), privateData)
  await api(path, { revision, action: 'clear' }, 409)
  await api('/api/clients')
  await api('/api/clients/refresh', { accounts: true })
  assert.equal(calls.length, 0)
  const run = runBody(saved.settings.revision)
  const log = await api('/api/run', run)
  assert.match(log, /"output":"ok"/)
  await api('/api/run', run, 400)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].proxy.password, secure.password)
  const cleared = await api(path, { action: 'clear', revision: saved.settings.revision })
  assert.equal(cleared.settings.host, '')
  assert.equal(cleared.settings.hasCredentials, false)
  assert.equal(cleared.client.status, 'ready')
  await api('/api/run', runBody(saved.settings.revision), 400)
  assert.equal(calls.length, 1)
})

test('save rejects bad routes, mixed credentials and stale forms without changing the current connection', async () => {
  const { clients, read, save, calls, probes } = setup()
  await clients.connect(key())
  const before = await save(secure)
  const revision = clients.connectionRevision(provider)
  for (const host of [
    '',
    '1.2.3.999',
    'https://x',
    'x/y',
    'x:80',
    'x?foo',
    'x#foo',
    'a@b',
    'a..b',
    key().apiKey,
  ]) {
    await assert.rejects(save({ ...secure, host }), { code: 'host' })
  }
  for (const port of [0, 1.5, 65536, '443', null]) {
    await assert.rejects(save({ ...secure, port }), { code: 'port' })
  }
  for (const invalid of [
    { type: 'http' },
    { type: 'socks' },
    { username: 'name:secret' },
    { password: key().apiKey },
    { username: 'missing', password: '' },
    { username: '', password: 'missing' },
    { host: 'new.invalid', username: '', password: '' },
    { apiKey: 'forged' },
    { maxCalls: 0 },
    { maxOutput: 65537 },
  ])
    await assert.rejects(save({ ...secure, ...invalid }))
  assert.deepEqual(read(), before)
  assert.equal(clients.connectionRevision(provider), revision)
  await save({ ...secure, maxOutput: 120 })
  assert.equal(clients.connectionRevision(provider), revision)
  await assert.rejects(
    clients.configureApi(provider, { revision: before.settings.revision, action: 'clear' }),
    { code: 'stale' },
  )
  assert.equal(calls.length + probes.length, 0)
  for (const [host, port] of [
    ['[::1]', 1],
    ['127.0.0.1', 65535],
  ]) {
    const { settings } = await save({ ...plain, host, port })
    assert.equal(settings.host, host === '[::1]' ? '::1' : host)
    assert.equal(settings.port, port)
  }
})

test('a draft cannot probe directly and disabling a proxy does not allow direct background requests', async () => {
  const { clients, save, act, probes, calls } = setup()
  await clients.connect(key())
  for (const action of ['save', 'clear']) {
    await save({ ...plain, autoRefresh: true })
    await assert.rejects(act('test', disabled), { code: 'directTest' })
    assert.equal(probes.length, 0)
    const next = await act(action, action === 'save' ? { ...disabled, autoRefresh: true } : undefined)
    assert.equal(next.settings.autoRefresh, false)
    await clients.refreshModels()
    assert.equal(calls.length, 0)
  }
  await act('test', disabled)
  assert.equal(probes[0].proxy, null)
})

test('disconnecting before a model key is configured also forgets proxy credentials', async () => {
  const { clients, save, read } = setup()
  await save(secure)
  const before = read().settings
  await clients.disconnect(provider)
  assert.equal(read().settings.hasCredentials, false)
  assert.notEqual(before.revision, read().settings.revision)
})

test('disable remembers the endpoint, clear forgets it, and neither operation removes the API key', async () => {
  const { clients, save, act, calls } = setup()
  await clients.connect(key())
  await save(secure)
  const off = await save({ ...disabled, host: 'not/a/host', type: 'bad', port: -1 })
  assert.equal(off.settings.host, secure.host)
  assert.equal(off.settings.port, secure.port)
  assert.equal(off.settings.auth, false)
  assert.equal(off.settings.hasCredentials, false)
  assert.equal(await clients.invoke(task()), 'ok')
  assert.equal(calls[0].proxy, null)
  await save({ ...secure, maxCalls: 2, maxOutput: 500, autoRefresh: true })
  const cleared = await act('clear')
  assert.equal(cleared.settings.enabled, false)
  assert.equal(cleared.settings.host, '')
  assert.equal(cleared.settings.autoRefresh, false)
  assert.deepEqual(clients.apiLimits(provider), { calls: 2, outputTokens: 500 })
  assert.equal(await clients.invoke(task()), 'ok')
  assert.equal(calls[1].proxy, null)
  await save(secure)
  await clients.disconnect(provider)
  await assert.rejects(act('test', { ...secure, username: '', password: '' }), { code: 'credentials' })
})

test('restarts require new proxy credentials, malformed storage never selects a direct network', async (t) => {
  const networkDir = await mkdtemp(join(tmpdir(), 'concentus-api-tests-'))
  const file = join(networkDir, provider + '.json')
  t.after(async () => {
    await unlink(file)
    await rmdir(networkDir)
  })
  const first = setup({ networkDir })
  await first.clients.connect(key())
  await first.save(secure)
  await first.clients.clear()
  assert.doesNotMatch(await readFile(file, 'utf8'), secrets)
  const next = setup({ networkDir })
  assert.equal(next.read().client.status, 'missing')
  assert.equal(next.read().settings.enabled, true)
  assert.equal(next.read().settings.hasCredentials, false)
  await next.clients.connect(key())
  await assert.rejects(next.clients.invoke(task()), { code: 'credentials' })
  assert.equal(next.calls.length, 0)
  await next.save(secure)
  await next.clients.invoke(task())
  assert.equal(next.calls[0].proxy.host, secure.host)
  await next.clients.clear()
  await writeFile(file, '{broken', 'utf8')
  const broken = setup({ networkDir })
  await broken.clients.connect(key())
  assert.equal(broken.read().settings.corrupt, true)
  await assert.rejects(broken.clients.invoke(task()), { code: 'corrupt' })
  await assert.rejects(broken.act('test', disabled), { code: 'corrupt' })
  assert.equal(broken.calls.length + broken.probes.length, 0)
  await broken.act('clear')
  await broken.clients.invoke(task())
  assert.equal(broken.calls[0].proxy, null)
})

test('restarting preserves rate limits and refusals until expiry or explicit recovery', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const networkDir = await mkdtemp(join(tmpdir(), 'concentus-api-restart-'))
  const file = join(networkDir, provider + '.json')
  t.after(async () => {
    await unlink(file)
    await rmdir(networkDir)
  })
  const first = setup({
    networkDir,
    respond: () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
  })
  await first.clients.connect(key())
  await first.save(plain)
  await assert.rejects(first.clients.invoke(task()), { code: 'api429' })
  await first.clients.clear()
  const next = setup({ networkDir, respond: () => new Response(null, { status: 403 }) })
  await next.clients.connect(key())
  assert.equal(next.read().settings.retryAt, Date.now() + 60000)
  await assert.rejects(next.clients.invoke(task()), { code: 'cooldown' })
  assert.equal(next.calls.length, 0)
  t.mock.timers.tick(61000)
  await assert.rejects(next.clients.invoke(task()), { code: 'api403' })
  assert.equal(next.calls.length, 1)
  await next.clients.clear()
  const last = setup({ networkDir })
  await last.clients.connect(key())
  assert.equal(last.read().settings.paused, true)
  await assert.rejects(last.clients.invoke(task()), { code: 'api403' })
  await last.act('resume')
  assert.equal(last.calls.length, 0)
  await last.clients.invoke(task())
  assert.equal(last.calls[0].proxy.host, plain.host)
  assert.doesNotMatch(await readFile(file, 'utf8'), secrets)
})

test('revoking background discovery stops pagination before the next network request', async () => {
  let allowed = true
  const { clients, save, calls, read } = setup({
    discoverAccounts: () => allowed,
    respond: () => {
      allowed = false
      return Response.json({ data: [{ id: 'partial-model' }], has_more: true, last_id: 'next' })
    },
  })
  await clients.connect(key())
  await save({ ...plain, autoRefresh: true })
  await clients.refreshModels()
  assert.equal(calls.length, 1)
  assert.equal(read().client.accountModels, undefined)
})

test('the public OpenRouter catalog follows its own route and external logos stay local across providers', async (t) => {
  const catalogs = [],
    logos = [],
    canceled = [],
    other = []
  let broken = false
  const iconCache = {
    load: async () => {},
    status: () => ({ active: false }),
    refresh: () => logos.push('requested'),
    cancel: () => canceled.push(true),
  }
  const { clients, save, act } = setup({
    cancelIconSync: iconCache.cancel,
    respond: ({ url, init, proxy, id }) => {
      catalogs.push({ url, init, proxy, id })
      if (broken) throw new ApiTransportError('PROXY_UNAVAILABLE')
      const data = Array.from({ length: 55 }, (_, i) => ({
        id: 'example/model-' + i,
        name: 'Example ' + i,
        canonical_slug: 'example/model-' + i,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      }))
      return Response.json({ data })
    },
  })
  let now = Date.now()
  const library = createCatalog({
    file: null,
    iconCache,
    now: () => now,
    routerFetch: clients.fetchDirectory,
    localIcons: clients.localIcons,
    fetchImpl: async (url, init) => {
      other.push({ url, init })
      throw Error('no access')
    },
  })
  t.after(() => library.close())
  await library.action({ action: 'settings', auto: false })
  await library.start(clients.refreshModels)
  async function sync() {
    now += 31_000
    await library.action({ action: 'refresh' })
  }
  await sync()
  assert.equal(logos.length, 1)
  await save(plain)
  assert.ok(canceled.length)
  assert.equal(catalogs[0].init.signal.aborted, false)
  await sync()
  assert.equal(catalogs[1].proxy, null)
  assert.equal(library.snapshot().iconSync.localOnly, true)
  await save(secure, 'openrouter')
  assert.equal(catalogs[1].init.signal.aborted, true)
  await sync()
  assert.equal(catalogs[2].proxy.password, secure.password)
  await clients.connect(key('openrouter'))
  broken = true
  await sync()
  assert.equal(catalogs.length, 4)
  for (const { url, init, proxy, id } of catalogs.slice(2)) {
    assert.equal(id, 'openrouter')
    assert.equal(url, 'https://openrouter.ai/api/v1/models')
    assert.equal(proxy.host, secure.host)
    assert.equal(init.method, 'GET')
    assert.deepEqual(init.headers, { Accept: 'application/json' })
    assert.doesNotMatch(JSON.stringify(init), secrets)
  }
  assert.equal(library.snapshot().source, 'openrouter')
  await clients.disconnect('openrouter')
  await sync()
  assert.equal(catalogs.length, 4)
  assert.equal(other.length, 2)
  for (const { url, init } of other) {
    assert.equal(new URL(url).hostname, 'raw.githubusercontent.com')
    assert.doesNotMatch(JSON.stringify(init), privateData)
  }
  assert.equal(logos.length, 1)
  await act('clear', undefined, 'openrouter')
  assert.equal(library.snapshot().iconSync.localOnly, true)
  await act('clear')
  assert.equal(library.snapshot().iconSync.localOnly, false)
})

test('resuming a denied OpenRouter listing cannot resurrect previously listed permissions', async () => {
  const id = 'openrouter'
  let denied = false
  const { clients, act, read, save } = setup({
    respond: () =>
      denied
        ? new Response(null, { status: 403 })
        : Response.json({
            data: [
              {
                id: 'test/allowed',
                name: 'Allowed',
                canonical_slug: 'test/allowed',
                architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              },
            ],
          }),
  })
  await clients.connect(key(id))
  await act('query', undefined, id)
  assert.deepEqual(read(id).client.verifiedModels, ['test/allowed'])
  await save(plain, id)
  denied = true
  await assert.rejects(act('query', undefined, id), { code: 'api403' })
  await act('resume', undefined, id)
  assert.equal(read(id).client.accountModels, undefined)
  assert.deepEqual(read(id).client.verifiedModels, [])
})

test('explicit discovery and periodic refresh are separate permissions per account', async (t) => {
  const { clients, calls, save, read } = setup({
    respond: () => Response.json({ data: [{ id: 'visible-model' }] }),
  })
  const api = await local(t, clients)
  await api('/api/connect', key())
  await api('/api/connect', key('deepseek'))
  await save(plain)
  await save({ ...secure, autoRefresh: true }, 'deepseek')
  assert.equal(calls.length, 0)
  await api('/api/clients/refresh', { accounts: true })
  assert.deepEqual(
    calls.map((x) => x.id),
    ['deepseek'],
  )
  assert.equal(calls[0].proxy.password, secure.password)
  await api(path, { revision: read().settings.revision, action: 'query' })
  assert.deepEqual(
    calls.map((x) => x.id),
    ['deepseek', provider],
  )
  assert.equal(calls[1].proxy.type, plain.type)
  assert.deepEqual(read().client.accountModels, ['visible-model'])
  await assert.rejects(save({ ...plain, autoRefresh: true }, 'qwen'), { code: 'invalid' })
})

for (const action of ['pause', 'save', 'disconnect']) {
  test('during pagination ' + action + ' cancels the old route and ignores late pages', async () => {
    const deferred = Promise.withResolvers()
    const { clients, act, read, calls, save } = setup({ respond: () => deferred.promise })
    await clients.connect(key())
    await save(plain)
    const query = act('query')
    assert.equal(calls.length, 1)
    if (action === 'disconnect') await clients.disconnect(provider)
    else if (action === 'save') await save(secure)
    else await act('pause')
    assert.equal(calls[0].init.signal.aborted, true)
    deferred.resolve(Response.json({ data: [{ id: 'old-model' }], has_more: true, last_id: 'next' }))
    await assert.rejects(query)
    assert.equal(calls.length, 1)
    assert.equal(read().client.accountModels, undefined)
    assert.equal(read().client.discoveryError, undefined)
  })
}

for (const [status, code] of [
  [401, 'api401'],
  [402, 'api402'],
  [403, 'api403'],
  [429, 'api429'],
  [400, 'spending'],
]) {
  test(
    'provider error ' + status + ' preserves only authorized state and does not replay requests',
    async () => {
      const { clients, read, calls, act, save } = setup({
        respond: () =>
          Response.json(
            { error: { message: 'upstream-marker spending limit' } },
            {
              status,
              headers: { 'retry-after': '600' },
            },
          ),
      })
      await clients.connect(key())
      await save(plain)
      const prior = Date.now()
      await assert.rejects(clients.invoke(task()), { code })
      const { client, settings } = read()
      assert.doesNotMatch(JSON.stringify(client), privateData)
      assert.equal(settings.enabled, true)
      assert.equal(client.status, status === 401 ? 'missing' : 'configured')
      if (status === 429) {
        assert.ok(settings.retryAt >= prior + 600000)
        assert.throws(() => chooseModel(task(), [], [client]))
        assert.throws(() => chooseModel({ ...task(), policy: 'latest' }, [task()], [client]))
        await save({ ...plain, port: 9012 })
        assert.equal(read().settings.retryAt, settings.retryAt)
        await assert.rejects(clients.invoke(task()), { code: 'cooldown' })
      } else if (status !== 401) {
        assert.equal(settings.paused, true)
        await assert.rejects(clients.invoke(task()), { code })
        await act('resume')
        assert.equal(read().settings.reason, undefined)
      } else await assert.rejects(clients.invoke(task()), /API Key/)
      assert.equal(calls.length, 1)
    },
  )
}

test('proxy 407 never erases a valid provider key, and unexpected errors are redacted', async (t) => {
  const { clients, save, read, calls } = setup({
    respond() {
      throw new ApiTransportError('PROXY_AUTH')
    },
    testTransport() {
      throw Error('upstream-marker ' + secure.password)
    },
  })
  const api = await local(t, clients)
  await clients.connect(key())
  await save(secure)
  const { revision } = read().settings
  const probe = await api(path, { revision, action: 'test', settings: secure }, 400)
  assert.equal(probe.code, 'proxy')
  const query = await api(path, { revision, action: 'query' }, 400)
  assert.equal(query.code, 'proxyAuth')
  await assert.rejects(clients.invoke(task()), { code: 'proxyAuth' })
  assert.equal(calls.length, 2)
  assert.equal(read().client.status, 'configured')
  assert.equal(read().settings.revision, revision)
})

test('a billing-specific 429 without Retry-After pauses until the user checks their budget', async () => {
  const { clients, read, calls, save, act } = setup({
    respond: () =>
      Response.json(
        { error: { message: 'Account spending limit exceeded upstream-marker' } },
        { status: 429 },
      ),
  })
  await clients.connect(key())
  await save(secure)
  await assert.rejects(clients.invoke(task()), { code: 'spending' })
  assert.equal(read().settings.paused, true)
  assert.equal(read().settings.retryAt, 0)
  assert.doesNotMatch(JSON.stringify(read().client), privateData)
  await act('clear')
  await assert.rejects(clients.invoke(task()), { code: 'spending' })
  assert.equal(calls.length, 1)
  await act('resume')
  assert.equal(read().settings.paused, false)
  assert.equal(calls.length, 1)
})

test('a running task blocks duplicate sends and network changes but allows immediate pause', async (t) => {
  const started = Promise.withResolvers()
  const deferred = Promise.withResolvers()
  const { clients, read, save, calls } = setup({
    respond() {
      started.resolve()
      return deferred.promise
    },
  })
  const api = await local(t, clients)
  await clients.connect(key())
  await save(plain)
  const { revision } = read().settings
  const body = runBody(revision)
  const run = api('/api/run', body)
  await Promise.race([started.promise, run.then(() => assert.fail('task never reached the transport'))])
  try {
    await api('/api/run', body, 400)
    assert.equal(calls.length, 1)
    const denied = await api(path, { action: 'clear', revision }, 409)
    assert.equal(denied.code, 'busy')
    const paused = await api(path, { action: 'pause', revision })
    assert.equal(paused.settings.paused, true)
    assert.equal(calls[0].init.signal.aborted, true)
  } finally {
    deferred.resolve(Response.json({ error: 'upstream-marker' }, { status: 401 }))
  }
  await run
  assert.equal(read().client.status, 'configured')
  assert.equal(calls.length, 1)
})

test('closing the HTTP request aborts the active transport and does not authorize a repeated attempt', async (t) => {
  const started = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  const { clients, read, calls, save } = setup({
    respond({ init }) {
      started.resolve()
      return new Promise((resolve, reject) =>
        init.signal.addEventListener(
          'abort',
          () => {
            cancelled.resolve()
            reject(init.signal.reason)
          },
          { once: true },
        ),
      )
    },
  })
  const api = await local(t, clients)
  await clients.connect(key())
  await save(secure)
  const stop = new AbortController()
  const body = runBody(read().settings.revision)
  const run = api('/api/run', body, 200, {}, stop.signal)
  await Promise.race([started.promise, run.then(() => assert.fail('task never started'))])
  stop.abort()
  await assert.rejects(run, { name: 'AbortError' })
  await cancelled.promise
  await api('/api/run', body, 400)
  assert.equal(calls.length, 1)
})

test('a transport loss keeps the reserved call on later steps of the same approved task', async (t) => {
  const { clients, read, calls, save } = setup({
    respond() {
      throw new ApiTransportError('API_INTERRUPTED')
    },
  })
  const api = await local(t, clients)
  await clients.connect(key())
  await save({ ...secure, maxCalls: 1 })
  const run = runBody(read().settings.revision)
  const probe = { steps: run.steps, apiApproval: run.apiApproval }
  assert.deepEqual(await api('/api/connection-plan', probe), { ready: true })
  assert.deepEqual(await api('/api/connection-plan', probe), { ready: true })
  const spent = await api(
    '/api/connection-plan',
    {
      ...probe,
      apiApproval: { ...run.apiApproval, prior: { anthropic: 1 } },
    },
    400,
  )
  assert.match(spent.error, /调用上限.*剩余 0 次/)
  assert.equal(calls.length, 0)
  const first = await api('/api/run', run)
  assert.match(first, /"apiCalls":\{"anthropic":1\}/)
  await api('/api/run', run, 400)
  const second = await api('/api/run', { ...run, apiApproval: { ...run.apiApproval, part: 1 } }, 400)
  assert.match(second.error, /调用上限.*剩余 0 次/)
  const stale = await api(
    '/api/connection-plan',
    {
      ...probe,
      apiApproval: { ...run.apiApproval, part: 1 },
    },
    400,
  )
  assert.match(stale.error, /调用上限.*剩余 0 次/)
  const preview = await api('/api/budget-preview', {
    ...run,
    apiPrior: { anthropic: 1 },
    limits: { calls: 1 },
  })
  assert.match(preview.error, /调用上限.*剩余 0 次/)
  assert.equal(calls.length, 1)
})
