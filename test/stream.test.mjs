import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { invoke } from '../server/providers.mjs'

const secret = 'fixture-private-key'
const options = { model: 'public-model', prompt: '请提出方案。' }
const wire = (data) => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
const chunk = (delta, finish_reason = null) => wire({ choices: [{ index: 0, delta, finish_reason }] })
const stop = chunk({}, 'stop') + 'data: [DONE]\n\n'

function source(type = 'text/event-stream; charset=utf-8') {
  const { readable, writable } = new TransformStream()
  const writer = writable.getWriter()
  const response = new Response(readable, { headers: { 'Content-Type': type } })
  return {
    response,
    send: (s) => writer.write(typeof s === 'string' ? Buffer.from(s) : s),
  }
}

async function cloud(response, provider = 'deepseek', signal) {
  const calls = []
  const clients = createConnections({
    fetchImpl: async (_, options) => {
      calls.push(JSON.parse(options.body))
      return response
    },
  })
  await clients.connect({ provider, apiKey: secret })
  const seen = []
  const first = Promise.withResolvers()
  const result = clients.invoke({
    ...options,
    provider,
    signal,
    onDelta(value) {
      seen.push(value)
      first.resolve(value)
    },
  })
  return { calls, seen, first: first.promise, result }
}

test(
  'compatible APIs deliver public text before completion across split UTF-8, lines and SSE frames',
  { timeout: 3000 },
  async () => {
    const feed = source()
    const { first, result, seen, calls } = await cloud(feed.response)
    assert.equal(calls[0].stream, true)
    await feed.send(': ping\n\nevent: message\r\n' + chunk({ role: 'assistant', reasoning_content: secret }))
    const message = Buffer.from(chunk({ content: '建议🌱' }))
    for (const byte of message) await feed.send(Uint8Array.of(byte))
    assert.equal(await first, '建议🌱')
    await feed.send(wire({ choices: [{ index: 1, delta: { content: secret } }] }))
    await feed.send(
      chunk({
        content: [
          { type: 'thinking', text: secret },
          { type: 'text', text: '先阅读' },
        ],
      }),
    )
    await feed.send(chunk({ tool_calls: [{ arguments: secret }] }))
    await feed.send('data: {"choices":\ndata: [{"delta":{"content":"一页"}}]}\n\n')
    await feed.send(stop)
    assert.equal(await result, '建议🌱先阅读一页')
    assert.deepEqual(seen, ['建议🌱', '先阅读', '一页'])
    assert.equal(calls.length, 1)
  },
)

test('a server returning regular JSON is read once, without artificial deltas', async () => {
  const { result, seen, calls } = await cloud(
    Response.json({ choices: [{ message: { content: '成文', reasoning_content: secret } }] }),
  )
  assert.equal(await result, '成文')
  assert.deepEqual(seen, [])
  assert.equal(calls.length, 1)
})

test('API keys cannot be exposed across deltas and refusal, failed, truncated or unfinished streams reject', async () => {
  for (const [content, expected] of [
    [chunk({ content: '正文fixture-' }) + chunk({ content: 'private-key' }) + stop, /无效/],
    [wire({ error: { message: secret } }), /权限/],
    [chunk({ content: '正文' }) + 'data: {' + secret + '\n\n', /无效/],
    [chunk({ content: '正文' }), /中断/],
    [chunk({ content: secret }, 'length'), /截断/],
    [chunk({ content: secret }, 'content_filter'), /拒绝/],
    [chunk({ content: secret }, 'tool_calls'), /未完成/],
    [chunk({ content: 'a'.repeat(600000) }) + chunk({ content: 'b'.repeat(600000) }) + stop, /1 MiB/],
  ]) {
    const { result, seen, calls } = await cloud(new Response(content))
    await assert.rejects(result, (err) => expected.test(err.message) && !err.message.includes(secret))
    assert.doesNotMatch(seen.join(''), /fixture|private-key/)
    assert.equal(calls.length, 1)
  }
  const { result, seen } = await cloud(
    new Response(chunk({ content: 'false-fixture-' }) + chunk({ content: 'valid f' }) + stop),
  )
  assert.equal(await result, 'false-fixture-valid f')
  assert.equal(seen.join(''), 'false-fixture-valid f')
})

