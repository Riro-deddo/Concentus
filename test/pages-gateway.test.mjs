import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../gateway/worker.mjs'
import { createConnection } from '../pages/api.mjs'

const root = 'https://gateway.invalid/v1'
const env = {
  ALLOWED_ORIGIN: 'https://web.invalid',
  UPSTREAM_BASE_URL: 'https://provider.invalid/openai/v1',
  GATEWAY_TOKEN: 'independent-fake-browser-token-123456789',
  UPSTREAM_API_KEY: 'non-working-provider-secret',
  MODELS: 'demo/model, another',
}
const prompt = 'Explain the example'
const chat = { model: 'demo/model', prompt, maxTokens: 512 }
const body = {
  model: chat.model,
  messages: [{ role: 'user', content: prompt }],
  max_tokens: 512,
  stream: true,
  stream_options: { include_usage: true },
}
function send({
  path = '/chat/completions',
  json = body,
  raw,
  config = {},
  method = 'POST',
  headers = {},
} = {}) {
  return worker.fetch(
    new Request(root + path, {
      method,
      headers: {
        Origin: env.ALLOWED_ORIGIN,
        Authorization: 'Bearer ' + env.GATEWAY_TOKEN,
        'Content-Type': 'application/json',
        ...headers,
      },
      ...(method === 'POST' && { body: raw ?? JSON.stringify(json) }),
    }),
    { ...env, ...config },
  )
}
function stream(data) {
  return new Response(data, {
    headers: { 'Content-Type': 'text/event-stream', 'X-Private': 'never expose me' },
  })
}
const event = (content, reason = null) =>
  'data: ' +
  JSON.stringify({
    choices: [{ index: 0, delta: { content, reasoning: 'private' }, finish_reason: reason }],
  }) +
  '\r\n\r\n'
const done = 'data: [DONE]\n\n'
const multi = {
  ALLOWED_ORIGIN: env.ALLOWED_ORIGIN,
  GATEWAY_TOKEN: env.GATEWAY_TOKEN,
  DEEPSEEK_API_KEY: 'fixture-server-key-ds',
  DEEPSEEK_MODELS: 'deepseek-flash, shared',
  DOUBAO_API_KEY: 'fixture-server-key-ark',
  DOUBAO_MODELS: 'ep-123456, shared',
  KIMI_API_KEY: 'fixture-server-key-kimi',
  KIMI_MODELS: 'kimi-k3.1-pro, shared',
}
const catalog = [
  'deepseek/deepseek-flash',
  'deepseek/shared',
  'doubao/ep-123456',
  'doubao/shared',
  'kimi/kimi-k3.1-pro',
  'kimi/shared',
]

test('one Pages connection routes concurrent requests to three providers and normalizes both usage formats', async (t) => {
  const targets = [
    ['https://api.deepseek.com/chat/completions', multi.DEEPSEEK_API_KEY, 'max_tokens'],
    [
      'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      multi.DOUBAO_API_KEY,
      'max_completion_tokens',
    ],
    ['https://api.moonshot.cn/v1/chat/completions', multi.KIMI_API_KEY, 'max_completion_tokens'],
  ]
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith(root + '/')) {
      const request = new Request(url, init)
      request.headers.set('Origin', multi.ALLOWED_ORIGIN)
      return worker.fetch(request, multi)
    }
    requests.push({ url, init })
    const i = targets.findIndex(([endpoint]) => endpoint === url)
    const usage = { prompt_tokens: 20 + i, completion_tokens: 5 + i, total_tokens: 25 + 2 * i }
    const data = (row) => 'data: ' + JSON.stringify(row) + '\n\n'
    return stream(
      ': keep-alive\n\n' +
        data({ choices: [{ delta: { role: 'assistant', content: '' } }] }) +
        data({ choices: [{ delta: { reasoning_content: 'private' } }] }) +
        event('answer ' + i) +
        data({ choices: [{ delta: {}, finish_reason: 'stop' }], ...(i === 0 && { usage }) }) +
        (i === 0 ? '' : data({ choices: [], usage })) +
        done,
    )
  })
  const client = createConnection({ kind: 'gateway', baseURL: root, key: multi.GATEWAY_TOKEN, lang: 'en' })
  t.after(() => client.dispose())
  assert.deepEqual(
    (await client.refresh()).map((m) => m.id),
    catalog,
  )
  assert.equal(requests.length, 0)
  const jobs = ['deepseek/shared', 'doubao/shared', 'kimi/shared']
  const answers = await Promise.all(
    jobs.map((model, i) => client.chat({ ...chat, model, prompt: prompt + i })),
  )
  assert.equal(requests.length, targets.length)
  for (const [i, [url, key, budget]] of targets.entries()) {
    assert.equal(answers[i].text, 'answer ' + i)
    assert.equal(answers[i].inputTokens, 20 + i)
    assert.equal(answers[i].outputTokens, 5 + i)
    const { init } = requests.find((r) => r.url === url)
    assert.equal(init.redirect, 'error')
    assert.deepEqual(init.headers, {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    })
    assert.deepEqual(JSON.parse(init.body), {
      model: 'shared',
      messages: [{ role: 'user', content: prompt + i }],
      [budget]: 512,
      stream: true,
      stream_options: { include_usage: true },
    })
  }
})

