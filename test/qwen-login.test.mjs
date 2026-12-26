import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { createApp } from '../server/http.mjs'
import { createConnections } from '../server/connections.mjs'
import { createQwenLogin } from '../server/qwen-login.mjs'

const path = '/auth/subscription'
const id = '11111111-2222-4333-8444-555555555555'
const link = 'https://chat.qwen.ai/authorize?user_code=TEST-ONLY&client=cli&entry=qwen_code&paywallScene=cli'
async function fixture(t, opts = {}) {
  const opened = [],
    calls = [],
    tasks = []
  let finished = false,
    closed = 0
  const auth = createQwenLogin({
    interval: 10,
    now: opts.now,
    open: async (url) => {
      opened.push(url)
    },
    launch: async () => ({
      async request(route, method = 'GET') {
        calls.push([route, method])
        if (opts.unreachable) throw Error('connection unavailable')
        if (route === path) return { enabled: true, signedIn: !!opts.signedIn }
        if (route === path + '/model') {
          if (opts.modelGate) await opts.modelGate
          return opts.modelError ? { code: opts.modelError } : { modelId: opts.model ?? 'qwen-allowed' }
        }
        if (method === 'POST') return { id, status: 'waiting' }
        if (method === 'DELETE') return {}
        if (opts.error) return { status: 'error', errorCode: opts.error }
        return {
          id,
          status: finished ? 'ready' : 'waiting',
          authorizationUrl: opts.link ?? link,
          userInfo: { email: 'private@example.org' },
        }
      },
      async close() {
        closed++
      },
    }),
  })
  const clients = createConnections({
    qwenLogin: auth,
    native: {
      discover: async () =>
        opts.omit
          ? []
          : [
              {
                id: 'qwencli',
                name: 'Qwen Code',
                status: opts.missing ? 'missing' : 'installed',
                cliInstalled: !opts.missing,
                cliSource: opts.source,
                models: [],
              },
            ],
      invoke: async (task) => {
        tasks.push(task)
        if (opts.invoke) return opts.invoke(task)
        return 'ok'
      },
      openLogin: opts.terminal ?? (async () => 'window'),
    },
  })
  const app = createApp(clients)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(async () => {
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await auth.cancel()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const headers = { origin, 'content-type': 'application/json', 'x-local-client': '1' }
  const post = (action, extra = {}, config = {}) =>
    fetch(origin + '/api/qwen-login', {
      method: 'POST',
      headers: { ...headers, ...config },
      body: JSON.stringify({ action, ...extra }),
    })
  async function row() {
    const data = await (await fetch(origin + '/api/clients', { headers })).json()
    assert.doesNotMatch(JSON.stringify(data), /TEST-ONLY|private@example|user_code|11111111-2222|Bearer /)
    return data.clients[0]
  }
  async function until(status) {
    for (let n = 0; n < 80; n++) {
      const r = await row()
      if (r.qwenLogin === status) return r
      await pause(15)
    }
    assert.fail('not reached ' + status)
  }
  return {
    clients,
    origin,
    headers,
    post,
    row,
    until,
    finish() {
      finished = true
    },
    closed: () => closed,
    opened,
    calls,
    tasks,
  }
}

test('a confirmed Qwen session is distinct from a pending exact model check', async (t) => {
  const gate = Promise.withResolvers()
  const f = await fixture(t, { signedIn: true, modelGate: gate.promise })
  try {
    assert.equal((await f.post('start')).status, 200)
    const pending = await f.until('starting')
    assert.equal(pending.qwenModelCheck, true)
    assert.equal(pending.qwenBlocked, true)
    assert.deepEqual(pending.verifiedModels, [])
    assert.deepEqual(f.tasks, [])
  } finally {
    gate.resolve()
  }
  const complete = await f.until('connected')
  assert.equal(complete.qwenModelCheck, undefined)
  assert.deepEqual(complete.verifiedModels, ['qwen-allowed'])
})

test('a Qwen login click opens only the provider page and verifies a model before Use', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.row()).qwenLogin, 'available')
  assert.equal((await f.post('start')).status, 200)
  assert.equal((await f.until('waiting')).status, 'installed')
  assert.deepEqual(f.opened, [link])
  assert.equal((await f.post('start')).status, 409)
  assert.equal((await f.post('open')).status, 200)
  assert.deepEqual(f.opened, [link, link])
  f.finish()
  const connection = await f.until('connected')
  assert.equal(connection.status, 'ready')
  assert.deepEqual(connection.verifiedModels, ['qwen-allowed'])
  assert.equal(f.closed(), 1)
  assert.equal((await f.post('open')).status, 409)
  await f.clients.invoke({ provider: 'qwencli', prompt: 'a' })
  assert.equal(f.tasks[0].model, 'qwen-allowed')
  assert.equal(f.tasks[0].qwenSubscription, true)
  await f.clients.openLogin('qwencli')
  assert.equal((await f.row()).qwenLogin, 'available')
})
test('Qwen login cannot be redirected, forged, or started from another origin', async (t) => {
  for (const url of [
    link.replace('chat.qwen.ai', 'example.org'),
    link.replace('authorize', 'settings'),
    link.replace('TEST-ONLY', 'x%26calc'),
    link.replace('https', 'http'),
  ]) {
    const f = await fixture(t, { link: url })
    assert.equal((await f.post('start', {}, { origin: 'https://example.org' })).status, 403)
    assert.equal((await f.post('start', { url })).status, 400)
    assert.equal((await f.post('unknown')).status, 400)
    assert.equal((await f.post('start')).status, 200)
    await f.until('failed')
    assert.deepEqual(f.opened, [])
    assert.equal(f.closed(), 1)
  }
})
test('Qwen cancellation releases the local daemon and invalidates a pending approval', async (t) => {
  const f = await fixture(t)
  await f.post('start')
  await f.until('waiting')
  assert.equal((await f.post('cancel')).status, 200)
  f.finish()
  await pause(40)
  assert.equal((await f.row()).qwenLogin, 'available')
  assert.ok(f.calls.some(([route, m]) => m === 'DELETE' && route === path + '/flows/' + id))
  assert.equal(f.closed(), 1)
})
test('signed-in without a subscription and unavailable network do not grant access', async (t) => {
  for (const opts of [{ signedIn: true, modelError: 'subscription_required' }, { error: 'network_error' }]) {
    const f = await fixture(t, opts)
    await f.post('start')
    const row = await f.until('failed')
    assert.equal(row.qwenError, opts.signedIn ? 'subscription' : 'network')
    assert.equal(row.status, 'installed')
    assert.deepEqual(f.opened, [])
  }
})
test('existing Qwen subscriptions verify without opening a second page', async (t) => {
  const f = await fixture(t, { signedIn: true })
  await f.post('start')
  await f.until('connected')
  assert.deepEqual(f.opened, [])
  assert.deepEqual(f.calls, [
    [path, 'GET'],
    [path + '/model', 'POST'],
  ])
})

