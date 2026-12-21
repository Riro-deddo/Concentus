import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { createInterface } from 'node:readline'
import { json, text } from 'node:stream/consumers'
import test from 'node:test'
import { createApp } from '../server/http.mjs'
import { createConnections } from '../server/connections.mjs'
import { createCatalog } from '../server/catalog.mjs'

const task = { mode: 'single', prompt: '写两行诗', steps: [{ provider: 'codex' }] }

test('cloud keys stay out of browser metadata and events and cannot be supplied as passwords', async (t) => {
  const secret = 'sample-only-key'
  const fetchImpl = t.mock.fn(async () => Response.json({ choices: [{ message: { content: '一行诗' } }] }))
  const clients = createConnections({ native: { discover: async () => [] }, fetchImpl })
  const post = await localApi(t, clients)
  const provider = 'deepseek'
  const model = 'deepseek-flash'
  const connect = (body, headers) => post({ provider, ...body }, headers, '/api/connect')
  const run = () => post({ ...task, steps: [{ provider, model }] })
  assert.equal((await connect({ apiKey: secret }, { origin: 'https://foreign.invalid' })).statusCode, 403)
  const wrong = await connect({ password: secret })
  assert.equal(wrong.statusCode, 400)
  assert.ok(!(await text(wrong)).includes(secret))
  assert.equal((await connect({ apiKey: secret, endpoint: 'https://foreign.invalid' })).statusCode, 400)
  const configured = await connect({ apiKey: secret })
  assert.equal(configured.headers['cache-control'], 'no-store')
  const metadata = await json(configured)
  assert.equal(metadata.client.status, 'configured')
  assert.ok(!JSON.stringify(metadata).includes(secret))
  assert.equal(fetchImpl.mock.callCount(), 0)
  const log = await text(await run())
  assert.match(log, /一行诗/)
  assert.ok(!log.includes(secret))
  assert.ok(!JSON.stringify(await clients.discover()).includes(secret))
  assert.equal((await json(await post({ provider }, {}, '/api/disconnect'))).client.status, 'missing')
  assert.match(await text(await run()), /请先/)
  assert.equal(fetchImpl.mock.callCount(), 1)
})

test('login is rate limited and unexpected adapter errors never reach the browser', async (t) => {
  const post = await localApi(t, {
    connect: async () => {
      throw Error('secret from upstream')
    },
  })
  const connect = () => post({ provider: 'openwebui' }, {}, '/api/connect')
  const denied = await connect()
  assert.equal(denied.statusCode, 400)
  assert.ok(!(await text(denied)).includes('secret'))
  assert.equal((await connect()).statusCode, 429)
})

test('connection changes cannot race with a run or another login', async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const post = await localApi(t, {
    connect: async () => {
      started.resolve()
      await finish.promise
      return { status: 'ready' }
    },
  })
  const pending = post({ provider: 'pangu' }, {}, '/api/connect')
  await started.promise
  try {
    for (const route of ['/api/run', '/api/disconnect', '/api/connect']) {
      const res = await post(task, {}, route)
      assert.equal(res.statusCode, 409)
      res.resume()
    }
  } finally {
    finish.resolve()
  }
  assert.equal((await pending).statusCode, 200)
})