test('legacy names and optional provider groups can coexist without guessing where to send a task', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([url, init.headers.Authorization, JSON.parse(init.body).model])
    return stream(event('ok', 'stop') + done)
  })
  const config = { DOUBAO_API_KEY: multi.DOUBAO_API_KEY, DOUBAO_MODELS: 'ep-123456' }
  const list = await send({ path: '/models', method: 'GET', config })
  assert.deepEqual(await list.json(), {
    data: ['doubao/ep-123456', 'demo/model', 'another'].map((id) => ({ id })),
  })
  for (const model of ['demo/model', 'doubao/ep-123456']) {
    const result = await send({ config, json: { ...body, model } })
    assert.match(await result.text(), /\[DONE\]/)
  }
  assert.deepEqual(requests, [
    [env.UPSTREAM_BASE_URL + '/chat/completions', 'Bearer ' + env.UPSTREAM_API_KEY, 'demo/model'],
    [
      'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      'Bearer ' + multi.DOUBAO_API_KEY,
      'ep-123456',
    ],
  ])
})

test('partial groups, ambiguous IDs, shared secrets and invalid model names fail before listing or forwarding', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected')
  })
  for (const config of [
    { UPSTREAM_BASE_URL: undefined, UPSTREAM_API_KEY: undefined, MODELS: undefined },
    { ...multi, UPSTREAM_BASE_URL: undefined },
    { ...multi, KIMI_MODELS: undefined },
    { ...multi, DOUBAO_API_KEY: undefined },
    { ...multi, DEEPSEEK_API_KEY: '' },
    { ...multi, KIMI_MODELS: 'bad,' },
    { ...multi, DOUBAO_MODELS: 'ep-1, ep-1' },
    { ...multi, DEEPSEEK_MODELS: 'deepseek/model' },
    { ...multi, KIMI_MODELS: 'a'.repeat(252) },
    { ...multi, DOUBAO_MODELS: Array.from({ length: 33 }, (_, i) => 'ep-' + i).join(',') },
    { ...multi, MODELS: 'kimi/shared' },
    { ...multi, MODELS: 'DeepSeek/other' },
    { ...multi, KIMI_API_KEY: multi.DOUBAO_API_KEY },
    { ...multi, KIMI_API_KEY: env.GATEWAY_TOKEN },
    { ...multi, DEEPSEEK_MODELS: multi.KIMI_API_KEY },
    { ...multi, UPSTREAM_BASE_URL: 'https://other.invalid/' + multi.DOUBAO_API_KEY },
  ]) {
    const list = await send({ config, path: '/models', method: 'GET' })
    assert.equal(list.status, 503)
    assert.deepEqual(await list.json(), { error: { message: 'Gateway request rejected' } })
    assert.equal((await send({ config })).status, 503)
  }
  for (const model of [
    'shared',
    'deepseek/ep-123456',
    'Doubao/shared',
    'kimi/missing',
    'kimi/shared/extra',
  ]) {
    assert.equal((await send({ config: multi, json: { ...body, model } })).status, 400)
  }
  for (const content of [multi.DEEPSEEK_API_KEY, multi.DOUBAO_API_KEY, multi.KIMI_API_KEY]) {
    const json = { ...body, model: 'kimi/shared', messages: [{ role: 'user', content }] }
    assert.equal((await send({ config: multi, json })).status, 400)
  }
  assert.equal(mock.mock.callCount(), 0)
})

