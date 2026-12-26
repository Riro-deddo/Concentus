import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { createClientInspector } from '../server/client-locations.mjs'
import { chooseModel } from '../shared/policy.mjs'
import { workspaceChoices } from '../shared/workspace-models.mjs'

function setup(t) {
  const state = {
    enabled: true,
    rows: ['gemini', 'qwencli', 'codex'].map((id) => ({ id, status: 'installed', models: [] })),
    reply: () => 'actual reply',
  }
  const native = {
    discover: t.mock.fn(async () => state.rows),
    invoke: t.mock.fn(async (step) => state.reply(step)),
    openLogin: async () => 'terminal',
  }
  const clients = createConnections({ native, discoverAccounts: () => state.enabled })
  const info = async (provider) => (await clients.discover()).find((c) => c.id === provider)
  const call = (provider, model, opts) => clients.invoke({ provider, model, prompt: 'private task', ...opts })
  return { clients, native, state, info, call }
}

test('only actual Gemini and Qwen replies confirm exact CLI IDs or the default, without extra probes', async (t) => {
  const { native, state, info, call } = setup(t)
  const original = structuredClone(state.rows)
  assert.equal((await info('gemini')).workspaceDefault, undefined)
  assert.equal(native.invoke.mock.callCount(), 0)
  assert.equal(await call('gemini', 'pro'), 'actual reply')
  await call('gemini', 'pro')
  await call('qwencli', '')
  await call('codex', 'pro')
  assert.equal(native.discover.mock.callCount(), 1)
  const gemini = await info('gemini')
  assert.equal(gemini.status, 'installed')
  assert.equal(gemini.workspaceDefault, undefined)
  assert.deepEqual(gemini.verifiedModels, ['pro'])
  gemini.verifiedModels.push('forged')
  assert.deepEqual((await info('gemini')).verifiedModels, ['pro'])
  const qwen = await info('qwencli')
  assert.equal(qwen.workspaceDefault, true)
  assert.deepEqual(qwen.verifiedModels, [])
  assert.deepEqual(await info('codex'), original[2])
  const relay = { text: 'handoff', limited: true }
  state.reply = () => relay
  assert.equal(await call('qwencli', 'pro', { tokenLimit: 512 }), relay)
  assert.deepEqual((await info('qwencli')).verifiedModels, ['pro'])
  assert.deepEqual(state.rows, original)
  assert.doesNotMatch(JSON.stringify(await info('qwencli')), /private task|handoff|actual reply/)
})

test('Gemini and Qwen exact replies qualify for selection without authorizing their other models', async (t) => {
  const { clients, call, info } = setup(t)
  for (const provider of ['gemini', 'qwencli']) {
    const vendor = provider === 'gemini' ? 'google' : 'qwen'
    const model = 'example-1'
    const items = [
      { provider: vendor, model, score: 60, created: 1 },
      { provider: vendor, model: 'example-2', score: 95, created: 2 },
    ]
    const choose = async (policy) => chooseModel({ policy, provider, model }, items, [await info(provider)])
    await call(provider, '')
    await assert.rejects(choose('smart'))
    await call(provider, model)
    assert.equal((await choose('smart')).model, model)
    assert.equal((await choose('latest')).model, model)
    assert.deepEqual(workspaceChoices([await info(provider)]), [
      { provider, model: '' },
      { provider, model },
    ])
    await clients.openLogin(provider)
    await assert.rejects(choose('smart'))
    assert.deepEqual(workspaceChoices([await info(provider)]), [])
  }
})

test('empty replies, invalid model IDs, cancellations and CLI failures do not grant access', async (t) => {
  const { state, info, call } = setup(t)
  await call('gemini', 'bad model')
  state.reply = () => '  '
  await call('gemini', 'blank')
  state.reply = () => ({ text: '', limited: true })
  await call('gemini', '', { tokenLimit: 512 })
  state.reply = () => 'answer'
  await call('gemini', 'cancelled', { signal: AbortSignal.abort() })
  await call('gemini', 'kept')
  await call('gemini', 'lost')
  await call('gemini')
  state.reply = () => {
    throw Error('failed')
  }
  await assert.rejects(call('gemini', 'kept', { signal: AbortSignal.abort() }))
  await assert.rejects(call('gemini', 'lost'))
  assert.deepEqual((await info('gemini')).verifiedModels, ['kept'])
  assert.equal((await info('gemini')).workspaceDefault, true)
  await assert.rejects(call('gemini', ''))
  assert.equal((await info('gemini')).workspaceDefault, undefined)
})

test('session evidence is hidden when disabled and revoked on sign-in, disappearance, logout and shutdown', async (t) => {
  const { clients, state, info, call } = setup(t)
  await call('qwencli', 'coder')
  await call('qwencli', '')
  state.enabled = false
  assert.deepEqual((await info('qwencli')).verifiedModels, [])
  assert.equal((await info('qwencli')).workspaceDefault, undefined)
  state.enabled = true
  assert.deepEqual((await info('qwencli')).verifiedModels, ['coder'])
  await clients.openLogin('qwencli')
  const empty = async () => {
    const current = await info('qwencli')
    assert.deepEqual(current.verifiedModels ?? [], [])
    assert.equal(current.workspaceDefault, undefined)
  }
  await empty()
  for (const status of ['missing', 'login', undefined]) {
    await call('qwencli', 'coder')
    await call('qwencli', '')
    const rows = state.rows
    state.rows = status ? [{ id: 'qwencli', status, models: [] }] : []
    await clients.discover()
    state.rows = rows
    await empty()
  }
  await call('qwencli', 'coder')
  const reply = Promise.withResolvers()
  state.reply = () => reply.promise
  const late = call('qwencli', '')
  await clients.clear()
  reply.resolve('late answer')
  await late
  await empty()
})

