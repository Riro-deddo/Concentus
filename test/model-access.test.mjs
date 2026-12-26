import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { execute, validate } from '../server/engine.mjs'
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
  await c.refreshModels('deepseek')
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
  assert.equal((await info(c)).apiStatus.paused, true)
  await c.configureApi('deepseek', {
    action: 'resume',
    revision: c.apiSettings('deepseek').settings.revision,
  })
  await c.invoke(call)
  await c.connect({ ...credentials, apiKey: 'new-access-key' })
  assert.deepEqual((await info(c)).verifiedModels, [])
  await c.invoke(call)
  await c.disconnect('deepseek')
  assert.deepEqual((await info(c)).verifiedModels, [])
})

test('a truncated live proposal fails once without removing an authorized model from the workspace', async () => {
  let calls = 0
  const c = createConnections({
    native: { ...native, invoke: async () => 'other model' },
    fetchImpl: async (_, options) => {
      calls++
      if (!JSON.parse(options.body).stream) return ok()
      return new Response('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\n')
    },
  })
  await c.connect(credentials)
  await c.invoke(call)
  const rows = []
  await execute(
    validate({
      mode: 'parallel',
      prompt: call.prompt,
      steps: [call, { provider: 'codex' }],
      team: { lead: 1, reviewer: 1, rounds: 1, live: true, callBudget: 4 },
    }),
    { signal: new AbortController().signal, invoke: c.invoke, emit: (event) => (rows[event.index] = event) },
  )
  assert.equal(calls, 2)
  assert.equal(rows[1].status, 'error')
  assert.match(rows[1].error, /截断/)
  assert.equal(rows.at(-1).final, true)
  assert.deepEqual((await info(c)).verifiedModels, [call.model])
})

test('an interrupted stream or a bad prompt neither grants nor revokes model access', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  let response
  const c = createConnections({ native, fetchImpl: async () => response })
  await c.connect(credentials)
  const stream = { ...call, onDelta() {} }
  for (const confirmed of [false, true]) {
    if (confirmed) {
      response = ok()
      await c.invoke(call)
    }
    for (response of [
      new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
      new Response('data: {"error":{"code":429,"message":"model_not_found"}}\n\n'),
      Response.json({ error: { code: 'context_length_exceeded' } }, { status: 400 }),
      Response.json({ error: { message: 'model_not_found' } }, { status: 400 }),
      Response.json({ choices: [{ finish_reason: 'content_filter' }] }),
    ]) {
      await assert.rejects(c.invoke(stream))
      t.mock.timers.tick(61000)
      assert.deepEqual((await info(c)).verifiedModels, confirmed ? [call.model] : [])
    }
  }
})

test('structured JSON and streaming model denials revoke only the requested route without exposing details', async () => {
  let response
  const c = createConnections({ native, fetchImpl: async () => response })
  await c.connect(credentials)
  const other = { ...call, model: 'another-route' }
  response = ok()
  await c.invoke(other)
  const error = { code: 'model_not_found', message: 'private-detail' }
  for (const denial of [
    Response.json({ error }, { status: 400 }),
    Response.json({ error }),
    new Response(
      'data: ' + JSON.stringify({ error: { type: 'permission_error', message: error.message } }) + '\n\n',
    ),
    new Response(
      'data: ' + JSON.stringify({ choices: [{ error: { code: 403, message: error.message } }] }) + '\n\n',
    ),
    new Response(null, { status: 404 }),
  ]) {
    response = ok()
    await c.invoke(call)
    response = denial
    await assert.rejects(c.invoke({ ...call, onDelta() {} }), (e) => !e.message.includes(error.message))
    assert.deepEqual((await info(c)).verifiedModels, [other.model])
  }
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
  await c.refreshModels('deepseek')
  await c.invoke(call)
  denied = true
  t.mock.timers.tick(30000)
  await c.refreshModels('deepseek', true)
  assert.deepEqual((await info(c)).verifiedModels, [])
  assert.equal((await info(c)).status, 'configured')
})

test('OpenRouter user list grants only the exact route, a subsequent denial takes priority', async () => {
  let enabled = true
  let failed = Response.json({ error: { code: 'context_length_exceeded' } }, { status: 400 })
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
        : failed,
  })
  await c.connect({ provider: 'openrouter', apiKey: 'test-router-key' })
  await c.refreshModels('openrouter')
  const visible = async () => (await info(c, 'openrouter')).verifiedModels
  assert.deepEqual(await visible(), ['test/allowed'])
  enabled = false
  assert.deepEqual(await visible(), [])
  enabled = true
  const ask = { ...call, provider: 'openrouter', model: 'test/allowed' }
  await assert.rejects(c.invoke(ask))
  assert.deepEqual(await visible(), ['test/allowed'])
  failed = new Response(null, { status: 403 })
  await assert.rejects(c.invoke(ask))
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
  await clients.configureApi('deepseek', {
    action: 'save',
    revision: clients.apiSettings('deepseek').settings.revision,
    settings: { enabled: false, autoRefresh: true },
  })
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

test('a manual scan after login cannot reuse an earlier in-flight focus scan', async (t) => {
  const started = Promise.withResolvers()
  const slow = Promise.withResolvers()
  let signedIn = false
  const clients = createConnections({
    native: {
      async probeClients() {
        const status = signedIn ? 'ready' : 'login'
        started.resolve()
        await slow.promise
        return [{ id: 'agy', status, models: [] }]
      },
      probeOllama: async () => ({ id: 'ollama', status: 'missing', models: [] }),
    },
  })
  const app = createApp(clients)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    slow.resolve()
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const scan = async (accounts) => {
    const reply = await fetch(origin + '/api/clients/refresh', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-local-client': '1' },
      body: JSON.stringify({ accounts }),
    })
    return (await reply.json()).clients.find((c) => c.id === 'agy').status
  }
  const focus = scan(false)
  await started.promise
  signedIn = true
  app.once('request', (req) => req.once('end', () => setImmediate(slow.resolve)))
  const manual = scan(true)
  assert.equal(await focus, 'login')
  assert.equal(await manual, 'ready')
})
