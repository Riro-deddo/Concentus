import assert from 'node:assert/strict'
import test from 'node:test'
import catalog from '../shared/cloud.json' with { type: 'json' }
import { createConnections } from '../server/connections.mjs'
import { execute, validate } from '../server/engine.mjs'

// Pin destinations independently of the catalog, which the client can also read.
const endpoints = {
  deepseek: 'https://api.deepseek.com/chat/completions',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  moonshot: 'https://api.moonshot.cn/v1/chat/completions',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
  siliconflow: 'https://api.siliconflow.cn/v1/chat/completions',
  hunyuan: 'https://tokenhub.tencentmaas.com/v1/chat/completions',
  qianfan: 'https://qianfan.baidubce.com/v2/chat/completions',
  minimax: 'https://api.minimax.cn/v1/chat/completions',
  stepfun: 'https://api.stepfun.com/v1/chat/completions',
  ling: 'https://api.ant-ling.com/v1/chat/completions',
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  meta: 'https://api.meta.ai/v1/chat/completions',
  subq: 'https://api.subq.ai/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  bedrock: 'https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1/chat/completions',
  xai: 'https://api.grok.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
}
const credentials = (provider) => ({ provider, apiKey: 'test-secret-' + provider })
const step = (provider) => ({ provider, model: catalog[provider].models[0] })
const prompt = '列出两种方案'
const task = { ...step('qwen'), prompt }
const reply = (content, finish_reason = 'stop') =>
  Response.json({ choices: [{ message: { content }, finish_reason }] })

function success({ url }) {
  const text = ' 完成 '
  if (url === endpoints.openai)
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  if (url === endpoints.anthropic)
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text }] })
  if (url === endpoints.bedrock) return reply([{ type: 'text', text }])
  return reply(text)
}

function mock(respond = success, overrides = {}) {
  const calls = []
  const service = createConnections({
    native: { discover: async () => [] },
    webui: { info: () => ({ id: 'openwebui' }) },
    pangu: { info: () => ({ id: 'pangu' }) },
    async fetchImpl(url, options) {
      const call = { url, ...options }
      calls.push(call)
      return respond(call)
    },
    ...overrides,
  })
  const info = async (id) => (await service.discover()).find((item) => item.id === id)
  return { ...service, calls, info }
}

test('cloud keys are checked only on use, sent to fixed origins and removed on disconnect', async () => {
  const service = mock()
  const signal = new AbortController().signal
  assert.deepEqual(Object.keys(catalog).sort(), Object.keys(endpoints).sort())
  for (const [provider, url] of Object.entries(endpoints)) {
    const key = credentials(provider)
    const before = await service.info(provider)
    assert.equal(before.status, 'missing')
    const connected = await service.connect({ ...key, apiKey: ' ' + key.apiKey + ' ' })
    assert.equal(connected.status, 'configured')
    assert.deepEqual(connected.models, before.models)
    assert.doesNotMatch(JSON.stringify(connected), /test-secret/)
    assert.equal(service.calls.length, 0)

    const { model } = step(provider)
    for (const id of connected.models) validate({ mode: 'single', steps: [{ provider, model: id }], prompt })
    assert.equal(await service.invoke({ provider, model, prompt, signal }), '完成')
    assert.equal(service.calls.length, 1)
    const call = service.calls.pop()
    assert.equal(call.url, url)
    assert.equal(call.method, 'POST')
    assert.equal(call.redirect, 'error')
    assert.ok(call.signal instanceof AbortSignal)
    assert.equal(call.signal.aborted, false)
    const auth =
      provider === 'anthropic'
        ? { 'x-api-key': key.apiKey, 'anthropic-version': '2026-10-21' }
        : { Authorization: 'Bearer ' + key.apiKey }
    assert.deepEqual(call.headers, { ...auth, 'Content-Type': 'application/json' })
    const input =
      provider === 'openai'
        ? { input: prompt, store: false }
        : { messages: [{ role: 'user', content: prompt }] }
    if (provider === 'anthropic') input.max_tokens = 8192
    if (provider === 'bedrock') input.max_completion_tokens = 8192
    assert.deepEqual(JSON.parse(call.body), { model, ...input, stream: false })
    assert.equal((await service.info(provider)).status, 'ready')
    assert.doesNotMatch(JSON.stringify(await service.discover()), /test-secret/)
    const disconnected = await service.disconnect(provider)
    assert.equal(call.signal.aborted, true)
    assert.notEqual(disconnected.apiStatus.revision, before.apiStatus.revision)
    assert.deepEqual(disconnected, {
      ...before,
      apiStatus: { ...before.apiStatus, revision: disconnected.apiStatus.revision },
    })
    await assert.rejects(service.invoke({ provider, model, prompt }), /API Key/)
    assert.equal(service.calls.length, 0)
  }
})

