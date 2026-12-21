import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { createWebUI } from '../server/openwebui.mjs'

const account = { email: 'user@example.invalid', password: 'dummy-pass' }
const login = { token: 'test-session', refresh_token: 'test-refresh' }
const models = { data: [{ id: 'qwen3:8b' }] }
const task = { model: 'qwen3:8b', prompt: '测试' }
const answer = { choices: [{ message: { content: '已完成' } }] }

function mock(...responses) {
  const calls = []
  const webui = createWebUI({
    port: '3000',
    async fetchImpl(url, options) {
      calls.push({ url, ...options })
      const value = responses.shift()
      if (value instanceof Error) throw value
      return value instanceof Response ? value : Response.json(value ?? {})
    },
  })
  return { webui, calls }
}

test('WebUI uses a fixed loopback server, exposes only public model IDs and signs out', async () => {
  const data = [
    'qwen3:8b',
    'qwen3:8b',
    'chat/large[1m]',
    'bad id',
    '-x',
    null,
    login.token,
    login.refresh_token,
    account.password,
  ].map((id) => ({ id }))
  const { webui, calls } = mock(login, { data }, answer)
  assert.equal(webui.info().status, 'login')
  assert.equal(await webui.connect(account), undefined)
  const info = webui.info()
  assert.equal(info.status, 'ready')
  assert.equal(info.origin, 'http://127.0.0.1:3000')
  assert.deepEqual(info.models, ['qwen3:8b', 'chat/large[1m]'])
  assert.deepEqual(info.verifiedModels, info.models)
  info.verifiedModels.push('injected')
  assert.deepEqual(webui.info().verifiedModels, info.models)
  assert.doesNotMatch(JSON.stringify(info), /user@example|dummy-pass|test-session|test-refresh/)
  info.models.push('invalid')
  await assert.rejects(webui.invoke({ ...task, model: 'invalid' }), /可用模型/)
  assert.equal(await webui.invoke(task), '已完成')
  await webui.disconnect()
  assert.equal(webui.info().status, 'login')
  assert.deepEqual(webui.info().verifiedModels, [])
  await assert.rejects(webui.invoke(task), /登录/)
  assert.deepEqual(
    calls.map(({ method, url }) => [method, url]),
    [
      ['POST', info.origin + '/api/v1/auths/signin'],
      ['GET', info.origin + '/api/models'],
      ['POST', info.origin + '/api/chat/completions'],
      ['POST', info.origin + '/api/v1/auths/signout'],
    ],
  )
  assert.ok(calls.every((call) => call.redirect === 'error' && call.signal))
  assert.deepEqual(JSON.parse(calls[0].body), account)
  assert.equal(calls[0].headers.Authorization, undefined)
  for (const call of calls.slice(1)) {
    assert.equal(call.headers.Authorization, 'Bearer test-session')
    assert.doesNotMatch(JSON.stringify(call), /user@example|dummy-pass|test-refresh/)
  }
  assert.deepEqual(JSON.parse(calls[2].body), {
    model: task.model,
    messages: [{ role: 'user', content: task.prompt }],
    stream: false,
  })
})

test('WebUI sends a token budget and isolates length-limited output from secret echoes', async () => {
  const partial = (content) => ({
    choices: [{ finish_reason: 'length', message: { content } }],
    usage: { completion_tokens: 512 },
  })
  const { webui, calls } = mock(login, models, partial('片段'), partial(login.token), partial('片段'))
  await webui.connect(account)
  const relay = { ...task, tokenLimit: 512 }
  assert.deepEqual(await webui.invoke(relay), {
    text: '片段',
    limited: true,
    limitApplied: true,
    outputTokens: 512,
  })
  assert.equal(JSON.parse(calls.at(-1).body).max_tokens, 512)
  await assert.rejects(webui.invoke(relay), /有效文本/)
  await assert.rejects(webui.invoke(task), /截断/)
  await webui.disconnect()
})

