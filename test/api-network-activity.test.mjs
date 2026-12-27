import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCatalog } from '../server/catalog.mjs'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'
import { createNetworkActivity, syncReceipts } from '../server/network-activity.mjs'
import { refreshAccount } from '../server/discovery.mjs'
import { createWebUI } from '../server/openwebui.mjs'
import { createPangu } from '../server/pangu.mjs'

const pause = { action: 'settings', auto: false, accounts: false, icons: false }
const native = { discover: async () => [] }
const blocked = () => assert.fail('Unexpected network access')
const headers = { 'x-local-client': '1', 'content-type': 'application/json' }

test('API list receipts separate HTTP completion, validated application and rejection without keeping payloads', async () => {
  const monitor = createNetworkActivity()
  const session = { key: 'local-example' }
  const refresh = (data, status = 200) => {
    delete session.lastCheck
    return refreshAccount(
      'deepseek',
      session,
      () => monitor.run('list', 'deepseek', 'current', 'manual', async () => Response.json(data, { status })),
      true,
      monitor,
    )
  }
  await refresh({ data: [{ id: 'example-model' }] })
  const success = syncReceipts([monitor]).accounts
  assert.equal(success.application, 'applied')
  assert.ok(success.appliedAt > 0 && success.appliedAt % 60000 === 0)
  await refresh({ error: 'invalid-list-marker' })
  const second = syncReceipts([monitor]).accounts
  assert.equal(second.failed, false)
  assert.equal(second.application, 'invalid')
  assert.equal(second.appliedAt, success.appliedAt)
  assert.deepEqual(session.accountModels, ['example-model'])
  await refresh({}, 503)
  assert.equal(syncReceipts([monitor]).accounts.application, 'unavailable')
  assert.equal(syncReceipts([monitor]).accounts.failed, true)
  monitor.accountResult('arbitrary')
  assert.doesNotMatch(JSON.stringify(syncReceipts([monitor])), /example|invalid-list-marker|arbitrary/)
})
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'concentus-activity-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function serve(t, clients, library) {
  const app = createApp(clients, library, { dataDir: await directory(t) })
  t.after(() => {
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const origin = 'http://127.0.0.1:' + app.address().port
  return (resource, body) =>
    fetch(origin + '/api/' + resource, {
      headers: { ...headers, origin },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    })
}

test('activity retains only bounded counters, never arbitrary labels, errors or references', async () => {
  const monitor = createNetworkActivity()
  const values = ['model', 'deepseek', 'proxy', 'manual']
  const release = Promise.withResolvers()
  const a = monitor.queue(...values)
  const b = monitor.queue(...values)
  assert.equal(monitor.snapshot()[0].queued, 2)
  a.cancel()
  a.cancel()
  await assert.rejects(a.run(blocked))
  const pending = b.run(() => release.promise)
  b.cancel()
  assert.deepEqual(monitor.snapshot(), [
    {
      purpose: 'model',
      destination: 'deepseek',
      path: 'proxy',
      initiator: 'manual',
      queued: 0,
      inFlight: 1,
      started: 1,
      stopped: 1,
      failed: 0,
    },
  ])
  monitor.snapshot()[0].inFlight = 123
  for (let i = 0; i < values.length; i++)
    assert.equal(monitor.queue(...values.with(i, 'fixture-raw-identifier')), undefined)
  for (const id of [
    'github',
    'publishers',
    'geojs',
    'analysis',
    'openwebui',
    'pangu',
    'codex',
    'ollama',
    'deepseek',
    'openrouter',
  ]) {
    for (const path of ['current', 'proxy', 'device', 'independent', 'client']) {
      for (const cause of ['manual', 'background', 'update'])
        await monitor.run('list', id, path, cause, async () => 'fixture-secret')
    }
  }
  assert.equal(monitor.snapshot().length, 128)
  assert.equal(monitor.snapshot().find((r) => r.purpose === 'model').inFlight, 1)
  release.reject(Error('fixture-upstream-raw'))
  await assert.rejects(pending, /fixture/)
  assert.equal(monitor.snapshot().find((r) => r.purpose === 'model').inFlight, 0)
  assert.doesNotMatch(JSON.stringify(monitor.snapshot()), /fixture/)
  assert.deepEqual(createNetworkActivity().snapshot(), [])
})

test('a stale task fails at the service even if the approval window has not refreshed', async (t) => {
  const clients = createConnections({ native, fetchImpl: blocked, transport: blocked })
  const request = await serve(t, clients)
  const provider = 'deepseek'
  await clients.connect({ provider, apiKey: 'synthetic-account-one' })
  const { routeStamp } = await (await request('clients')).json()
  assert.match(routeStamp, /^[a-f0-9]{64}$/)
  await clients.connect({ provider, apiKey: 'synthetic-account-two' })
  const task = {
    routeStamp,
    mode: 'single',
    prompt: 'review a paragraph',
    language: 'en',
    demo: false,
    steps: [{ provider, model: 'deepseek-chat', instruction: '' }],
  }
  const stale = await request('run', task)
  assert.equal(stale.status, 400)
  assert.match((await stale.json()).error, /connection changed/i)
  assert.deepEqual((await (await request('network-activity')).json()).rows, [])
})

test('latest sync event origins merge across monitors without exposing identifiers or timestamps', async () => {
  const a = createNetworkActivity()
  const b = createNetworkActivity()
  await a.run('list', 'agy', 'client', 'manual', async () => ['fixture-private'])
  await b.run('list', 'codex', 'client', 'background', async () => new Response('', { status: 503 }))
  a.queue('list', 'agy', 'client', 'manual').cancel()
  const expected = {
    accounts: {
      queued: 'manual',
      started: 'background',
      canceled: 'manual',
      finished: 'background',
      failed: true,
    },
  }
  assert.deepEqual(syncReceipts([a, b]), expected)
  assert.deepEqual(syncReceipts([b, a]), expected)
  assert.deepEqual(syncReceipts([createNetworkActivity()]), {})
})

test('emergency pause cuts off backup dispatch during manual sync without releasing the task lock', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  t.after(() => release.resolve())
  const calls = []
  const library = createCatalog({
    file: null,
    fetchImpl: async (url, init) => {
      calls.push(init.signal)
      started.resolve()
      await release.promise
      return new Response(null, { status: 503 })
    },
  })
  const clients = createConnections({
    fetchImpl: blocked,
    native,
    discoverAccounts: library.discoverAccounts,
  })
  const request = await serve(t, clients, library)
  const revision = async () => (await (await request('watch')).json()).revision
  const before = await revision()
  const sync = request('catalog', { action: 'refresh' })
  await started.promise
  const live = await (await request('network-activity')).json()
  assert.deepEqual(live.rows, [
    {
      purpose: 'catalog',
      destination: 'openrouter',
      path: 'current',
      initiator: 'manual',
      queued: 0,
      inFlight: 1,
      started: 1,
      stopped: 0,
      failed: 0,
    },
  ])
  const nested = library.action({ action: 'refresh' })
  assert.equal((await request('catalog', { ...pause, auto: true })).status, 409)
  assert.equal((await request('catalog', { ...pause, apiKey: 'fixture-key' })).status, 409)
  assert.equal((await request('catalog', pause)).status, 200)
  assert.ok(calls[0].aborted)
  assert.notEqual(await revision(), before)
  assert.equal((await request('catalog', { ...pause, accounts: true })).status, 409)
  release.resolve()
  await assert.rejects(nested, /同步已停止/)
  const result = await sync
  assert.equal(result.status, 400)
  assert.match((await result.json()).error, /同步已停止/)
  assert.equal(calls.length, 1)
  const finished = await (await request('network-activity')).json()
  assert.equal(finished.policy.auto, false)
  assert.equal(finished.policy.accounts, false)
  assert.equal(finished.rows[0].inFlight, 0)
  assert.equal(finished.rows[0].started, 1)
})

