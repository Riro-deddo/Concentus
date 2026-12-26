import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { createApiDispatch } from '../server/api-dispatch.mjs'
import { createTaskBudget } from '../server/task-budget.mjs'
import { createBoardInvoker } from '../server/board-invoke.mjs'
import { runModels } from '../server/workspace-team.mjs'
import { materialPrompt } from '../shared/materials.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }

const other = 'other-provider-test-81'
const own = 'local-provider-test-42'
const proxy = {
  enabled: true,
  type: 'https',
  host: 'proxy.invalid',
  port: 9443,
  auth: true,
  username: 'sample-proxy-account',
  password: 'sample-password-99',
  autoRefresh: false,
}
const step = { provider: 'deepseek', model: 'deepseek-chat', prompt: 'Summarize this.' }
function harness() {
  const sent = []
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: () => assert.fail('Unexpected external request'),
    testTransport: async () => sent.push('probe'),
    transport: async (url, init, proxy, direct, id) => {
      sent.push({ url, init, id })
      return Response.json(
        id === 'anthropic'
          ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }
          : id === 'openai'
            ? {
                output: [
                  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
                ],
              }
            : { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] },
      )
    },
  })
  function configure(provider, settings = proxy, action = 'save') {
    const revision = clients.apiSettings(provider).settings.revision
    return clients.configureApi(provider, { action, settings, revision })
  }
  return { clients, configure, sent }
}

test('only model input and protocol options reach each API, never incidental device or route fields', async () => {
  const { clients, configure, sent } = harness()
  for (const [provider, { models }] of Object.entries(cloud)) {
    await clients.connect({ provider, apiKey: own })
    await configure(provider)
    const prompt = 'approved text'
    const call = {
      provider,
      model: models[0],
      prompt,
      hostname: 'sample-machine',
      email: 'marker@example.invalid',
      ip: '192.0.2.20',
      os: 'testOS',
      workingDirectory: 'C:\\Users\\SampleOwner\\Docs',
      environment: 'env-marker',
      sessionId: 'session-marker',
      cookie: 'cookie-marker',
      history: 'private-text',
      file: 'file-marker',
      diagnostics: 'report-marker',
    }
    assert.equal(await clients.invoke(call), 'ok')
    const { init } = sent.at(-1)
    const data = JSON.parse(init.body)
    assert.deepEqual(
      Object.keys(data).sort(),
      (provider === 'openai'
        ? ['model', 'input', 'store', 'stream']
        : [
            'model',
            'messages',
            'stream',
            ...(provider === 'anthropic'
              ? ['max_tokens']
              : provider === 'bedrock'
                ? ['max_completion_tokens']
                : []),
          ]
      ).sort(),
    )
    if (provider === 'openai') assert.equal(data.input, prompt)
    else assert.deepEqual(data.messages, [{ role: 'user', content: prompt }])
    assert.doesNotMatch(
      JSON.stringify(init),
      /sample-machine|example\.invalid|192\.0\.2\.20|testOS|SampleOwner|-marker|private-text|sample-password|sample-proxy|proxy\.invalid/,
    )
    assert.ok(!init.body.includes(own))
    await assert.rejects(clients.invoke({ ...call, prompt: own }), { code: 'sensitive' })
    await clients.disconnect(provider)
  }
  assert.equal(sent.length, Object.keys(cloud).length)
})

test('same-session keys and proxy passwords are blocked even in attachments, JSON history and reviewer input', async () => {
  const { clients, configure, sent } = harness()
  await clients.connect({ provider: step.provider, apiKey: own })
  await clients.connect({ provider: 'openai', apiKey: other })
  await configure('openai')
  const complex = 'test_"quoted"\\password'
  await configure('anthropic', { ...proxy, password: complex })
  for (const value of [own, other, proxy.password, complex]) {
    for (const prompt of [
      materialPrompt({ steps: [{ material: value }] }, 0, step.prompt),
      'Review this\n' + JSON.stringify({ history: [{ answer: JSON.stringify({ note: value }) }] }),
    ]) {
      await assert.rejects(
        clients.invoke({ ...step, prompt }),
        (error) => error.code === 'sensitive' && !error.message.includes(value),
      )
    }
  }
  await assert.rejects(clients.invoke({ ...step, model: other }), { code: 'sensitive' })
  assert.equal(sent.length, 0)
})

test('short proxy passwords are blocked in credential fields without blocking ordinary digits in code', async () => {
  const { clients, sent, configure } = harness()
  await clients.connect({ provider: step.provider, apiKey: own })
  await configure('openai', { ...proxy, password: '42' })
  for (const prompt of ['password: 42', '密码：42', 'pwd = 42', '{"password":"42"}', '42'])
    await assert.rejects(clients.invoke({ ...step, prompt }), { code: 'sensitive' })
  assert.equal(await clients.invoke({ ...step, prompt: 'return 42' }), 'ok')
  assert.equal(sent.length, 1)
})