test('stopping a service forgets all keys and releases both account sessions', async () => {
  const disconnected = []
  const account = (id) => ({
    info: () => ({ id }),
    async disconnect() {
      disconnected.push(id)
    },
  })
  const service = mock(undefined, { webui: account('openwebui'), pangu: account('pangu') })
  for (const id of Object.keys(catalog)) {
    assert.throws(() => validate({ mode: 'single', prompt, steps: [{ provider: id }] }), /模型 ID/)
    await service.connect(credentials(id))
  }
  await service.clear()
  assert.deepEqual(disconnected.sort(), ['openwebui', 'pangu'])
  for (const id of Object.keys(catalog)) assert.equal((await service.info(id)).status, 'missing')
  assert.equal(service.calls.length, 0)
})

test('custom model IDs stay local to one service and discovery returns independent snapshots', async () => {
  const a = mock()
  const b = mock()
  const model = 'ep-example-1234'
  const input = { ...credentials('doubao'), model }
  const state = await a.connect(input)
  assert.equal(state.models[0], model)
  state.models.push('forged')
  assert.ok(!(await a.info('doubao')).models.includes('forged'))
  assert.ok(!(await b.info('doubao')).models.includes(model))
  await assert.rejects(b.invoke({ provider: 'doubao', model, prompt }), /API Key/)
  await a.invoke({ provider: 'doubao', model, prompt })
  assert.equal(JSON.parse(a.calls[0].body).model, model)
  assert.ok(!(await a.disconnect('doubao')).models.includes(model))
})

test('passwords go only to the chosen account adapter and never enter task input or cloud requests', async () => {
  const logins = []
  const tasks = []
  function account(id) {
    let status = 'login'
    return {
      info: () => ({ id, status }),
      connect(input) {
        logins.push({ id, input })
        status = 'ready'
      },
      invoke(input) {
        tasks.push({ id, input })
        return 'ok'
      },
      disconnect() {
        status = 'login'
      },
    }
  }
  const service = mock(undefined, { webui: account('openwebui'), pangu: account('pangu') })
  const signal = new AbortController().signal
  for (const [provider, details] of [
    ['openwebui', { email: 'test@example.invalid', password: 'test-secret-webui' }],
    ['pangu', { domain: 'team', username: 'user', password: 'test-secret-pangu', model: 'test-id' }],
  ]) {
    const login = { provider, ...details }
    assert.equal((await service.connect(login)).status, 'ready')
    assert.deepEqual(logins.pop(), { id: provider, input: details })
    assert.doesNotMatch(JSON.stringify(await service.discover()), /test-secret/)
    const input = { model: 'test-id', prompt, signal }
    assert.equal(await service.invoke({ ...login, ...input }), 'ok')
    assert.deepEqual(tasks.pop(), { id: provider, input })
    assert.equal((await service.disconnect(provider)).status, 'login')
  }
  assert.equal(service.calls.length, 0)
})

test('rejects foreign fields, unknown providers, malformed keys and model IDs without sending data', async () => {
  const service = mock()
  const key = credentials('qwen')
  for (const provider of ['constructor', '__proto__', 'codex', null]) {
    await assert.rejects(service.connect({ ...key, provider }))
    await assert.rejects(service.disconnect(provider))
  }
  for (const extra of [
    { endpoint: 'https://example.invalid' },
    { url: 'https://example.invalid' },
    { password: 'dummy-password' },
    { provider: 'openwebui' },
    { provider: 'pangu' },
  ])
    await assert.rejects(service.connect({ ...key, ...extra }), /连接参数/)
  for (const apiKey of [null, 123, 'short', 'key with spaces', 'key\r\nInjected: header', 'x'.repeat(4097)])
    await assert.rejects(service.connect({ ...key, apiKey }), /API Key/)
  for (const model of ['bad model', 'bad\nid', 'x'.repeat(129), 'ep-' + key.apiKey])
    await assert.rejects(service.connect({ ...key, model }), /模型 ID/)
  assert.equal((await service.info('qwen')).status, 'missing')
  assert.equal(service.calls.length, 0)
})