test('a paused profile blocks Open WebUI during discovery and window return but allows explicit refresh', async (t) => {
  const activity = createNetworkActivity()
  const calls = []
  const webui = createWebUI({
    activity,
    port: 3000,
    fetchImpl: async (url, init) => {
      const { origin, pathname } = new URL(url)
      assert.equal(origin, 'http://127.0.0.1:3000')
      calls.push([pathname, !!init.headers.Authorization])
      return Response.json(
        pathname.endsWith('signin') ? { token: 'fixture-session' } : { data: [{ id: 'fixture-text' }] },
      )
    },
  })
  const library = createCatalog({ activity, file: null, fetchImpl: blocked })
  const clients = createConnections({
    activity,
    fetchImpl: blocked,
    native,
    webui,
    discoverAccounts: library.discoverAccounts,
  })
  const request = await serve(t, clients, library)
  await clients.connect({
    provider: 'openwebui',
    email: 'fixture@example.invalid',
    password: 'fixture-passphrase',
  })
  assert.deepEqual(calls.splice(0), [
    ['/api/v1/auths/signin', false],
    ['/api/models', true],
  ])
  assert.equal((await (await request('network-activity')).json()).policy.eligibleAccounts, 1)
  assert.deepEqual(calls, [])
  await library.action(pause)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 62000)
  await request('watch')
  await request('clients/refresh', { accounts: false })
  assert.deepEqual(calls, [])
  await request('clients/refresh', { accounts: true })
  assert.deepEqual(calls, [['/api/models', true]])
  const result = await (await request('network-activity')).json()
  assert.equal(result.policy.eligibleAccounts, 0)
  assert.equal(result.rows.length, 2)
  assert.equal(result.rows[0].started, 2)
  assert.equal(result.rows[0].initiator, 'manual')
  assert.equal(result.rows[1].purpose, 'login')
  await clients.disconnect('openwebui')
  assert.deepEqual(
    activity.snapshot().map((r) => r.purpose),
    ['logout', 'list', 'login'],
  )
  assert.doesNotMatch(JSON.stringify(result), /fixture|127\.0|\/api|example|email|credential/i)
})