test('Responses accepts only assistant output_text deltas for visible messages and verifies the full final answer', async () => {
  const item = (phase) => ({ type: 'message', id: phase + '-id', role: 'assistant', phase })
  const payload = [
    { type: 'response.output_item.added', output_index: 0, item: item('commentary') },
    { type: 'response.output_text.delta', output_index: 0, item_id: 'commentary-id', delta: secret },
    { type: 'response.output_item.added', output_index: 1, item: item('final_answer') },
    { type: 'response.reasoning_text.delta', output_index: 1, delta: secret },
    { type: 'response.function_call_arguments.delta', output_index: 1, delta: secret },
    { type: 'response.output_text.delta', output_index: 1, item_id: 'commentary-id', delta: secret },
    { type: 'response.output_text.delta', output_index: 1, item_id: 'final_answer-id', delta: '最终' },
    { type: 'response.output_text.delta', output_index: 1, item_id: 'final_answer-id', delta: '文本' },
    {
      type: 'response.completed',
      response: {
        status: 'completed',
        output: [{ ...item('final_answer'), content: [{ type: 'output_text', text: '最终文本' }] }],
      },
    },
  ]
    .map(wire)
    .join('')
  const { result, seen } = await cloud(new Response(payload), 'openai')
  assert.equal(await result, '最终文本')
  assert.deepEqual(seen, ['最终', '文本'])
})

test('Messages ignores thinking and unrecognized blocks, and requires message_stop', async () => {
  const payload = [
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', text: secret } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: secret } },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '内容' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
  ]
    .map(wire)
    .join('')
  const { result, seen } = await cloud(new Response(payload + wire({ type: 'message_stop' })), 'anthropic')
  assert.equal(await result, '内容')
  assert.deepEqual(seen, ['内容'])
  const cut = await cloud(new Response(payload), 'anthropic')
  await assert.rejects(cut.result, /中断/)
})

test(
  'Ollama streams only assistant content, verifies done, and still supports JSON fallback',
  { timeout: 3000 },
  async (t) => {
    const feed = source('application/x-ndjson')
    let value = feed.response
    t.mock.method(globalThis, 'fetch', async (url, request) => {
      if (url.endsWith('/tags')) return Response.json({ models: [{ name: options.model }] })
      assert.equal(JSON.parse(request.body).stream, true)
      return value
    })
    const first = Promise.withResolvers(),
      seen = []
    const ask = () =>
      invoke({
        ...options,
        provider: 'ollama',
        onDelta: (text) => {
          seen.push(text)
          first.resolve(text)
        },
      })
    const result = ask()
    await feed.send(
      JSON.stringify({ message: { role: 'assistant', content: '开头', thinking: secret }, done: false }) +
        '\n',
    )
    assert.equal(await first.promise, '开头')
    await feed.send(JSON.stringify({ message: { role: 'assistant', content: '结尾' }, done: true }) + '\n')
    assert.equal(await result, '开头结尾')
    assert.deepEqual(seen, ['开头', '结尾'])
    value = Response.json({ message: { content: '一次性结果' } })
    assert.equal(await ask(), '一次性结果')
    value = new Response('{"message":{"content":"未完"},"done":false}\n')
    await assert.rejects(ask())
    value = new Response('{"message":{"content":"已截断"},"done":true,"done_reason":"length"}\n')
    await assert.rejects(ask(), /截断/)
  },
)

test('aborting a stream prevents new deltas and never retries the request', { timeout: 3000 }, async () => {
  const controller = new AbortController()
  const feed = source()
  const { first, result, seen, calls } = await cloud(feed.response, 'qwen', controller.signal)
  await feed.send(chunk({ content: '一' }))
  assert.equal(await first, '一')
  controller.abort()
  await feed.send(chunk({ content: '二' }) + stop)
  await assert.rejects(result, { name: 'AbortError' })
  assert.deepEqual(seen, ['一'])
  assert.equal(calls.length, 1)
})