test('WebUI refresh shares one request, respects the interval, and only sends the active token', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const next = {
    data: [
      { id: 'model-b' },
      { id: 'model-b' },
      { id: 'disabled', is_active: false },
      { id: 'inactive', info: { is_active: false } },
      { id: account.password },
      { id: login.refresh_token },
      { id: 'echo-' + login.token },
    ],
  }
  const { webui, calls } = mock(login, models, next, { data: [] }, models)
  await webui.refreshModels(true)
  assert.equal(calls.length, 0)
  await webui.connect(account)
  const { expiresAt } = webui.info()
  now += 29_999
  await webui.refreshModels()
  assert.equal(calls.length, 2)
  now++
  await Promise.all([webui.refreshModels(), webui.refreshModels(true), webui.refreshModels()])
  assert.equal(calls.length, 3)
  assert.deepEqual(webui.info().verifiedModels, ['model-b'])
  assert.deepEqual(webui.info().models, ['model-b'])
  await assert.rejects(webui.invoke(task), /可用模型/)
  await webui.refreshModels(true)
  assert.deepEqual(webui.info().verifiedModels, [])
  assert.deepEqual(webui.info().models, [])
  await webui.refreshModels(true)
  assert.deepEqual(webui.info().verifiedModels, [task.model])
  assert.equal(webui.info().expiresAt, expiresAt)
  assert.equal(calls.length, 5)
  for (const call of calls.slice(1)) {
    assert.equal(call.url, 'http://127.0.0.1:3000/api/models')
    assert.equal(call.method, 'GET')
    assert.equal(call.body, undefined)
    assert.equal(call.headers.Authorization, 'Bearer ' + login.token)
    assert.doesNotMatch(JSON.stringify(call), /user@example|dummy-pass|test-refresh/)
  }
  await webui.disconnect()
})

test('WebUI hides stale grants on list errors, retries, and forgets revoked sessions', async () => {
  const { webui, calls } = mock(
    login,
    models,
    new Error(login.token),
    new Response(account.password, { status: 403 }),
    { error: login.refresh_token, data: models.data },
    models,
    new Response(null, { status: 401 }),
  )
  await webui.connect(account)
  for (let attempt = 0; attempt < 3; attempt++) {
    await webui.refreshModels(true)
    assert.deepEqual(webui.info().verifiedModels, [])
    assert.match(webui.info().discoveryError, /刷新/)
    assert.doesNotMatch(JSON.stringify(webui.info()), /dummy-pass|test-session|test-refresh/)
  }
  await webui.refreshModels(true)
  assert.equal(webui.info().discoveryError, undefined)
  assert.deepEqual(webui.info().verifiedModels, [task.model])
  await webui.refreshModels(true)
  assert.equal(webui.info().status, 'login')
  assert.deepEqual(webui.info().verifiedModels, [])
  await webui.refreshModels(true)
  assert.equal(calls.length, 7)
})

test('WebUI model denial overrides the account list until a successful invocation', async () => {
  const both = { data: [...models.data, { id: 'second' }] }
  const { webui } = mock(login, both, new Response(null, { status: 403 }), both, answer)
  await webui.connect(account)
  await assert.rejects(webui.invoke(task), /权限/)
  assert.deepEqual(webui.info().verifiedModels, ['second'])
  await webui.refreshModels(true)
  assert.deepEqual(webui.info().verifiedModels, ['second'])
  assert.equal(await webui.invoke(task), '已完成')
  assert.deepEqual(webui.info().verifiedModels, [task.model, 'second'])
  await webui.disconnect()
})

test('WebUI rejects late model updates and stale unauthorized responses after a new login', async () => {
  for (const late of [Response.json(models), new Response(null, { status: 401 })]) {
    let signal
    const gate = Promise.withResolvers()
    const responses = [login, models, gate.promise, {}, login, { data: [{ id: 'current' }] }, {}]
    const webui = createWebUI({
      port: '3000',
      async fetchImpl(url, options) {
        const value = responses.shift()
        if (value === gate.promise) {
          signal = options.signal
          return value
        }
        return Response.json(value)
      },
    })
    await webui.connect(account)
    const pending = webui.refreshModels(true)
    await webui.connect(account)
    assert.ok(signal.aborted)
    gate.resolve(late)
    await pending
    assert.deepEqual(webui.info().verifiedModels, ['current'])
    assert.equal(webui.info().discoveryError, undefined)
    await webui.disconnect()
  }
})