test('direct sign-in records only a purpose counter even on failure', async () => {
  const activity = createNetworkActivity()
  const pangu = createPangu({
    activity,
    fetchImpl: async () => new Response(null, { status: 403 }),
  })
  const credentials = {
    domain: 'fixture-domain',
    username: 'fixture-name',
    password: 'fixture-pass',
    model: 'fixture-model',
  }
  await assert.rejects(pangu.connect({ ...credentials, password: '' }))
  assert.deepEqual(activity.snapshot(), [])
  await assert.rejects(pangu.connect(credentials))
  assert.deepEqual(activity.snapshot(), [
    {
      purpose: 'login',
      destination: 'pangu',
      path: 'independent',
      initiator: 'manual',
      queued: 0,
      inFlight: 0,
      started: 1,
      stopped: 0,
      failed: 1,
    },
  ])
})

test('receipt distinguishes dispatched, unsuccessful and canceled events without recording payloads', async () => {
  const activity = createNetworkActivity()
  const args = ['list', 'codex', 'client']
  await activity.run(...args, 'manual', () => Promise.resolve('ok'))
  await activity.run(...args, 'background', () => new Response('', { status: 503 }))
  await assert.rejects(
    activity.run(...args, 'background', async () => {
      throw Error('fixture')
    }),
  )
  activity.queue(...args, 'manual').cancel()
  const [latest, manual] = activity.snapshot()
  assert.equal(latest.initiator, 'background')
  assert.equal(latest.failed, 2)
  assert.equal(latest.started, 2)
  assert.equal(manual.started, 1)
  assert.equal(manual.stopped, 1)
  assert.doesNotMatch(JSON.stringify(activity.snapshot()), /fixture/)
})

