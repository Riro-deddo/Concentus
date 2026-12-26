import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import catalog from '../shared/cloud.json' with { type: 'json' }

const paths = {
  deepseek: '/models',
  moonshot: '/v1/models',
  doubao: '/api/v3/models',
  siliconflow: '/v1/models?sub_type=chat',
  hunyuan: '/v1/models',
  qianfan: '/v2/models',
  openai: '/v1/models',
  anthropic: '/v1/models?limit=1000',
  google: '/v1beta/models?pageSize=1000',
  meta: '/v1/models',
  subq: '/v1/models',
  mistral: '/v1/models',
  xai: '/v1/language-models',
  openrouter: '/api/v1/models/user',
}
const key = (provider) => 'test-secret-' + provider
const credentials = (provider) => ({ provider, apiKey: key(provider) })
async function enableRefresh(service, id) {
  const {
    settings: { revision },
  } = service.apiSettings(id)
  await service.configureApi(id, {
    revision,
    action: 'save',
    settings: { enabled: false, autoRefresh: true },
  })
}
const page = (...ids) => Response.json({ data: ids.map((id) => ({ id })) })
const routerRow = (id) => ({
  id,
  name: 'Mock model',
  canonical_slug: id + '-123',
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
})
function mock(response, options = {}) {
  const calls = []
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: async (url, opts) => {
      calls.push({ url, ...opts })
      return response(url, opts)
    },
    ...options,
  })
  return {
    ...clients,
    calls,
    info: async (id) => (await clients.discover()).find((client) => client.id === id),
  }
}

test('discovery is opt-in, queries only supported configured services and authenticates on each exact origin', async () => {
  const service = mock((url) => {
    const id = 'example/text'
    if (url.includes('openrouter.ai'))
      return Response.json({ data: [routerRow(id), routerRow('openrouter/auto')] })
    if (url.includes('googleapis.com'))
      return Response.json({
        models: [{ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] }],
      })
    if (url.includes('api.grok.com'))
      return Response.json({
        models: [{ id, input_modalities: ['text', 'image'], output_modalities: ['text'] }],
      })
    return page(id)
  })
  assert.deepEqual(await service.refreshModels(), [])
  for (const id of Object.keys(catalog)) {
    const client = await service.connect(credentials(id))
    assert.equal(client.canDiscover, Object.hasOwn(paths, id))
    assert.equal(client.accountModels, undefined)
  }
  await service.discover()
  assert.equal(service.calls.length, 0)
  for (const id of [
    '__proto__',
    'constructor',
    {},
    'openwebui',
    'bedrock',
    'codex',
    'https://example.invalid',
  ]) {
    await assert.rejects(service.refreshModels(id), /不支持/)
  }
  assert.deepEqual(await service.refreshModels(), [])
  for (const id of Object.keys(paths)) await enableRefresh(service, id)
  const clients = await service.refreshModels()
  assert.equal(clients.length, Object.keys(paths).length)
  assert.equal(service.calls.length, clients.length)
  for (const client of clients) {
    const id = client.id
    const url = new URL(catalog[id].endpoint).origin + paths[id]
    const call = service.calls.find((c) => c.url === url)
    assert.ok(call, url)
    assert.ok(call.signal instanceof AbortSignal)
    assert.equal(call.method, 'GET')
    assert.equal(call.body, undefined)
    assert.equal(call.redirect, 'error')
    assert.deepEqual(
      call.headers,
      id === 'google'
        ? { 'x-goog-api-key': key(id) }
        : id === 'anthropic'
          ? { 'x-api-key': key(id), 'anthropic-version': '2026-10-21' }
          : { Authorization: 'Bearer ' + key(id) },
    )
    assert.equal(client.status, 'configured')
    assert.deepEqual(client.accountModels, ['example/text'])
    assert.equal(client.models[0], catalog[id].models[0])
    assert.ok(client.models.includes('example/text'))
    assert.ok(Number.isFinite(Date.parse(client.discoveredAt)))
  }
  assert.doesNotMatch(JSON.stringify(clients), /test-secret/)
})