test('provider failures never switch destinations or relay credentials from another configured group', async (t) => {
  const key = multi.KIMI_API_KEY
  const calls = []
  const replies = [
    new Response(key, { status: 429 }),
    new Response(key, { status: 401 }),
    new Response(key, { status: 302, headers: { Location: env.UPSTREAM_BASE_URL } }),
    null,
    stream(event(key.slice(0, 7)) + event(key.slice(7), 'stop') + done),
  ]
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, init.headers.Authorization])
    const reply = replies.shift()
    if (!reply) throw Error(key)
    return reply
  })
  for (const status of [429, 502, 502, 502, 200]) {
    const result = await send({ config: multi, json: { ...body, model: 'deepseek/shared' } })
    assert.equal(result.status, status)
    const text = await result.text()
    assert.match(text, /"error"/)
    assert.doesNotMatch(text, /fixture|\[DONE\]/)
    assert.equal(result.headers.get('Location'), null)
  }
  assert.deepEqual(
    calls,
    Array(5).fill(['https://api.deepseek.com/chat/completions', 'Bearer ' + multi.DEEPSEEK_API_KEY]),
  )
})

test('Pages refresh and streaming chat use only the approved upstream and a separate server credential', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith(root + '/')) {
      const request = new Request(url, init)
      request.headers.set('Origin', env.ALLOWED_ORIGIN)
      request.headers.set('X-Local', 'do-not-forward')
      return worker.fetch(request, env)
    }
    requests.push({ url, init })
    const data =
      event('你') +
      event('好', 'length') +
      'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2,"cost":0.1}}\n\n' +
      done
    const bytes = new TextEncoder().encode(data)
    return stream(
      new ReadableStream({
        start(output) {
          for (const byte of bytes) output.enqueue(new Uint8Array([byte]))
          output.close()
        },
      }),
    )
  })
  const client = createConnection({ kind: 'gateway', baseURL: root, key: env.GATEWAY_TOKEN, lang: 'en' })
  t.after(() => client.dispose())
  assert.deepEqual(
    (await client.refresh()).map((m) => m.id),
    ['demo/model', 'another'],
  )
  assert.equal(requests.length, 0)
  const deltas = []
  const result = await client.chat({ ...chat, onDelta: (chunk) => deltas.push(chunk) })
  assert.deepEqual(result, { text: '你好', inputTokens: 8, outputTokens: 2, cost: 0.1, limited: true })
  assert.deepEqual(deltas, ['你', '好'])
  assert.equal(requests.length, 1)
  const { url, init } = requests[0]
  assert.equal(url, env.UPSTREAM_BASE_URL + '/chat/completions')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.deepEqual(init.headers, {
    Authorization: 'Bearer ' + env.UPSTREAM_API_KEY,
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  })
  assert.deepEqual(JSON.parse(init.body), body)
})

test('preflight is origin- and route-specific, both data routes require authorization', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected')
  })
  const headers = {
    'Access-Control-Request-Headers': 'authorization, content-type',
    'Access-Control-Request-Method': 'POST',
    Authorization: '',
  }
  const result = await send({ method: 'OPTIONS', headers })
  assert.equal(result.status, 204)
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), env.ALLOWED_ORIGIN)
  assert.equal(result.headers.get('Access-Control-Allow-Methods'), 'POST')
  assert.equal(result.headers.get('Access-Control-Allow-Credentials'), null)
  for (const origin of ['https://web.invalid.example', 'null', '']) {
    const denied = await send({ method: 'OPTIONS', headers: { ...headers, Origin: origin } })
    assert.equal(denied.status, 403)
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal((await send({ headers: { Origin: origin } })).status, 403)
  }
  assert.equal(
    (
      await send({
        method: 'OPTIONS',
        headers: { ...headers, 'Access-Control-Request-Headers': 'x-forwarded-for' },
      })
    ).status,
    403,
  )
  assert.equal((await send({ method: 'OPTIONS', path: '/models', headers })).status, 403)
  for (const Authorization of ['', 'Bearer ' + env.UPSTREAM_API_KEY]) {
    assert.equal((await send({ headers: { Authorization } })).status, 401)
    assert.equal((await send({ path: '/models', method: 'GET', headers: { Authorization } })).status, 401)
  }
  assert.equal(mock.mock.callCount(), 0)
})