test('WebUI native transport requests bearer sessions from an offline fake service without browser metadata', async (t) => {
  const seen = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    req.resume()
    res.setHeader('Set-Cookie', 'ignored=test-cookie')
    const payload = { '/api/v1/auths/signin': login, '/api/models': models, '/api/chat/completions': answer }[
      req.url
    ]
    res.end(JSON.stringify(payload ?? {}))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const webui = createWebUI({ port: server.address().port })
  await webui.connect(account)
  assert.equal(await webui.invoke(task), '已完成')
  await webui.disconnect()
  assert.equal(seen.length, 4)
  for (const { headers } of seen) {
    assert.equal(headers.cookie, undefined)
    assert.equal(headers['sec-fetch-mode'], undefined)
  }
  assert.equal(seen[1].headers.authorization, 'Bearer test-session')
})

test('WebUI rejects client-supplied destinations and malformed server ports', async () => {
  for (const port of ['0', '65536', '-1', 'https://a.invalid', '3000/path', '3000@a.invalid', '3000.0']) {
    assert.throws(() => createWebUI({ port }), /端口/)
  }
  const { webui, calls } = mock()
  for (const extra of [{ origin: 'http://a.invalid' }, { port: 5555 }, { url: 'http://a.invalid' }]) {
    await assert.rejects(webui.connect({ ...account, ...extra }), /邮箱和密码/)
  }
  assert.equal(calls.length, 0)
})

test('WebUI keeps secrets and upstream errors out of login errors', async () => {
  for (const [response, message] of [
    [{ mfa_required: true, token: login.token }, /双因素/],
    [{}, /会话令牌/],
    [new Response('dummy-pass', { status: 401 }), /邮箱和密码/],
    [new Response('dummy-pass', { status: 403 }), /Bearer/],
    [new Response('dummy-pass', { status: 307, headers: { Location: 'https://a.invalid' } }), /重定向/],
    [new Response('dummy-pass'), /格式/],
    [new Response('x'.repeat(65537)), /过大/],
    [new Error('dummy-pass test-session'), /无法连接/],
  ]) {
    const { webui, calls } = mock(response)
    await assert.rejects(webui.connect(account), (error) => {
      assert.match(error.message, message)
      assert.doesNotMatch(error.message, /dummy-pass|test-session/)
      return true
    })
    assert.equal(calls.length, 1)
    assert.equal(webui.info().status, 'login')
  }
})

test('WebUI drops sessions with no usable models, expired sessions and unauthorized calls', async () => {
  const empty = mock(login, { data: [{ id: 'invalid id' }] })
  await assert.rejects(empty.webui.connect(account), /没有可用模型/)
  assert.match(empty.calls.at(-1).url, /signout$/)
  assert.equal(empty.webui.info().status, 'login')
  const expired = mock({ ...login, expires_at: 1 })
  await assert.rejects(expired.webui.connect(account), /过期/)
  assert.equal(expired.webui.info().status, 'login')
  const { webui } = mock(login, models, new Response('test-session', { status: 401 }))
  await webui.connect(account)
  await assert.rejects(webui.invoke(task), /失效/)
  assert.equal(webui.info().status, 'login')
})

test('WebUI never refreshes credentials and caps local lifetime at 15 minutes', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { webui, calls } = mock({ ...login, expires_at: now / 1000 + 3600 }, models)
  await webui.connect(account)
  Date.now.mock.mockImplementation(() => now + 15 * 60_000)
  assert.equal(webui.info().status, 'login')
  assert.deepEqual(webui.info().models, [])
  assert.deepEqual(webui.info().verifiedModels, [])
  assert.match(calls.at(-1).url, /signout$/)
  await webui.refreshModels(true)
  assert.equal(calls.length, 3)
})

test('WebUI cancels pending connections and rejects canceled tasks and token echoes', async () => {
  const { webui, calls } = mock(
    login,
    models,
    { choices: [{ message: { content: login.token } }] },
    new Error('test-session'),
  )
  const pending = webui.connect(account)
  await webui.disconnect()
  await assert.rejects(pending, /取消/)
  assert.equal(calls.length, 0)
  await webui.connect(account)
  await assert.rejects(webui.invoke({ ...task, signal: AbortSignal.abort('test-session') }), /取消/)
  await assert.rejects(webui.invoke(task), /有效文本/)
  await webui.disconnect()
  assert.equal(webui.info().status, 'login')
})