test('retains exact custom default, appends only chat models and exposes independent snapshots', async () => {
  const service = mock(() =>
    Response.json({
      data: [
        { id: 'text-a', owned_by: 'private-name' },
        { id: 'text-a' },
        { id: 'vendor/Good-Instruct' },
        { id: 'ft:my-chat:123' },
        { id: key('openai') },
        { id: 'bad id' },
        { id: 'https://bad.invalid' },
        { id: '../evil' },
        { id: 'audio-1' },
        { id: 'text-embedding-3' },
        { id: 'gpt-image-1' },
        { id: 'davinci-2' },
        { id: 'offline-1', status: 'offline' },
        { id: 'archive', archived: true },
        { id: 'tts-1' },
        { id: 'bad-chat', capabilities: { completion_chat: false } },
        { id: 'other', modalities: { input_modalities: ['text'], output_modalities: ['video'] } },
        { id: 'ranking', output_modalities: ['embedding'] },
        null,
        {},
        { id: 42 },
      ],
    }),
  )
  await service.connect({ ...credentials('openai'), model: 'custom-100' })
  const [client] = await service.refreshModels('openai')
  assert.deepEqual(client.accountModels, ['text-a', 'vendor/Good-Instruct', 'ft:my-chat:123'])
  assert.doesNotMatch(JSON.stringify(client), /private-name|test-secret/)
  assert.equal(client.models[0], 'custom-100')
  client.accountModels.push('forged')
  client.models.splice(0)
  const next = await service.info('openai')
  assert.equal(next.models[0], 'custom-100')
  assert.ok(!next.accountModels.includes('forged'))
})

test('handles Anthropic and Google pagination without ever following a remote URL', async () => {
  const cursor = 'https://invalid.test/?type=cursor&key=redacted'
  const service = mock((url) => {
    const search = new URL(url).searchParams
    if (url.includes('googleapis.com')) {
      const token = search.get('pageToken')
      return Response.json({
        models: [
          {
            name: token ? 'models/gemini-a' : 'models/gemini-b',
            supportedGenerationMethods: ['generateContent'],
          },
          { name: 'models/vector', supportedGenerationMethods: ['embedContent'] },
        ],
        nextPageToken: token ? undefined : cursor,
      })
    }
    const token = search.get('after_id')
    return Response.json({
      data: [{ id: token ? 'claude-b' : 'claude-a' }],
      has_more: !token,
      last_id: cursor,
    })
  })
  for (const id of ['google', 'anthropic']) {
    await service.connect(credentials(id))
    const [client] = await service.refreshModels(id)
    assert.deepEqual(
      client.accountModels,
      id === 'google' ? ['gemini-b', 'gemini-a'] : ['claude-a', 'claude-b'],
    )
    const next = new URL(service.calls.at(-1).url)
    assert.equal(next.origin, new URL(catalog[id].endpoint).origin)
    assert.equal(next.searchParams.get(id === 'google' ? 'pageToken' : 'after_id'), cursor)
    assert.ok(!next.href.includes(key(id)))
  }
  assert.equal(service.calls.length, 4)
})

