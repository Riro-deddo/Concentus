import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { createInterface } from 'node:readline'
import { json, text } from 'node:stream/consumers'
import test from 'node:test'
import { createApp } from '../server/http.mjs'

const task = { mode: 'single', prompt: '写两行诗', steps: [{ provider: 'codex' }] }

async function localApi(t, clients) {
  const server = createApp(clients)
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