const ask = { provider: 'qwencli', prompt: 'hello' }
test('a temporary missing CLI or failed scan preserves read-only revalidation without undoing user cancellation', async (t) => {
  const opts = { signedIn: true }
  const f = await fixture(t, opts)
  await f.post('start')
  await f.until('connected')
  for (const key of ['missing', 'omit']) {
    opts[key] = true
    await f.clients.discover(true)
    await assert.rejects(f.clients.invoke(ask))
    opts[key] = false
    assert.equal((await f.row()).qwenBlocked, true)
    await f.clients.discover(true, true)
    assert.equal((await f.row()).qwenLogin, 'connected')
  }
  await f.post('cancel')
  opts.missing = true
  await f.clients.discover(true)
  opts.missing = false
  await f.clients.discover(true, true)
  assert.equal((await f.row()).qwenBlocked, true)
  assert.deepEqual(f.opened, [])
  assert.deepEqual(f.tasks, [])
})
test('no ordinary CLI charges during, after cancellation or after failed Qwen authorization without opt-in', async (t) => {
  const f = await fixture(t)
  await f.post('start')
  assert.equal((await f.until('waiting')).qwenBlocked, true)
  await assert.rejects(f.clients.invoke(ask))
  await f.post('cancel')
  await assert.rejects(f.clients.invoke(ask))
  assert.equal(f.tasks.length, 0)
  assert.equal((await f.post('default')).status, 200)
  await f.clients.invoke(ask)
  assert.equal(f.tasks.length, 1)
  assert.ok(!f.tasks[0].qwenSubscription)
  const failed = await fixture(t, { error: 'network_error' })
  await failed.post('start')
  await failed.until('failed')
  await assert.rejects(failed.clients.invoke(ask))
  assert.equal(failed.tasks.length, 0)
})