test('deduplicates discovery, throttles manual and scheduled refresh and recovers without replacing the key', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 })
  let answer = () => page('one')
  const service = mock(() => answer())
  await service.connect(credentials('deepseek'))
  await enableRefresh(service, 'deepseek')
  const [[first]] = await Promise.all([
    service.refreshModels(),
    service.refreshModels('deepseek'),
    service.refreshModels(undefined, true),
  ])
  assert.equal(service.calls.length, 1)
  t.mock.timers.tick(29999)
  await service.refreshModels('deepseek', true)
  assert.equal(service.calls.length, 1)
  t.mock.timers.tick(1)
  answer = () => new Response(key('deepseek'), { status: 503 })
  const [failed] = await service.refreshModels(undefined, true)
  assert.match(failed.discoveryError, /服务商/)
  assert.equal(failed.status, 'configured')
  assert.deepEqual(failed.accountModels, ['one'])
  assert.equal(failed.discoveredAt, first.discoveredAt)
  t.mock.timers.tick(299999)
  await service.refreshModels()
  assert.equal(service.calls.length, 2)
  answer = () => page('two')
  t.mock.timers.tick(1)
  const [fresh] = await service.refreshModels()
  assert.equal(fresh.discoveryError, undefined)
  assert.deepEqual(fresh.accountModels, ['two'])
  assert.ok(!fresh.models.includes('one'))
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 1)
  await service.refreshModels()
  assert.equal(service.calls.length, 3)
  t.mock.timers.tick(1)
  await service.refreshModels()
  assert.equal(service.calls.length, 4)
})

test('rejects malformed lists, oversized responses, repeated cursors and upstream secrets without partial updates', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 })
  let answer = () => page('safe')
  const service = mock(() => answer())
  await service.connect(credentials('anthropic'))
  const [first] = await service.refreshModels('anthropic')
  const secret = key('anthropic')
  for (const response of [
    () => new Response('x'.repeat(4 * 1024 * 1024 + 1)),
    () => new Response(secret, { status: 429 }),
    () => new Response(secret, { status: 503 }),
    () => {
      throw Error(secret)
    },
    () => new Response(secret),
    () => page(secret),
    () => Response.json({ data: [{ id: 'partial' }], error: secret }),
    () => Response.json({ data: [{ id: 'partial' }], has_more: true, last_id: 'same' }),
    () => Response.json({ data: Array(4001).fill({ id: 'too-many' }) }),
  ]) {
    answer = response
    t.mock.timers.tick(61000)
    const [client] = await service.refreshModels('anthropic', true)
    assert.ok(client.discoveryError)
    assert.equal(client.discoveredAt, first.discoveredAt)
    assert.deepEqual(client.accountModels, ['safe'])
    assert.doesNotMatch(JSON.stringify(client), /test-secret|partial/)
  }
})

test('disconnect, replacement and shutdown abort discovery and discard late rows', async () => {
  for (const action of ['replace', 'disconnect', 'clear']) {
    const gate = Promise.withResolvers()
    const service = mock(() => gate.promise)
    await service.connect(credentials('moonshot'))
    const pending = service.refreshModels('moonshot')
    if (action === 'replace') await service.connect({ provider: 'moonshot', apiKey: 'replacement-secret' })
    if (action === 'disconnect') await service.disconnect('moonshot')
    if (action === 'clear') await service.clear()
    assert.equal(service.calls[0].signal.aborted, true)
    gate.resolve(page('stale-account-model'))
    const [client] = await pending
    assert.equal(client.accountModels, undefined)
    assert.equal(client.status, action === 'replace' ? 'configured' : 'missing')
    assert.doesNotMatch(JSON.stringify(await service.discover()), /stale-account-model|replacement-secret/)
  }
})

test('public router catalog changes independently of the visible account models and custom default', async () => {
  let ids = ['new/route-1']
  const service = mock(() => Response.json({ data: [routerRow('user/route')] }), { routerModels: () => ids })
  await service.connect({ ...credentials('openrouter'), model: 'pinned/default' })
  const [first] = await service.refreshModels('openrouter')
  assert.ok(first.models.includes('new/route-1'))
  assert.equal(first.models[0], 'pinned/default')
  assert.deepEqual(first.accountModels, ['user/route'])
  ids = ['new/route-2']
  const next = await service.info('openrouter')
  assert.ok(!next.models.includes('new/route-1'))
  assert.ok(next.models.includes('new/route-2'))
  assert.equal(next.models[0], 'pinned/default')
  assert.deepEqual(next.accountModels, ['user/route'])
})
