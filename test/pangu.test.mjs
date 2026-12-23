import test from 'node:test'
import assert from 'node:assert/strict'
import { createPangu } from '../server/pangu.mjs'
import { ConnectionError } from '../server/errors.mjs'

const region = 'cn-southwest-2'
const project = { name: region, id: '1234567890abcdef1234567890abcdef' }
const account = {
  domain: 'test-domain',
  username: 'test-user',
  password: ' test-pass ',
  model: 'deploy_02-a',
}
const task = { model: account.model, prompt: '简单介绍一下长江。' }
const secret = 'test-session-token'
const answer = (content) => Response.json({ choices: [{ message: { content } }] })

function auth(overrides = {}, token = secret) {
  return Response.json(
    {
      token: { project, expires_at: new Date(Date.now() + 86_400_000).toISOString(), ...overrides },
    },
    { status: 201, headers: { 'X-Subject-Token': token } },
  )
}

function mock(...responses) {
  const calls = []
  const pangu = createPangu({
    async fetchImpl(url, request) {
      calls.push({ url, ...request })
      const response = responses.shift()
      if (response instanceof Error) throw response
      return response
    },
  })
  return { pangu, calls }
}

test('Pangu uses project-scoped IAM login and sends only the session to the pinned V1 deployment', async () => {
  const { pangu, calls } = mock(auth(), answer(' 完成 '))
  assert.equal(pangu.info().status, 'login')
  assert.deepEqual(pangu.info().models, [])
  assert.equal(await pangu.connect(account), undefined)
  const info = pangu.info()
  assert.equal(info.id, 'pangu')
  assert.equal(info.name, '华为云盘古')
  assert.equal(info.status, 'ready')
  assert.deepEqual(info.models, [account.model])
  assert.deepEqual(info.verifiedModels, [])
  assert.doesNotMatch(JSON.stringify(info), /test-|1234567890abcdef/)
  info.models.push('different')
  await assert.rejects(pangu.invoke({ ...task, model: 'different' }), /部署/)
  assert.equal(await pangu.invoke(task), '完成')
  assert.deepEqual(pangu.info().verifiedModels, [account.model])
  pangu.info().verifiedModels.push('forged')
  assert.deepEqual(pangu.info().verifiedModels, [account.model])
  await pangu.disconnect()
  await assert.rejects(pangu.invoke(task), /登录/)
  assert.equal(pangu.info().status, 'login')
  assert.deepEqual(pangu.info().verifiedModels, [])
  assert.equal(calls.length, 2)
  assert.ok(calls.every((call) => call.method === 'POST' && call.redirect === 'error' && call.signal))
  const [login, invoke] = calls
  assert.equal(login.url, 'https://iam.cn-southwest-2.myhuaweicloud.com/v3/auth/tokens')
  assert.deepEqual(JSON.parse(login.body), {
    auth: {
      identity: {
        methods: ['password'],
        password: {
          user: { name: account.username, password: account.password, domain: { name: account.domain } },
        },
      },
      scope: { project: { name: region } },
    },
  })
  assert.equal(
    invoke.url,
    'https://mastudio.cn-southwest-2.myhuaweicloud.com/v1/' +
      project.id +
      '/deployments/' +
      account.model +
      '/chat/completions',
  )
  assert.equal(invoke.headers['X-Auth-Token'], secret)
  assert.doesNotMatch(JSON.stringify(invoke), /test-domain|test-user|test-pass/)
  assert.deepEqual(JSON.parse(invoke.body), {
    messages: [{ role: 'user', content: task.prompt }],
    stream: false,
  })
})

test('Pangu relay caps generation, keeps partial text and rejects token echoes', async () => {
  const partial = (content) =>
    Response.json({
      choices: [{ finish_reason: 'length', message: { content } }],
      usage: { completion_tokens: 512 },
    })
  const { pangu, calls } = mock(auth(), partial('片段'), partial(secret))
  await pangu.connect(account)
  const relay = { ...task, tokenLimit: 512 }
  assert.deepEqual(await pangu.invoke(relay), {
    text: '片段',
    limited: true,
    limitApplied: true,
    outputTokens: 512,
  })
  assert.equal(JSON.parse(calls.at(-1).body).max_tokens, 512)
  await assert.rejects(pangu.invoke(relay), /文本/)
  await pangu.disconnect()
})

test('Pangu keeps the deployment grant during rate limiting and clears a denial after manual retry', async () => {
  const { pangu } = mock(
    auth(),
    answer('ok'),
    Response.json({ error: { code: 429 } }),
    Response.json({ error_code: 'forbidden' }),
    answer('ok'),
  )
  await pangu.connect(account)
  await pangu.invoke(task)
  await assert.rejects(pangu.invoke(task))
  assert.deepEqual(pangu.info().verifiedModels, [account.model])
  await assert.rejects(pangu.invoke(task))
  assert.deepEqual(pangu.info().deniedModels, [account.model])
  await pangu.invoke(task)
  assert.deepEqual(pangu.info().deniedModels, undefined)
})

test('Pangu grants require an exact deployment success and end on denial or session replacement', async () => {
  const { pangu } = mock(
    auth(),
    answer(''),
    answer('ok'),
    new Response(null, { status: 403 }),
    answer('ok'),
    new Response(null, { status: 404 }),
    answer('ok'),
    Response.json({ error_code: 'forbidden' }),
    answer('ok'),
    auth(),
    answer('ok'),
    new Response(null, { status: 401 }),
  )
  await pangu.connect(account)
  await assert.rejects(pangu.invoke(task), /文本/)
  assert.deepEqual(pangu.info().verifiedModels, [])
  for (const message of [/权限/, /权限/, /文本/]) {
    await pangu.invoke(task)
    assert.deepEqual(pangu.info().verifiedModels, [account.model])
    await assert.rejects(pangu.invoke(task), message)
    assert.deepEqual(pangu.info().verifiedModels, [])
  }
  await pangu.invoke(task)
  await pangu.connect(account)
  assert.deepEqual(pangu.info().verifiedModels, [])
  await pangu.invoke(task)
  await assert.rejects(pangu.invoke(task), /登录/)
  assert.equal(pangu.info().status, 'login')
  assert.deepEqual(pangu.info().verifiedModels, [])
})