test('failed terminal launch retains the subscription, and changing accounts invalidates the old model', async (t) => {
  const opts = {
    signedIn: true,
    model: 'former',
    terminal: async () => {
      throw Error('terminal failed')
    },
  }
  const f = await fixture(t, opts)
  await f.post('start')
  await f.until('connected')
  await assert.rejects(f.clients.openLogin('qwencli'))
  assert.equal((await f.row()).qwenLogin, 'connected')
  await f.clients.invoke(ask)
  assert.equal(f.tasks[0].qwenSubscription, true)
  opts.model = 'current'
  await f.post('start')
  await f.until('connected')
  await assert.rejects(f.clients.invoke({ ...ask, model: 'former' }))
  await f.clients.invoke(ask)
  assert.deepEqual(
    f.tasks.map((s) => s.model),
    ['former', 'current'],
  )
})

test('a terminal login, default switch or subscription login cannot race a running task', async (t) => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const opts = {
    signedIn: true,
    invoke: async () => {
      started.resolve()
      await gate.promise
      return 'ok'
    },
  }
  const f = await fixture(t, opts)
  await f.post('start')
  await f.until('connected')
  const post = (name, body) =>
    fetch(f.origin + '/api/' + name, { headers: f.headers, method: 'POST', body: JSON.stringify(body) })
  const running = post('run', { mode: 'single', prompt: 'demo', steps: [{ provider: 'qwencli' }] })
  await started.promise
  try {
    assert.equal((await post('login', { provider: 'qwencli' })).status, 409)
    for (const action of ['start', 'default', 'cancel']) assert.equal((await f.post(action)).status, 409)
  } finally {
    gate.resolve()
    await (await running).text()
  }
  assert.equal((await f.row()).status, 'ready')
})
test('a transient subscription check can recover without opening another login or billing an API', async (t) => {
  const opts = { signedIn: true }
  const f = await fixture(t, opts)
  const refresh = () =>
    fetch(f.origin + '/api/clients/refresh', {
      headers: f.headers,
      method: 'POST',
      body: JSON.stringify({ accounts: true }),
    })
  await f.post('start')
  await f.until('connected')
  opts.unreachable = true
  await refresh()
  assert.equal((await f.row()).qwenError, 'network')
  await assert.rejects(f.clients.invoke(ask))
  opts.unreachable = false
  await refresh()
  assert.equal((await f.row()).qwenLogin, 'connected')
  assert.deepEqual(f.opened, [])
  opts.unreachable = true
  await refresh()
  await f.post('cancel')
  opts.unreachable = false
  await refresh()
  assert.equal((await f.row()).qwenBlocked, true)
  assert.equal((await f.row()).qwenLogin, 'available')
})

test('automatic Qwen retries are bounded, read-only and never clear a cancellation', async (t) => {
  let now = 1000
  const opts = { signedIn: true, now: () => now }
  const f = await fixture(t, opts)
  await f.post('start')
  await f.until('connected')
  opts.unreachable = true
  await f.clients.discover(true, true)
  const initial = f.closed()
  assert.equal((await f.row()).qwenError, 'network')
  assert.equal(f.closed(), initial)
  for (const ms of [5000, 15000, 60000]) {
    now += ms
    await f.row()
    assert.equal((await f.until('failed')).qwenBlocked, true)
  }
  now += 900000
  opts.unreachable = false
  assert.equal((await f.row()).qwenError, 'network')
  assert.equal(f.closed(), initial + 3)
  await f.clients.discover(true, true)
  await f.until('connected')
  opts.unreachable = true
  await f.clients.discover(true, true)
  now += 5000
  opts.unreachable = false
  await f.until('connected')
  opts.unreachable = true
  await f.clients.discover(true, true)
  await f.post('cancel')
  now += 5000
  opts.unreachable = false
  assert.equal((await f.row()).qwenLogin, 'available')
  assert.equal((await f.row()).qwenBlocked, true)
  assert.deepEqual(f.opened, [])
})

test('manual refresh rechecks an existing subscription and never starts a login on logout', async (t) => {
  const opts = { signedIn: true }
  const f = await fixture(t, opts)
  await f.post('start')
  await f.until('connected')
  opts.signedIn = false
  await fetch(f.origin + '/api/clients/refresh', {
    headers: f.headers,
    method: 'POST',
    body: JSON.stringify({ accounts: true }),
  })
  const row = await f.row()
  assert.equal(row.status, 'installed')
  assert.equal(row.qwenBlocked, true)
  assert.deepEqual(f.opened, [])
  await assert.rejects(f.clients.invoke(ask))
})