test('one API key cannot become another proxy credential or hostname, in either setup order', async () => {
  const { clients, configure, sent } = harness()
  await clients.connect({ provider: 'openai', apiKey: other })
  for (const action of ['save', 'test']) {
    for (const field of ['username', 'password', 'host']) {
      await assert.rejects(configure('deepseek', { ...proxy, [field]: other }, action), {
        code: field === 'host' ? 'host' : 'credentials',
      })
    }
  }
  await configure('anthropic', { ...proxy, password: own })
  await assert.rejects(clients.connect({ provider: 'deepseek', apiKey: own }), { code: 'credentials' })
  assert.equal(sent.length, 0)
})

test('credential-shaped literals in selected files stop before metering without altering ordinary code', async () => {
  const { clients, configure, sent } = harness()
  await clients.connect({ provider: step.provider, apiKey: own })
  await configure(step.provider, { ...proxy, maxCalls: 1 })
  const reserved = []
  const apiDispatch = createApiDispatch(clients, {
    steps: [step],
    language: 'en',
    onReserve: (_, n) => reserved.push(n),
  })
  const budget = createTaskBudget({ steps: [step], language: 'en', invoke: clients.invoke, apiDispatch })
  for (const content of [
    'DB_PASSWORD=synthetic-test-only-4321',
    '{"api_key":"synthetic-test-only-4321"}',
    'Authorization: Bearer exampleToken98abcdef',
    'postgres://operator:demo-password-4321@db.invalid/data',
    '-----BEGIN OPENSSH PRIVATE KEY-----\ndummy',
    'sk-' + 'Q7'.repeat(22),
    'token=' + other,
  ]) {
    const prompt = 'Review\n' + JSON.stringify({ selectedFiles: [{ path: 'src/main.ts', content }] })
    await assert.rejects(
      budget.invoke({ ...step, prompt }),
      (error) =>
        error.code === 'sensitive' && /credential/i.test(error.message) && !error.message.includes('4321'),
    )
  }
  assert.equal(sent.length, 0)
  assert.deepEqual(reserved, [])
  const safe =
    'const password = process.env.DB_PASSWORD\nAPI_KEY=\u0024{API_KEY}\n# Authorization: Bearer <token>\napi_key: [redacted]\nReview 127.0.0.1\nconst token = response.data.token\nconst password = read_password()'
  assert.equal(await budget.invoke({ ...step, prompt: safe }), 'ok')
  assert.deepEqual(reserved, [1])
  assert.equal(JSON.parse(sent[0].init.body).messages[0].content, safe)
})

test('source references and documentation placeholders are not mistaken for credentials', async () => {
  const { clients, sent } = harness()
  await clients.connect({ provider: step.provider, apiKey: own })
  const examples = [
    'const token = response?.data?.token',
    'const token = ++sequence.current',
    'const token = result?.token',
    'const password = form?.password',
    'return { token: access_token }',
    'api_key = $OPENAI_API_KEY',
    'Authorization: Bearer YOUR_API_KEY',
    'Authorization: Basic <base64 credentials>',
  ]
  examples.push(JSON.stringify({ selectedFiles: [{ content: examples.join('\n') }] }))
  for (const prompt of examples) assert.equal(await clients.invoke({ ...step, prompt }), 'ok')
  assert.deepEqual(
    sent.map(({ init }) => JSON.parse(init.body).messages[0].content),
    examples,
  )
  for (const prompt of [
    'token = "access_token_123"',
    'API_KEY = \x60synthetic-test-only-4321\x60',
    'Authorization: Bearer YOUR_API_KEY\nAuthorization: Bearer synthetic-test-4321',
    'Authorization: Bearer YOUR_API_KEY0123456',
    'api_key = "$OPENAI_API_KEY_123"',
    'const password = "form.password123"',
  ])
    await assert.rejects(clients.invoke({ ...step, prompt }), { code: 'sensitive' })
  assert.equal(sent.length, examples.length)
})

test('sensitive project memory, selected file text and board messages stop at the last outbound boundary', async () => {
  const { clients, configure, sent } = harness()
  const member = { provider: step.provider, model: step.model }
  await clients.connect({ provider: step.provider, apiKey: own })
  await configure(step.provider)
  await clients.invoke(step)
  assert.equal(sent.length, 1)
  const signal = new AbortController().signal
  for (const memory of [undefined, { notes: 'Project note: ' + proxy.password }]) {
    const files = [
      { path: 'src/main.ts', content: memory ? 'const a=1' : 'const db_password = "synthetic-test-3210"' },
    ]
    const body = {
      mode: 'read',
      prompt: 'Review code',
      steps: [member],
      paths: files.map((f) => f.path),
      language: 'en',
      memory,
    }
    await assert.rejects(
      runModels(clients, body, files, signal),
      (error) => /credential/i.test(error.message) && !error.message.includes(proxy.password),
    )
  }
  const board = createBoardInvoker({ clients, members: [member], language: 'en', calls: 1 })
  await assert.rejects(
    board.invoke({
      member,
      messages: [{ id: 1, from: 'user', to: '*', text: 'Leaked ' + own }],
      signal,
      read: 0,
      onCharge() {},
      onStart() {},
      onSent() {
        assert.fail('unexpected API send')
      },
    }),
    { code: 'sensitive' },
  )
  assert.equal(board.receipts().unknown, 0)
  assert.equal(sent.length, 1)
})