test('fail closed on invalid deployments, arbitrary forwarding, extra roles or excess budgets', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected')
  })
  for (const config of [
    { ALLOWED_ORIGIN: '*' },
    { ALLOWED_ORIGIN: 'https://web.invalid/x' },
    { UPSTREAM_BASE_URL: 'http://localhost/v1' },
    { UPSTREAM_BASE_URL: 'https://provider.invalid/?query' },
    { UPSTREAM_API_KEY: env.GATEWAY_TOKEN },
    { GATEWAY_TOKEN: 'short' },
    { MODELS: env.UPSTREAM_API_KEY },
    { MODELS: '' },
    { MAX_OUTPUT_TOKENS: '0' },
  ])
    assert.equal((await send({ config })).status, 503)
  for (const json of [
    { ...body, baseURL: 'https://other.invalid/' },
    { ...body, model: 'unlisted' },
    { ...body, tools: [] },
    { ...body, stream: false },
    { ...body, stream_options: { include_usage: true, extra: true } },
    { ...body, max_tokens: 0 },
    { ...body, max_tokens: 4097 },
    { ...body, max_tokens: 2.2 },
    { ...body, messages: [...body.messages, ...body.messages] },
    { ...body, messages: [{ role: 'system', content: prompt }] },
    { ...body, messages: [{ role: 'user', content: env.GATEWAY_TOKEN }] },
    { ...body, messages: [{ role: 'user', content: env.UPSTREAM_API_KEY }] },
  ])
    assert.equal((await send({ json })).status, 400)
  assert.equal((await send({ config: { MAX_INPUT_BYTES: '100' } })).status, 413)
  assert.equal((await send({ config: { MAX_OUTPUT_TOKENS: '128' } })).status, 400)
  assert.equal((await send({ headers: { 'Content-Type': 'text/plain' } })).status, 415)
  assert.equal((await send({ raw: '{' })).status, 400)
  assert.equal((await send({ path: '/models', method: 'POST' })).status, 405)
  assert.equal((await send({ path: '/chat/completions?target=https://other.invalid' })).status, 404)
  assert.equal((await send({ path: '/images' })).status, 404)
  assert.equal(mock.mock.callCount(), 0)
})

test('forward only assistant text, supported stop reasons and numeric usage fields', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    stream(
      event('public answer', 'stop') +
        'data: {"choices":[],"usage":{"cost":1,"provider":"private"}}\n\n' +
        done,
    ),
  )
  const response = await send()
  assert.equal(response.headers.get('X-Private'), null)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const text = await response.text()
  assert.match(text, /public answer/)
  assert.match(text, /"cost":1/)
  assert.match(text, /\[DONE\]/)
  assert.doesNotMatch(text, /private|reasoning|provider/)
})

test('upstream errors, partial streams and split credentials are never relayed as successful answers', async (t) => {
  const failure = 'private provider details'
  const replies = [
    new Response(failure, { status: 403 }),
    Response.json({ error: failure }),
    stream('data: {"error":"' + failure + '"}\n\n' + done),
    stream(event('unfinished')),
    stream(event(env.UPSTREAM_API_KEY.slice(0, 8)) + event(env.UPSTREAM_API_KEY.slice(8), 'stop') + done),
    stream(event(env.GATEWAY_TOKEN, 'stop') + done),
    stream('data: {bad}\n\n' + done),
  ]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  while (replies.length) {
    const response = await send()
    const text = await response.text()
    assert.ok(!text.includes(failure))
    assert.ok(!text.includes(env.GATEWAY_TOKEN))
    assert.ok(!text.includes(env.UPSTREAM_API_KEY.slice(0, 8)))
    assert.doesNotMatch(text, /\[DONE\]/)
    assert.match(text, /"error"/)
  }
})

test('cancelling a streamed answer aborts the provider request', async (t) => {
  let signal
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    signal = init.signal
    return stream(
      new ReadableStream({
        start(out) {
          out.enqueue(new TextEncoder().encode(event('partial')))
        },
      }),
    )
  })
  const reader = (await send()).body.getReader()
  const part = await reader.read()
  assert.match(new TextDecoder().decode(part.value), /partial/)
  await reader.cancel()
  assert.equal(signal.aborted, true)
})