test('automatic CLI fallback and replacement revoke previous confirmations, including late replies', async (t) => {
  for (const id of ['gemini', 'qwencli']) {
    const { clients, state, call, info } = setup(t)
    const row = state.rows.find((r) => r.id === id)
    row.cliSource = 'managed'
    await info(id)
    for (const patch of [{ cliSource: 'system' }, { cliIdentity: 'replacement' }, { cliSource: 'managed' }]) {
      const before = clients.connectionRevision(id)
      await call(id, 'pro')
      await call(id, '')
      assert.deepEqual((await info(id)).verifiedModels, ['pro'])
      assert.equal(clients.connectionRevision(id), before)
      const pending = Promise.withResolvers()
      state.reply = () => pending.promise
      const late = call(id, 'old')
      Object.assign(row, patch)
      const after = await info(id)
      assert.notEqual(clients.connectionRevision(id), before)
      assert.deepEqual(after.verifiedModels, [])
      assert.equal(after.workspaceDefault, undefined)
      pending.resolve('late')
      await late
      assert.deepEqual((await info(id)).verifiedModels, [])
      state.reply = () => 'ok'
    }
    const confirmed = clients.connectionRevision(id)
    row.status = 'missing'
    await info(id)
    assert.notEqual(clients.connectionRevision(id), confirmed)
    await clients.clear()
  }
})

test('the model watcher invalidates a changed launch target without returning its path', async () => {
  for (const platform of ['win32', 'darwin']) {
    const win = platform === 'win32'
    const exe = win ? 'C:\\tools\\gemini.exe' : '/tools/gemini'
    let target = 'private-cli-one'
    const inspect = createClientInspector({
      platform,
      home: win ? 'C:\\Users\\Demo' : '/Users/Demo',
      env: { PATH: win ? 'C:\\tools' : '/tools' },
      file: async (path) => path === exe,
      resolveFile: async () => target,
      windowsInfo: async () => ({}),
    })
    const clients = createConnections({
      native: {
        probeClients: async (_models, report) => {
          const { command, ...details } = await inspect('gemini', { details: true })
          assert.deepEqual(command, [exe])
          const result = { id: 'gemini', models: [], status: 'installed', ...details }
          report?.(result)
          return [result]
        },
        probeOllama: async () => ({ id: 'ollama', status: 'missing', models: [] }),
        invoke: async () => 'ok',
      },
    })
    await clients.discover()
    const rev = clients.connectionRevision('gemini')
    await clients.invoke({ provider: 'gemini', model: 'pro', prompt: 'test' })
    assert.deepEqual((await clients.discover(true))[0].verifiedModels, ['pro'])
    assert.equal(clients.connectionRevision('gemini'), rev)
    target = 'private-cli-two'
    const progress = []
    const [current] = await clients.discover(true, true, (row) => progress.push(row))
    assert.doesNotMatch(JSON.stringify([current, progress]), /private-cli|tools/)
    assert.equal(progress.find((row) => row.id === 'gemini').verifiedModels?.length ?? 0, 0)
    assert.deepEqual(current.verifiedModels, [])
    assert.notEqual(clients.connectionRevision('gemini'), rev)
    await clients.clear()
  }
})

test('a delayed old discovery cannot replace the active program or its fresh evidence', async () => {
  const old = { id: 'gemini', models: [], status: 'installed', cliSource: 'system', cliIdentity: 'old' }
  const current = { ...old, cliIdentity: 'new' }
  const gate = Promise.withResolvers()
  let batch = 0
  const clients = createConnections({
    native: {
      discover: async () => [[old], gate.promise, [current]][batch++] ?? [current],
      invoke: async (step) => {
        assert.equal(step.cliIdentity, 'new')
        return 'ok'
      },
    },
  })
  await clients.discover()
  const late = clients.discover()
  await clients.discover(true)
  const revision = clients.connectionRevision('gemini')
  await clients.invoke({ provider: 'gemini', model: 'fresh', prompt: 'test' })
  gate.resolve([old])
  const [result] = await late
  assert.equal(result.cliIdentity, 'new')
  assert.deepEqual(result.verifiedModels, ['fresh'])
  assert.equal(clients.connectionRevision('gemini'), revision)
  await clients.clear()
})

test('a program change invalidates attachment and call budget approvals before dispatch', async (t) => {
  const { createApp } = await import('../server/http.mjs')
  const { state, clients, native } = setup(t)
  const row = state.rows[0]
  row.cliSource = 'system'
  row.cliIdentity = 'previous'
  const app = createApp(clients)
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const request = (action, body) =>
    fetch(origin + '/api/' + action, {
      headers: { origin, 'x-local-client': '1', 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    })
  const task = { mode: 'single', prompt: 'test', steps: [{ provider: 'gemini', model: 'pro' }] }
  const limited = { ...task, limits: { calls: 1 } }
  const old = await (await request('clients')).json()
  const { stamp } = await (await request('budget-preview', limited)).json()
  assert.ok(stamp)
  row.cliIdentity = 'current'
  const fresh = await (await request('clients')).json()
  assert.notEqual(fresh.materialKey, old.materialKey)
  assert.equal((await request('budget-run', { ...limited, budgetStamp: stamp })).status, 409)
  const material = { ...task, sharedMaterial: 'example', materialKey: old.materialKey }
  const rejected = await request('run', material)
  assert.equal(rejected.status, 400)
  assert.match((await rejected.json()).error, /连接已变化/)
  assert.equal(native.invoke.mock.callCount(), 0)
})
