import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'

const native = { discover: async () => [] }
const ok = () => Response.json({ choices: [{ message: { content: 'done' } }] })
const credentials = { provider: 'deepseek', apiKey: 'example-access-key', model: 'unconfirmed-default' }
const call = { provider: 'deepseek', model: 'single-authorized-id', prompt: 'local-test' }
const info = async (c, id = 'deepseek') => (await c.discover()).find((x) => x.id === id)

test('presets, login and public catalogs do not grant model permissions; only exact successful IDs do', async () => {
  let status = 200
  const c = createConnections({
    native,
    fetchImpl: async (_url, o) =>
      o.method === 'GET'
        ? Response.json({ data: [{ id: 'public-only' }] })
        : status === 200
          ? ok()
          : new Response(null, { status }),
  })
  assert.deepEqual((await c.connect(credentials)).verifiedModels, [])
  await c.refreshModels()
  assert.deepEqual((await info(c)).accountModels, ['public-only'])
  assert.deepEqual((await info(c)).verifiedModels, [])
  await c.invoke(call)
  const visible = await info(c)
  assert.deepEqual(visible.verifiedModels, [call.model])
  visible.verifiedModels.push('forged')
  assert.deepEqual((await info(c)).verifiedModels, [call.model])
  status = 403
  await assert.rejects(c.invoke(call))
  assert.deepEqual((await info(c)).verifiedModels, [])
  status = 200
  await c.invoke(call)
  await c.connect({ ...credentials, apiKey: 'new-access-key' })
  assert.deepEqual((await info(c)).verifiedModels, [])
  await c.invoke(call)
  await c.disconnect('deepseek')
  assert.deepEqual((await info(c)).verifiedModels, [])
})

test('revoked account lists and key replacement invalidate prior model confirmations', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  let denied = false
  const c = createConnections({
    native,
    fetchImpl: async (_url, o) =>
      o.method === 'POST'
        ? ok()
        : denied
          ? new Response(null, { status: 403 })
          : Response.json({ data: [{ id: call.model }] }),
  })
  await c.connect(credentials)
  await c.refreshModels()
  await c.invoke(call)
  denied = true
  t.mock.timers.tick(30000)
  await c.refreshModels(undefined, true)
  assert.deepEqual((await info(c)).verifiedModels, [])
  assert.equal((await info(c)).status, 'configured')
})

test('OpenRouter user list grants only the exact route, a subsequent denial takes priority', async () => {
  let enabled = true
  const c = createConnections({
    native,
    discoverAccounts: () => enabled,
    fetchImpl: async (_url, o) =>
      o.method === 'GET'
        ? Response.json({
            data: [
              {
                id: 'test/allowed',
                name: 'Allowed',
                canonical_slug: 'test/allowed-123',
                architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              },
            ],
          })
        : new Response(null, { status: 403 }),
  })
  await c.connect({ provider: 'openrouter', apiKey: 'test-router-key' })
  await c.refreshModels()
  const visible = async () => (await info(c, 'openrouter')).verifiedModels
  assert.deepEqual(await visible(), ['test/allowed'])
  enabled = false
  assert.deepEqual(await visible(), [])
  enabled = true
  await assert.rejects(c.invoke({ ...call, provider: 'openrouter', model: 'test/allowed' }))
  assert.deepEqual(await visible(), [])
})

test('watch returns only a revision, manual refresh bypasses cache, changes cannot launch tasks', async (t) => {
  let local = ['a:7b'],
    accounts = true,
    refreshes = 0,
    probes = 0
  const clients = createConnections({
    discoverAccounts: () => accounts,
    native: {
      probeClients: async (enabled) => {
        ++probes
        return [{ id: 'codex', status: 'ready', models: [], verifiedModels: enabled ? ['sample'] : [] }]
      },
      probeOllama: async () => ({ id: 'ollama', status: 'ready', models: local, verifiedModels: local }),
    },
    fetchImpl: async (_url, opts) => {
      assert.equal(opts.method, 'GET')
      ++refreshes
      return Response.json({ data: [] })
    },
  })
  await clients.connect(credentials)
  const app = createApp(clients, {
    discoverAccounts: () => accounts,
    snapshot: () => ({ items: [] }),
    close() {},
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  })
  const url = 'http://127.0.0.1:' + app.address().port + '/api/'
  const headers = { 'x-local-client': '1', 'content-type': 'application/json', origin: new URL(url).origin }
  const read = async (path) => (await fetch(url + path, { headers })).json()
  const post = (body, extra) =>
    fetch(url + 'clients/refresh', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
  const first = await read('clients')
  assert.equal(probes, 1)
  assert.deepEqual(await read('watch'), { revision: first.revision })
  assert.equal((await fetch(url + 'watch')).status, 403)
  assert.equal((await post({ accounts: true }, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await post({ accounts: true, path: 'x' })).status, 400)
  local = ['second:9b']
  assert.equal(probes, 1)
  const focus = await (await post({ accounts: false })).json()
  assert.notEqual(focus.revision, first.revision)
  assert.deepEqual(focus.clients.find((c) => c.id === 'ollama').verifiedModels, local)
  assert.equal(refreshes, 0)
  const manual = await (await post({ accounts: true })).json()
  assert.equal(refreshes, 1)
  assert.equal(probes, 3)
  assert.doesNotMatch(JSON.stringify(manual), /example-access-key/)
  accounts = false
  const off = await (await post({ accounts: true })).json()
  assert.deepEqual(off.clients.find((c) => c.id === 'codex').verifiedModels, [])
  assert.equal(refreshes, 1)
})