test('maps upstream errors without exposing responses, partial text or credentials', async () => {
  const key = credentials('qwen')
  const leak = 'private-content ' + key.apiKey
  for (const [value, expected] of [
    [400, /模型 ID/],
    [401, /API Key/],
    [402, /额度/],
    [403, /权限/],
    [404, /模型/],
    [429, /频繁|额度/],
    [503, /503/],
    [new Error(leak), /无法连接/],
    [new Response(leak), /无效/],
    [new Response('x'.repeat(1024 * 1024 + 1)), /1 MiB/],
    [Response.json({ error: { message: leak } }), /拒绝/],
    [Response.json({ base_resp: { status_code: 1001, status_msg: leak } }), /拒绝/],
    [reply(leak, 'content_filter'), /拒绝/],
    [reply(leak, 'length'), /截断/],
    [reply(leak), /可用的文本/],
    [reply('  '), /可用的文本/],
  ]) {
    const service = mock(() => {
      if (value instanceof Error) throw value
      return typeof value === 'number' ? new Response(leak, { status: value }) : value
    })
    await service.connect(key)
    await assert.rejects(service.invoke(task), (error) => {
      assert.match(error.message, expected)
      if (typeof value === 'number') assert.equal(error.status, value)
      assert.doesNotMatch(error.message, /test-secret|private-content/)
      return true
    })
    assert.equal((await service.info('qwen')).status, value === 401 ? 'missing' : 'configured')
  }
})

test('relay carries the visible fragment through an empty context failure and stops on completion', async () => {
  const responses = [
    Response.json({
      choices: [{ finish_reason: 'length', message: { content: 'Hello ', reasoning_content: 'private' } }],
      usage: { completion_tokens: 512 },
    }),
    Response.json({ error: { code: 'context_length_exceeded', message: 'private' } }, { status: 400 }),
    Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'world!' }],
      usage: { output_tokens: 2 },
    }),
  ]
  const service = mock(() => responses.shift())
  const providers = ['qwen', 'openai', 'anthropic', 'deepseek']
  for (const id of providers) await service.connect(credentials(id))
  const events = []
  await execute(validate({ mode: 'relay', prompt, steps: providers.map(step), tokenLimit: 512 }), {
    invoke: service.invoke,
    emit: (event) => events.push(event),
    signal: new AbortController().signal,
  })
  assert.equal(service.calls.length, 3)
  assert.deepEqual(
    service.calls.map((call) => call.url),
    providers.slice(0, 3).map((id) => endpoints[id]),
  )
  const bodies = service.calls.map((call) => JSON.parse(call.body))
  assert.equal(bodies[0].max_tokens, 512)
  assert.equal(bodies[1].max_output_tokens, 512)
  assert.equal(bodies[2].max_tokens, 512)
  assert.match(bodies[2].messages[0].content, /Hello /)
  assert.doesNotMatch(JSON.stringify({ bodies, events }), /private|test-secret/)
  assert.deepEqual((await service.info('openai')).verifiedModels, [])
  assert.equal(events.find((e) => e.index === 0 && e.status === 'done').outputTokens, 512)
  const final = events.find((e) => e.final)
  assert.equal(final.output, 'Hello world!')
  assert.equal(final.outputTokens, 2)
  assert.equal(events.at(-1).status, 'skipped')
})

test('a delayed 401 from a replaced key does not revoke its replacement', async () => {
  const pending = Promise.withResolvers()
  const service = mock(({ headers }) =>
    headers.Authorization.endsWith('old-key') ? pending.promise : reply('ok'),
  )
  await service.connect({ provider: 'qwen', apiKey: 'test-old-key' })
  const first = service.invoke(task)
  await service.connect(credentials('qwen'))
  pending.resolve(new Response(null, { status: 401 }))
  await assert.rejects(first, /连接已变化/)
  assert.equal((await service.info('qwen')).status, 'configured')
  assert.equal(await service.invoke(task), 'ok')
  assert.equal(service.calls[1].headers.Authorization, 'Bearer test-secret-qwen')
})

