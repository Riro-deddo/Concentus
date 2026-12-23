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
    open: async (url) => {
      opened.push(url)
    },
    launch: async () => ({
      async request(route, method = 'GET') {
        calls.push([route, method])
        if (route === path) return { enabled: true, signedIn: !!opts.signedIn }
        if (route === path + '/model')
          return opts.modelError ? { code: opts.modelError } : { modelId: opts.model ?? 'qwen-allowed' }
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
      discover: async () => [
        { id: 'qwencli', name: 'Qwen Code', status: 'installed', cliInstalled: true, models: [] },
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