test('forced foreground checks keep their initiator distinct from a user refresh', async (t) => {
  const origins = []
  const clients = createConnections({
    fetchImpl: blocked,
    native: {
      probeClients: async (_enabled, _report, _force, _allowed, _monitor, manual) => {
        origins.push(manual)
        return []
      },
      probeOllama: async () => ({ id: 'ollama', status: 'missing', models: [] }),
    },
  })
  t.after(() => clients.clear())
  const request = await serve(t, clients)
  await request('clients/refresh', { accounts: false })
  await request('clients/refresh', { accounts: true })
  assert.deepEqual(origins, [false, true])
})

test('card checks probe only the selected CLI and do not refresh account lists or other clients', async (t) => {
  const calls = []
  let fail = false
  const library = createCatalog({ file: null, fetchImpl: blocked })
  const clients = createConnections({
    fetchImpl: blocked,
    discoverAccounts: library.discoverAccounts,
    webui: {
      refreshModels: () => calls.push('webui'),
      info: () => ({ id: 'openwebui', status: 'login' }),
      disconnect: () => {},
    },
    qwenLogin: {
      revalidate: () => calls.push('qwen-check'),
      decorate: (row) => row,
      unavailable: () => calls.push('qwen-unavailable'),
      cancel: () => {},
      model: () => undefined,
    },
    native: {
      probeClients: async (allowed, report, force, _current, _activity, manual, only) => {
        calls.push([only, manual, allowed])
        if (fail) throw Error('Client unavailable')
        return (only ? [only] : ['codex', 'agy', 'qwencli']).map((id) => ({
          id,
          status: only ? 'ready' : 'installed',
          models: [],
          ...(id === 'codex' && { canDiscover: true }),
        }))
      },
      probeOllama: async () => {
        calls.push('ollama')
        return { id: 'ollama', status: 'missing', models: [] }
      },
    },
  })
  t.after(() => clients.clear())
  const request = await serve(t, clients, library)
  // An isolated scan before the first full snapshot must not log out Qwen.
  const early = await (await request('clients/refresh', { client: 'codex' })).json()
  assert.deepEqual(calls.splice(0), [['codex', true, true]])
  assert.equal(
    Object.hasOwn(
      early.clients.find((c) => c.id === 'codex'),
      'canDiscover',
    ),
    false,
  )
  const eligible = async () => (await (await request('network-activity')).json()).policy.eligibleAccounts
  assert.equal(await eligible(), 1)
  const policy = async () => (await (await request('network-activity')).json()).policy
  assert.equal((await policy()).accountScan, 'pending')
  fail = true
  assert.equal((await request('clients/refresh', { client: 'codex' })).status, 503)
  fail = false
  assert.equal((await request('clients/refresh', { client: 'codex' })).status, 200)
  assert.equal((await policy()).accountScan, 'partial')
  assert.equal((await policy()).accountCheckedAt, undefined)
  await request('clients')
  const complete = await policy()
  assert.equal(complete.accountScan, 'complete')
  assert.ok(complete.accountCheckedAt > 0)
  t.mock.method(clients, 'refreshModels', async () => calls.push('all-accounts'))
  calls.length = 0
  const read = async (client) => {
    const res = await request('clients/refresh', { client })
    assert.equal(res.status, 200)
    return (await res.json()).clients
  }
  const first = await read('codex')
  assert.deepEqual(calls.splice(0), [['codex', true, true]])
  assert.equal(first.find((c) => c.id === 'codex').status, 'ready')
  assert.equal(first.find((c) => c.id === 'agy').status, 'installed')
  const second = await read('qwencli')
  assert.equal(second.find((c) => c.id === 'codex').status, 'ready')
  assert.deepEqual(calls.filter(Array.isArray), [['qwencli', true, true]])
  assert.deepEqual(
    calls.splice(0).filter((v) => typeof v === 'string'),
    ['qwen-check'],
  )
  await clients.discover(true, false, undefined, undefined, 'qwencli')
  assert.deepEqual(calls.splice(0), [['qwencli', true, true]], 'busy tasks can defer revalidation only')
  fail = true
  assert.equal((await request('clients/refresh', { client: 'codex' })).status, 503)
  assert.equal(await eligible(), 0)
  assert.equal((await policy()).accountScan, 'partial')
  assert.equal((await policy()).accountCheckedAt, complete.accountCheckedAt)
  await assert.rejects(
    clients.invoke({ provider: 'codex', prompt: 'test', language: 'en' }),
    /Refresh this client/,
  )
  assert.deepEqual(calls.splice(0), [['codex', true, true]])
  fail = false
  await library.action(pause)
  await read('qwencli')
  assert.deepEqual(calls.splice(0), [['qwencli', true, false]])
  for (const body of [{ client: 'other' }, { client: 'agy', accounts: true }])
    assert.equal((await request('clients/refresh', body)).status, 400)
  assert.deepEqual(calls, [])
})