async function localApi(t, clients, library) {
  const server = createApp(clients, library)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.emit('shutdown')
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const base = 'http://127.0.0.1:' + server.address().port
  return (body = task, overrides = {}, path = '/api/run') =>
    new Promise((resolve, reject) => {
      const headers = {
        origin: base,
        'x-local-client': '1',
        'content-type': 'application/json',
        ...overrides,
      }
      const req = request(base + path, { method: 'POST', headers }, resolve)
      req.on('error', reject)
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
}

test('sync settings require the local origin, reject all custom endpoints, and control provider discovery', async (t) => {
  const urls = []
  const fetchImpl = async (url, options) => {
    urls.push(url)
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    return Response.json({ data: [{ id: 'new-model' }] })
  }
  const library = createCatalog({ file: null, fetchImpl })
  const clients = createConnections({ fetchImpl, routerModels: library.routerModels })
  await library.action({ action: 'settings', auto: false, accounts: false })
  await library.start(clients.refreshModels)
  const post = await localApi(t, clients, library)
  const connect = () => post({ provider: 'deepseek', apiKey: 'local-example-key' }, {}, '/api/connect')
  const settings = { action: 'settings', auto: false, accounts: true }
  const update = (body, headers = {}) => post(body, headers, '/api/catalog')
  assert.equal((await update(settings, { origin: 'https://foreign.invalid' })).statusCode, 403)
  assert.equal((await update(settings, { 'x-local-client': '0' })).statusCode, 403)
  assert.equal((await update({ ...settings, endpoint: 'https://foreign.invalid' })).statusCode, 400)
  assert.equal((await update({ action: 'key', apiKey: 'bad' })).statusCode, 400)
  assert.equal((await json(await connect())).client.accountModels, undefined)
  assert.equal(urls.length, 0)
  assert.equal((await json(await update(settings))).accounts, true)
  const { client } = await json(await connect())
  assert.deepEqual(client.accountModels, ['new-model'])
  assert.deepEqual(urls, ['https://api.deepseek.com/models', 'https://api.deepseek.com/models'])
  assert.doesNotMatch(JSON.stringify([library.snapshot(), client]), /local-example-key/)
})

test('a mixed relay can carry a large previous reply to exactly one automatic model', async (t) => {
  const invoke = t.mock.fn(async () => '已接收')
  const post = await localApi(t, { invoke })
  const spec = { ...task, prompt: '段'.repeat(50000), handoff: true }
  const accepted = await post(spec)
  assert.equal(accepted.statusCode, 200)
  assert.match(await text(accepted), /已接收/)
  assert.equal(invoke.mock.calls[0].arguments[0].prompt, spec.prompt)
  for (const input of [
    { ...spec, handoff: false },
    { ...spec, mode: 'parallel', steps: [...spec.steps, ...spec.steps] },
    { ...spec, prompt: '段'.repeat(400000) },
    { ...spec, steps: [{ provider: 'deepseekWeb' }] },
  ]) {
    const result = await post(input)
    assert.equal(result.statusCode, 400)
    result.resume()
  }
  assert.equal(invoke.mock.callCount(), 1)
})

test('requests require the local host, origin, client marker and JSON', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  for (const headers of [
    { host: 'other.invalid' },
    { origin: 'https://other.invalid' },
    { origin: '' },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-local-client': '' },
    { 'content-type': 'text/plain' },
  ]) {
    const res = await post(task, headers)
    assert.equal(res.statusCode, 403)
    assert.ok((await json(res)).error)
  }
  assert.equal(invoke.mock.callCount(), 0)
})

test('invalid JSON, oversized payloads and invalid models never reach the adapter', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  for (const invalid of [
    '{',
    { ...task, extra: 'x'.repeat(128 * 1024) },
    { ...task, steps: [{ provider: 'codex', model: '--exec' }] },
    { ...task, demo: 'false' },
  ]) {
    const res = await post(invalid)
    assert.equal(res.statusCode, 400)
    assert.ok((await json(res)).error)
  }
  assert.equal(invoke.mock.callCount(), 0)
})

test(
  'NDJSON streams running before completion and escapes multiline output',
  { timeout: 5000 },
  async (t) => {
    const answer = Promise.withResolvers()
    const post = await localApi(t, { invoke: () => answer.promise })
    const res = await post()
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'], /^application\/x-ndjson/)
    assert.equal(res.headers['cache-control'], 'no-store')
    const lines = createInterface({ input: res })[Symbol.asyncIterator]()
    assert.deepEqual(JSON.parse((await lines.next()).value), { index: 0, status: 'running' })
    const output = '第一行\n{"finished":true}'
    answer.resolve(output)
    assert.deepEqual(JSON.parse((await lines.next()).value), { index: 0, status: 'done', output })
    assert.deepEqual(JSON.parse((await lines.next()).value), { finished: true })
    assert.ok((await lines.next()).done)
  },
)

test('a disconnect cancels the active run and frees the busy slot', { timeout: 5000 }, async (t) => {
  const cancelled = Promise.withResolvers()
  let calls = 0
  const post = await localApi(t, {
    async invoke({ signal }) {
      if (++calls > 1) return '已恢复'
      await once(signal, 'abort')
      cancelled.resolve()
      throw signal.reason
    },
  })
  const active = await post()
  assert.equal(active.statusCode, 200)
  const busy = await post()
  assert.equal(busy.statusCode, 409)
  assert.ok((await json(busy)).error)
  assert.equal(calls, 1)
  active.destroy()
  await cancelled.promise
  const retry = await post()
  assert.equal(retry.statusCode, 200)
  assert.match(await text(retry), /已恢复/)
  assert.equal(calls, 2)
})

test('offline rehearsal finishes without dispatching any model', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  const res = await post({ ...task, demo: true })
  const events = (await text(res))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(invoke.mock.callCount(), 0)
  assert.equal(events[1].status, 'done')
  assert.match(events[1].output, /离线演练/)
  assert.deepEqual(events.at(-1), { finished: true })
})

test('login tells the user when to return to the server terminal', async (t) => {
  const post = await localApi(t, { openLogin: async () => 'terminal' })
  const response = await post({ provider: 'codex' }, {}, '/api/login')
  assert.deepEqual(await json(response), { ok: true, terminal: true })
})

test('login rejects foreign origins and limits repeated launches', async (t) => {
  const openLogin = t.mock.fn()
  const post = await localApi(t, { openLogin })
  const login = (headers) => post({ provider: 'codex' }, headers, '/api/login')
  const foreign = await login({ origin: 'https://other.invalid' })
  assert.equal(foreign.statusCode, 403)
  foreign.resume()
  assert.deepEqual(await json(await login()), { ok: true })
  const retry = await login()
  assert.equal(retry.statusCode, 429)
  retry.resume()
  assert.deepEqual(
    openLogin.mock.calls.map((c) => c.arguments),
    [['codex']],
  )
})
