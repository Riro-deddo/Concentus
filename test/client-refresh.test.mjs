import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import * as providers from '../server/providers.mjs'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'
const row = (id, status) => ({ id, models: [], status, cliInstalled: true })
test('watch ignores timing noise but still detects a lost login', async () => {
  let probeMs = 0
  const server = createApp({
    discover: async () => [{ ...row('agy', ++probeMs < 3 ? 'ready' : 'login'), probeMs }],
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + server.address().port
    async function revision() {
      const response = await fetch(origin + '/api/watch', { headers: { origin, 'X-Local-Client': '1' } })
      assert.equal(response.status, 200)
      return (await response.json()).revision
    }
    const first = await revision()
    assert.equal(await revision(), first)
    assert.notEqual(await revision(), first)
  } finally {
    server.emit('shutdown')
    server.closeAllConnections()
    server.close()
  }
})

test('a forced probe retries only uncertain status once, without authorizing logout or unsupported clients', async () => {
  const calls = {},
    events = []
  const results = await providers.scanClients(
    ['agy', 'claude', 'gemini', 'codex'],
    async (id, early) => {
      const n = (calls[id] = (calls[id] || 0) + 1)
      if (id === 'codex') return row(id, 'login')
      if (id === 'gemini') return row(id, 'installed')
      if (id === 'claude' || n === 1)
        return { ...row(id, 'installed'), probeReason: id === 'claude' ? 'unknown' : 'timeout' }
      early(row(id, 'ready'))
      return { ...row(id, 'ready'), verifiedModels: ['expected'] }
    },
    (r) => events.push(r),
    true,
    0,
  )
  assert.deepEqual(calls, { agy: 2, claude: 2, gemini: 1, codex: 1 })
  assert.equal(results[0].status, 'ready')
  assert.equal(results[0].probeAttempts, 2)
  assert.equal(results[1].status, 'installed')
  assert.equal(results[2].status, 'installed')
  assert.equal(results[3].status, 'login')
  assert.deepEqual(
    events.filter((r) => r.id === 'agy').map((r) => r.status),
    ['installed', 'ready', 'ready'],
  )
})
test('a broken CLI is isolated and a slow model list cannot block the signed-in row', async () => {
  const ready = Promise.withResolvers(),
    done = Promise.withResolvers()
  const clients = createConnections({
    native: {
      probeClients: async (models, report, force) => {
        assert.equal(force, true)
        return providers.scanClients(
          ['agy', 'codex'],
          async (id, early) => {
            if (id === 'codex') throw Error('private CLI output')
            early(row(id, 'ready'))
            ready.resolve()
            await done.promise
            return { ...row(id, 'ready'), verifiedModels: ['verified'] }
          },
          report,
          force,
          2,
        )
      },
      probeOllama: async () => row('ollama', 'missing'),
    },
  })
  const server = createApp(clients)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  try {
    const req = fetch(origin + '/api/clients/refresh', {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
      headers: {
        origin,
        'X-Local-Client': '1',
        'content-type': 'application/json',
        accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ accounts: true }),
    })
    const res = await req
    assert.match(res.headers.get('content-type'), /ndjson/)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let all = ''
    while (!all.includes('"ready"')) {
      const { done, value } = await reader.read()
      assert.ok(!done)
      all += value
    }
    await ready.promise
    assert.ok(!all.includes('"verified"'))
    done.resolve()
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      all += value
    }
    assert.ok(!all.includes('private CLI output'))
    const last = JSON.parse(all.trim().split('\n').at(-1))
    assert.equal(last.clients.find((c) => c.id === 'agy').verifiedModels[0], 'verified')
    assert.equal(last.clients.find((c) => c.id === 'codex').probeReason, 'unavailable')
    assert.deepEqual(last.failedClients, ['codex'])
    assert.ok(last.scanTimes.agy > 0)
    assert.equal(last.scanTimes.codex, undefined)
  } finally {
    done.resolve()
    server.emit('shutdown')
    server.closeAllConnections()
    server.close()
  }
})