test('a relay caps each API request and hands off only explicitly length-limited visible text', async () => {
  const tokenLimit = 512
  const text = '已写到此 '
  for (const provider of Object.keys(endpoints)) {
    const field =
      provider === 'openai'
        ? 'max_output_tokens'
        : provider === 'bedrock'
          ? 'max_completion_tokens'
          : 'max_tokens'
    let payload = {
      choices: [{ finish_reason: 'length', message: { content: text, reasoning_content: 'private' } }],
      usage: { completion_tokens: 501 },
    }
    if (provider === 'openai')
      payload = {
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [
          {
            type: 'message',
            role: 'assistant',
            phase: 'commentary',
            content: [{ type: 'output_text', text: 'private' }],
          },
          {
            type: 'message',
            role: 'assistant',
            status: 'incomplete',
            content: [{ type: 'output_text', text }],
          },
        ],
        usage: { output_tokens: 501 },
      }
    if (provider === 'anthropic')
      payload = {
        stop_reason: 'max_tokens',
        content: [
          { type: 'thinking', thinking: 'private' },
          { type: 'text', text },
        ],
        usage: { output_tokens: 501 },
      }
    const service = mock(() => Response.json(payload))
    await service.connect(credentials(provider))
    const ask = { ...step(provider), prompt }
    assert.deepEqual(await service.invoke({ ...ask, tokenLimit }), {
      text,
      limited: true,
      limitApplied: true,
      outputTokens: 501,
    })
    assert.equal(JSON.parse(service.calls[0].body)[field], tokenLimit)
    await assert.rejects(service.invoke(ask), /截断/)
    assert.equal(service.calls.length, 2)
  }
})

test('relay distinguishes token exhaustion from errors, filtering, secrets and a completed turn', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  const ask = { ...task, tokenLimit: 512 }
  const key = credentials(ask.provider)
  const responses = [
    Response.json({
      choices: [{ message: { content: '完成' }, finish_reason: 'stop' }],
      usage: { completion_tokens: 512 },
    }),
    Response.json({
      choices: [{ message: { content: null, reasoning_content: key.apiKey }, finish_reason: 'length' }],
      usage: { completion_tokens: key.apiKey },
    }),
    Response.json({ error: { code: 'context_length_exceeded', message: key.apiKey } }, { status: 400 }),
    reply(key.apiKey, 'length'),
    reply('blocked', 'content_filter'),
    Response.json({
      choices: [{ message: { content: 'restricted', refusal: true }, finish_reason: 'length' }],
    }),
    reply('blocked', 'error'),
    reply('blocked', 'tool_calls'),
    Response.json({ error: { code: 'context_length_exceeded' } }, { status: 429 }),
    Response.json({ error: { message: 'context_length_exceeded' } }, { status: 400 }),
  ]
  const service = mock(() => responses.shift())
  await service.connect(key)
  assert.deepEqual(await service.invoke(ask), {
    text: '完成',
    limited: false,
    limitApplied: true,
    outputTokens: 512,
  })
  assert.deepEqual(await service.invoke(ask), { text: '', limited: true, limitApplied: true })
  assert.deepEqual(await service.invoke(ask), { text: '', limited: true, limitApplied: false })
  for (const reason of [/文本/, /拒绝/, /拒绝/, /未完成/, /未完成/, /频繁/, /模型 ID/]) {
    t.mock.timers.tick(61000)
    await assert.rejects(service.invoke(ask), (error) => {
      assert.match(error.message, reason)
      assert.doesNotMatch(error.message, /test-secret|restricted|blocked/)
      return true
    })
  }
})

test('parallel and relay execution keep keys separate and pass only the intended text', async () => {
  for (const mode of ['parallel', 'relay']) {
    const events = []
    const first = Promise.withResolvers()
    const service = mock(({ url }) => (url === endpoints.qwen ? first.promise : reply('定稿')))
    await service.connect(credentials('qwen'))
    await service.connect(credentials('deepseek'))
    const spec = validate({ mode, prompt, steps: [step('qwen'), step('deepseek')] })
    const running = execute(spec, {
      invoke: service.invoke,
      signal: new AbortController().signal,
      resources: () => ({ cores: 2 }),
      emit: (event) => events.push(event),
    })
    assert.equal(service.calls.length, mode === 'parallel' ? 2 : 1)
    first.resolve(reply('初稿内容'))
    await running
    assert.equal(service.calls.length, 2)
    for (const [i, call] of service.calls.entries()) {
      const { provider } = spec.steps[i]
      assert.equal(call.url, endpoints[provider])
      assert.equal(call.headers.Authorization, 'Bearer ' + credentials(provider).apiKey)
      assert.doesNotMatch(call.body, /test-secret/)
      const content = JSON.parse(call.body).messages[0].content
      assert.ok(content.includes(prompt))
      assert.equal(content.includes('初稿内容'), mode === 'relay' && i === 1)
    }
    assert.doesNotMatch(JSON.stringify(events), /test-secret/)
    assert.equal(events.find((event) => event.index === 1 && event.status === 'done').output, '定稿')
  }
})
