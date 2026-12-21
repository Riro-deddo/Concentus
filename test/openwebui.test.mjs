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
  assert.doesNotMatch(JSON.stringify(info), /user@example|dummy-pass|test-session|test-refresh/)
  info.models.push('invalid')
  await assert.rejects(webui.invoke({ ...task, model: 'invalid' }), /可用模型/)
  assert.equal(await webui.invoke(task), '已完成')
  await webui.disconnect()
  assert.equal(webui.info().status, 'login')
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
  assert.match(calls.at(-1).url, /signout$/)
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