test('permission totals count only eligible connected lists and reading never initiates discovery', async (t) => {
  const library = createCatalog({ file: null, fetchImpl: blocked })
  const clients = createConnections({
    native,
    fetchImpl: blocked,
    discoverAccounts: library.discoverAccounts,
  })
  t.after(() => clients.clear())
  const request = await serve(t, clients, library)
  const count = async () => {
    const body = await (await request('network-activity')).json()
    assert.deepEqual(body.rows, [])
    assert.doesNotMatch(JSON.stringify(body), /fixture|deepseek-chat|accountLabel/)
    return body.policy.eligibleAccounts
  }
  assert.equal(await count(), 0)
  await clients.connect({ provider: 'deepseek', model: 'deepseek-chat', apiKey: 'fixture-key-example' })
  assert.equal(await count(), 0)
  await clients.configureApi('deepseek', {
    action: 'save',
    revision: clients.apiSettings('deepseek').settings.revision,
    settings: { enabled: false, autoRefresh: true },
  })
  assert.equal(await count(), 1)
  await library.action(pause)
  assert.equal(await count(), 0)
  await library.action({ action: 'settings', accounts: true })
  assert.equal(await count(), 1)
  await clients.disconnect('deepseek')
  assert.equal(await count(), 0)
})

test('stopping a single manual sync preserves permissions and can never cancel a later sync', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  t.after(() => release.resolve())
  const library = createCatalog({
    file: null,
    fetchImpl: async (_url, { signal }) => {
      started.resolve(signal)
      await release.promise
      return new Response(null, { status: 503 })
    },
  })
  const request = await serve(t, createConnections({ native, fetchImpl: blocked }), library)
  await library.action({ ...pause, accounts: true })
  const run = request('catalog', { action: 'refresh' })
  const signal = await started.promise
  const { policy } = await (await request('network-activity')).json()
  assert.equal(policy.syncSource, 'manual')
  const body = { action: 'stopSync', syncNumber: policy.syncNumber, networkRevision: policy.networkRevision }
  assert.equal((await request('catalog', { ...body, syncNumber: policy.syncNumber - 1 })).status, 400)
  assert.ok(!signal.aborted)
  assert.equal((await request('catalog', body)).status, 200)
  assert.equal(library.networkSummary().stopping, true)
  assert.ok(signal.aborted)
  assert.equal((await request('catalog', { ...pause, accounts: true })).status, 409)
  release.resolve()
  assert.equal((await run).status, 400)
  assert.equal(library.networkSummary().accounts, true)
  assert.equal(library.networkSummary().syncing, false)
  assert.equal((await request('catalog', body)).status, 400)
})