test('a substituted Qwen CLI must verify the selected subscription before use, with no fallback', async (t) => {
  const opts = { signedIn: true, source: 'managed' }
  const f = await fixture(t, opts)
  assert.equal((await f.post('start')).status, 200)
  await f.until('connected')
  const before = f.clients.connectionRevision('qwencli')
  opts.source = 'system'
  const switched = await f.row()
  assert.notEqual(before, f.clients.connectionRevision('qwencli'))
  assert.equal(switched.qwenBlocked, true)
  assert.deepEqual(switched.verifiedModels, [])
  assert.equal(switched.workspaceDefault, undefined)
  await assert.rejects(f.clients.invoke(ask))
  assert.deepEqual(f.tasks, [])
  opts.model = 'replacement'
  await f.clients.discover(true, true)
  assert.deepEqual((await f.until('connected')).verifiedModels, ['replacement'])
  const verified = f.clients.connectionRevision('qwencli')
  await f.clients.discover(true, true)
  assert.equal(f.clients.connectionRevision('qwencli'), verified)
  opts.model = 'new-default'
  await f.clients.discover(true, true)
  assert.notEqual(f.clients.connectionRevision('qwencli'), verified)
  assert.deepEqual(f.opened, [])
})

test('restart remembers only the Qwen billing choice, never cached authorization or a personal identifier', async (t) => {
  const { mkdtemp, rm, readFile, readdir } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'concentus-qwen-pref-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const choiceFile = join(dir, 'qwen-subscription')
  const fresh = () =>
    createQwenLogin({
      choiceFile,
      launch: async () => ({
        async request(route) {
          return route === path ? { signedIn: true, enabled: true } : { modelId: 'test-model' }
        },
        async close() {},
      }),
    })
  const a = fresh()
  assert.equal(await a.request({ action: 'start' }), 200)
  await a.cancel()
  const b = fresh()
  assert.equal(b.model(), undefined)
  assert.equal(b.blocked(), true)
  assert.equal(await readFile(choiceFile, 'utf8'), 'subscription')
  await b.revalidate()
  assert.equal(b.model(), 'test-model')
  await b.request({ action: 'default' })
  assert.deepEqual(await readdir(dir), [])
  assert.equal(fresh().blocked(), false)
})
test('offline startup preserves a saved subscription until an explicit switch, without any auth calls', async (t) => {
  const { mkdtemp, rm, writeFile, readdir } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'concentus-qwen-offline-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const choiceFile = join(dir, 'qwen-subscription')
  await writeFile(choiceFile, 'subscription')
  const launch = t.mock.fn(() => assert.fail('unexpected authorization'))
  const qwenLogin = createQwenLogin({ choiceFile, offline: true, launch })
  const native = {
    discover: async () => [{ id: 'qwencli', status: 'installed', models: [] }],
    openLogin: t.mock.fn(),
    invoke: t.mock.fn(async () => 'existing configuration'),
  }
  const service = createConnections({ native, qwenLogin, discoverAccounts: () => false })
  t.after(() => service.clear())
  const [row] = await service.discover(true, true)
  assert.equal(row.qwenLogin, 'offline')
  assert.equal(row.qwenBlocked, true)
  await qwenLogin.revalidate()
  for (const action of ['start', 'open']) assert.equal(await service.qwenLogin({ action }), 409)
  await assert.rejects(service.openLogin('qwencli'))
  await assert.rejects(service.invoke(ask))
  await assert.rejects(service.invoke({ ...ask, model: 'old-subscription' }))
  assert.equal(
    launch.mock.callCount() + native.openLogin.mock.callCount() + native.invoke.mock.callCount(),
    0,
  )
  assert.equal(await service.qwenLogin({ action: 'default' }), 200)
  assert.equal(await service.invoke(ask), 'existing configuration')
  assert.equal(native.invoke.mock.callCount(), 1)
  assert.deepEqual(await readdir(dir), [])
})

test('CLI authorization failure rechecks the session before a later Qwen task can run', async (t) => {
  const opts = {
    signedIn: true,
    invoke: async () => {
      opts.signedIn = false
      throw Object.assign(Error('client failure'), { code: 'ECLIEXIT' })
    },
  }
  const f = await fixture(t, opts)
  await f.post('start')
  await f.until('connected')
  await assert.rejects(f.clients.invoke(ask))
  assert.equal((await f.row()).qwenBlocked, true)
  await assert.rejects(f.clients.invoke(ask))
  assert.equal(f.tasks.length, 1)
})