test('Pangu rejects arbitrary destinations, invalid deployment IDs, main account and malformed login before fetch', async () => {
  const { pangu, calls } = mock()
  for (const model of [
    '',
    '..',
    'a..b',
    'a/b',
    '//host',
    'a%2Fb',
    'a?b',
    'a#c',
    'a\\b',
    'a'.repeat(129),
    123,
  ]) {
    await assert.rejects(pangu.connect({ ...account, model }), /部署/)
  }
  for (const extra of [
    { url: 'https://a.invalid' },
    { region: 'cn-north-4' },
    { project: 'other' },
    { username: account.domain.toUpperCase() },
    { domain: ' ' },
    { username: null },
    { password: ' ' },
    { password: 'x'.repeat(4097) },
    { password: account.model },
  ])
    await assert.rejects(pangu.connect({ ...account, ...extra }))
  assert.equal(calls.length, 0)
})

test('Pangu requires the expected project, a valid token and expiry; rejects redirects, MFA and unsafe responses', async () => {
  for (const response of [
    auth({ project: { ...project, id: '../other' } }),
    auth({ project: { ...project, name: 'cn-north-4' } }),
    auth({ user: { id: 'root', domain: { id: 'root' } } }),
    auth({ expires_at: 'invalid' }),
    auth({ expires_at: '2000-01-01T00:00:00Z' }),
    auth({}, ''),
    auth({}, 'bad token'),
    auth({ mfa_required: true }),
    new Response('test-pass', { status: 401 }),
    new Response('test-pass', { status: 307, headers: { Location: 'https://a.invalid' } }),
    new Response('test-pass', { status: 201 }),
    new Response('x'.repeat(1024 * 1024 + 1), { status: 201 }),
    new Error('test-pass test-session-token'),
  ]) {
    const { pangu, calls } = mock(response)
    await assert.rejects(pangu.connect(account), (error) => {
      assert.ok(error instanceof ConnectionError)
      assert.doesNotMatch(error.message, /test-/)
      return true
    })
    assert.equal(calls.length, 1)
    assert.equal(pangu.info().status, 'login')
  }
})

test('Pangu applies deadlines to login and inference without retrying either request', async (t) => {
  const { pangu, calls } = mock(auth())
  const limits = []
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    limits.push(ms)
    return limits.length === 2 ? new AbortController().signal : AbortSignal.abort(secret)
  })
  await assert.rejects(pangu.connect(account), /超时/)
  assert.equal(pangu.info().status, 'login')
  await pangu.connect(account)
  await assert.rejects(pangu.invoke(task), /超时/)
  assert.deepEqual(limits, [15_000, 15_000, 300_000])
  assert.equal(calls.length, 1)
  await pangu.disconnect()
})

test('Pangu does not relay secrets, partial replies, oversized messages or upstream errors', async () => {
  const { pangu, calls } = mock(
    auth(),
    answer('echo ' + secret),
    answer(' '),
    new Error(secret),
    new Response(secret, { status: 307 }),
    new Response(secret, { status: 403 }),
    Response.json({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }),
    answer('x'.repeat(1024 * 1024)),
    new Response(secret, { status: 401 }),
  )
  await pangu.connect(account)
  await assert.rejects(pangu.invoke({ ...task, signal: AbortSignal.abort(secret) }), /取消/)
  await assert.rejects(pangu.invoke({ ...task, prompt: 'x'.repeat(1024 * 1024 + 1) }), /任务/)
  assert.equal(calls.length, 1)
  for (const pattern of [/文本/, /文本/, /连接/, /重定向/, /权限/, /截断/, /过大/, /登录/]) {
    await assert.rejects(pangu.invoke(task), (error) => {
      assert.match(error.message, pattern)
      assert.doesNotMatch(error.message, /test-/)
      return true
    })
  }
  assert.equal(pangu.info().status, 'login')
})

test('Pangu expires the session at the earlier of local and server limits without refreshing credentials', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { pangu, calls } = mock(
    auth(),
    answer('ok'),
    auth({ expires_at: new Date(now + 16 * 60_000).toISOString() }),
  )
  await pangu.connect(account)
  await pangu.invoke(task)
  assert.deepEqual(pangu.info().verifiedModels, [account.model])
  now += 15 * 60_000
  assert.equal(pangu.info().status, 'login')
  assert.deepEqual(pangu.info().verifiedModels, [])
  await pangu.connect(account)
  now += 60_000
  await assert.rejects(pangu.invoke(task), /登录/)
  assert.deepEqual(pangu.info().models, [])
  assert.equal(calls.length, 3)
})

test('Pangu disconnect cancels pending authentication and active requests even if a response arrives late', async () => {
  const { pangu, calls } = mock(auth(), auth(), answer('late reply'))
  const pending = pangu.connect(account)
  await pangu.disconnect()
  await assert.rejects(pending, /取消/)
  assert.equal(pangu.info().status, 'login')
  await pangu.connect(account)
  const running = pangu.invoke(task)
  await pangu.disconnect()
  await assert.rejects(running, /取消/)
  assert.ok(calls.at(-1).signal.aborted)
  assert.equal(pangu.info().status, 'login')
  assert.deepEqual(pangu.info().verifiedModels, [])
})