test('client discovery observes revocation between an asynchronous status check and the model list', async (t) => {
  const status = Promise.withResolvers(),
    release = Promise.withResolvers()
  const samples = []
  const library = createCatalog({ file: null, fetchImpl: blocked })
  const clients = createConnections({
    fetchImpl: blocked,
    discoverAccounts: library.discoverAccounts,
    native: {
      probeClients: async (enabled, report, force, stillAllowed) => {
        status.resolve()
        await release.promise
        samples.push([enabled, stillAllowed()])
        return []
      },
      probeOllama: async () => ({ id: 'ollama', status: 'missing', models: [] }),
    },
  })
  t.after(() => clients.clear())
  t.after(() => library.close())
  const pending = clients.discover()
  await status.promise
  await library.action(pause)
  release.resolve()
  await pending
  await clients.discover(true)
  await library.action({ ...pause, accounts: true })
  await clients.discover(true)
  assert.deepEqual(samples, [
    [true, false],
    [false, false],
    [true, true],
  ])
})

test('an opt-out follows the user across install folders and a stale form cannot restore it', async (t) => {
  const dir = await directory(t)
  const policyFile = join(dir, 'profile', 'browser-network-v1.json')
  let requests = 0
  const open = async (name) => {
    const library = createCatalog({
      file: join(dir, name + '.json'),
      policyFile,
      fetchImpl: async () => {
        requests++
        throw Error()
      },
    })
    t.after(() => library.close())
    await library.start()
    return library
  }
  const consent = { schema: 1, auto: false, accounts: false, icons: false }
  await writeFile(
    join(dir, 'old.json.network.json'),
    JSON.stringify({ ...consent, extra: 'fixture-private' }),
  )
  const old = await open('old')
  assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')), consent)
  await writeFile(
    join(dir, 'new.json.network.json'),
    JSON.stringify({ ...consent, accounts: true, auto: true }),
  )
  const current = await open('new')
  assert.equal(current.discoverAccounts(), false)
  assert.equal(current.snapshot().auto, false)
  const first = current.networkRevision()
  await current.action({ ...pause, accounts: true, networkRevision: first })
  const stale = current.networkRevision()
  await current.action(pause)
  await assert.rejects(current.action({ ...pause, accounts: true, networkRevision: stale }), /后台联网设置/)
  assert.equal(old.networkSummary().policyBlocked, true)
  assert.equal(old.discoverAccounts(), false)
  assert.equal((await open('next')).discoverAccounts(), false)
  assert.equal(requests, 0)
})

test('unreadable legacy permissions cannot silently authorize a different folder on migration', async (t) => {
  const dir = await directory(t)
  const file = join(dir, 'old.json')
  await writeFile(file + '.network.json', '{')
  const library = createCatalog({ file, policyFile: join(dir, 'profile.json'), fetchImpl: blocked })
  t.after(() => library.close())
  await library.start()
  assert.equal(library.networkSummary().policyBlocked, true)
  assert.equal(library.discoverAccounts(), false)
  assert.deepEqual(library.activity.snapshot(), [])
  const next = createCatalog({
    file: join(dir, 'next.json'),
    policyFile: join(dir, 'profile.json'),
    fetchImpl: blocked,
  })
  t.after(() => next.close())
  await next.start()
  assert.equal(next.discoverAccounts(), false)
  assert.equal(next.snapshot().auto, false)
  assert.deepEqual(next.activity.snapshot(), [])
})

test('account labels stay independent from route edits and identities never appear in network activity', async (t) => {
  const dir = await directory(t)
  const provider = 'deepseek'
  const clients = createConnections({
    native,
    networkDir: dir,
    fetchImpl: blocked,
    transport: async () =>
      Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
  })
  const library = createCatalog({ file: null, fetchImpl: async () => new Response(null, { status: 503 }) })
  const request = await serve(t, clients, library)
  const generation = () => clients.privacyRevision()
  const pristine = generation()
  const watch = async () => (await (await request('watch')).json()).revision
  const initial = await watch()
  const credentials = { provider, apiKey: 'fixture-apikey-one' }
  const label = () => clients.apiSettings(provider).client.apiStatus.accountLabel
  assert.equal(label(), undefined)
  await clients.connect(credentials)
  const first = label()
  assert.match(first, /^[a-f\d]{6}$/)
  assert.notEqual(generation(), pristine)
  assert.notEqual(await watch(), initial)
  const before = generation()
  const route = {
    auth: true,
    type: 'https',
    host: 'fixture-gateway.invalid',
    username: 'fixture-user-123',
    password: 'fixture-passphrase',
    enabled: true,
    port: 443,
    autoRefresh: false,
  }
  const configure = (settings) =>
    clients.configureApi(provider, {
      action: 'save',
      revision: clients.apiSettings(provider).settings.revision,
      settings,
    })
  await configure(route)
  assert.notEqual(generation(), before)
  assert.equal(label(), first)
  assert.ok(clients.privacyIdentity('Connected to ' + route.host.toUpperCase()))
  assert.ok(clients.privacyIdentity('Account ' + route.username.toUpperCase()))
  assert.ok(!clients.privacyIdentity('Normal text'))
  assert.ok(clients.privacyRisk(route.password))
  const check = await (
    await request('privacy-check', { fields: [route.host, route.username, route.password, 'Normal text'] })
  ).json()
  assert.deepEqual(check.identity, [true, true, false, false])
  assert.deepEqual(check.blocked, [false, false, true, false])
  assert.doesNotMatch(JSON.stringify(check), /fixture|\.invalid/)
  const connected = await watch()
  await configure({ ...route, password: 'fixture-new-passphrase' })
  assert.notEqual(await watch(), connected)
  await clients.connect(credentials)
  assert.equal(label(), first)
  await clients.invoke({ provider, model: 'deepseek-chat', prompt: 'fixture-ordinary-question' })
  const result = await (await request('network-activity')).json()
  assert.equal(result.rows[0].path, 'proxy')
  assert.equal(result.rows[0].purpose, 'model')
  assert.doesNotMatch(JSON.stringify(result), /fixture|\.invalid|accountLabel|username|password/)
  const file = JSON.parse(await readFile(join(dir, provider + '.json'), 'utf8'))
  assert.doesNotMatch(JSON.stringify(file), /accountLabel|fixture-apikey|fixture-user/)
  await clients.connect({ ...credentials, apiKey: 'fixture-apikey-two' })
  assert.notEqual(label(), first)
  const rating = await watch()
  await library.action({ action: 'key', apiKey: 'fixture-ratings-key' })
  assert.notEqual(await watch(), rating)
  const saved = await watch()
  await library.action({ action: 'clearKey' })
  assert.notEqual(await watch(), saved)
  await clients.disconnect(provider)
  assert.equal(label(), undefined)
})
test('batch receipts count each list once, independent of completion order, without a per-account log', () => {
  const monitor = createNetworkActivity()
  const receipt = () => syncReceipts([monitor]).accounts?.batch
  for (const order of [
    ['applied', 'invalid'],
    ['invalid', 'applied'],
  ]) {
    const batch = monitor.accountBatch()
    for (const status of order) batch.accountResult(status)
    batch.finish()
    batch.accountResult('applied')
    monitor.accountBatch().finish()
    assert.deepEqual(receipt(), { applied: 1, invalid: 1, unavailable: 0 })
  }
  const next = monitor.accountBatch()
  next.accountResult('unavailable')
  assert.equal(receipt().applied, 1)
  next.finish()
  assert.deepEqual(receipt(), { applied: 0, invalid: 0, unavailable: 1 })
})

test('two overlapping account refreshes publish one aggregate only after both finish', () => {
  const monitor = createNetworkActivity()
  for (const order of [
    ['applied', 'invalid'],
    ['invalid', 'applied'],
  ]) {
    const receipt = () => syncReceipts([monitor]).accounts?.batch
    const before = receipt()
    const first = monitor.accountBatch()
    const second = monitor.accountBatch()
    first.accountResult(order[0])
    first.finish()
    first.finish()
    assert.deepEqual(receipt(), before)
    second.accountResult(order[1])
    second.finish()
    assert.deepEqual(receipt(), { applied: 1, invalid: 1, unavailable: 0 })
  }
})
