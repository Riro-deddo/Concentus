import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { createPangu } from '../server/pangu.mjs'
import { createWebUI } from '../server/openwebui.mjs'
import { apiAnswer } from '../server/protocols.mjs'
import { invoke } from '../server/providers.mjs'

const secret = 'fixture-secret'
const task = { model: 'fixture', prompt: 'hello' }
const chat = { choices: [{ message: { content: 'answer' } }] }
const openai = {
  status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] }],
  usage: {
    input_tokens: 43,
    output_tokens: 15,
    input_tokens_details: { cached_tokens: 42 },
    output_tokens_details: { reasoning_tokens: 13 },
  },
}
const anthropic = { content: [{ type: 'text', text: 'answer' }], stop_reason: 'end_turn' }
const sse = (...events) =>
  new Response(
    events
      .map((event) => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n')
      .join(''),
  )

async function cloud(provider, response, reports, step = {}) {
  const calls = []
  const clients = createConnections({
    fetchImpl: async (_, req) => {
      calls.push(JSON.parse(req.body))
      return response
    },
  })
  await clients.connect({ provider, apiKey: secret, model: task.model })
  const value = await clients.invoke({ ...task, provider, onUsage: (u) => reports.push(u), ...step })
  assert.equal(calls.length, 1)
  assert.ok(!('stream_options' in calls[0]))
  return value
}

test('JSON usage is separate from answer text, validates each field, and never infers from totals', async () => {
  const reports = []
  for (const [usage, expected] of [
    [
      { prompt_tokens: 0, completion_tokens: 12, reasoning: secret },
      { inputTokens: 0, outputTokens: 12 },
    ],
    [{ prompt_tokens: 1.5, completion_tokens: 0 }, { outputTokens: 0 }],
    [{ prompt_tokens: 15, completion_tokens: 2 ** 53 }, { inputTokens: 15 }],
    [{ prompt_tokens: -1, completion_tokens: '9', total_tokens: 87 }],
    [{ prompt_tokens: false, completion_tokens: { text: secret } }],
    [undefined],
  ]) {
    assert.equal(await cloud('deepseek', Response.json({ ...chat, usage }), reports), 'answer')
    assert.deepEqual(reports.splice(0), expected ? [expected] : [])
  }
  const value = await cloud('openai', Response.json(openai), reports, { tokenLimit: 512 })
  assert.deepEqual(value, { text: 'answer', limited: false, limitApplied: true, outputTokens: 15 })
  assert.deepEqual(reports, [{ inputTokens: 43, outputTokens: 15 }])
})

test('a rejected response or a numeric credential echo does not enter the counters', () => {
  const reports = []
  const ask = (content) =>
    apiAnswer(
      'openrouter',
      {
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 12345678, completion_tokens: 12345678 },
      },
      '12345678',
      512,
      (u) => reports.push(u),
    )
  assert.throws(() => ask('12345678'))
  assert.deepEqual(ask('ok'), { text: 'ok', limited: false, limitApplied: true })
  assert.deepEqual(reports, [])
})

test('only the final accepted stream reports usage, even with an empty choices chunk', async () => {
  const reports = []
  const first = { choices: [{ delta: { content: 'answer' } }] }
  const last = { choices: [], usage: { prompt_tokens: 11, completion_tokens: 2 } }
  const opts = { onDelta: () => {} }
  await assert.rejects(cloud('deepseek', sse(first, last), reports, opts), /中断/)
  assert.deepEqual(reports, [])
  assert.equal(await cloud('deepseek', sse(first, last, '[DONE]'), reports, opts), 'answer')
  assert.equal(
    await cloud('openai', sse({ type: 'response.completed', response: openai }), reports, opts),
    'answer',
  )
  assert.deepEqual(reports, [
    { inputTokens: 11, outputTokens: 2 },
    { inputTokens: 43, outputTokens: 15 },
  ])
})

test('Messages includes cache writes and reads, never sums successive output deltas', async () => {
  const reports = []
  const usage = {
    input_tokens: 5,
    cache_creation_input_tokens: 3,
    cache_read_input_tokens: 11,
    output_tokens: 7,
  }
  await cloud('anthropic', Response.json({ ...anthropic, usage }), reports)
  const stream = sse(
    { type: 'message_start', message: { usage: { ...usage, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: anthropic.content[0] },
    { type: 'message_delta', usage: { output_tokens: 5 } },
    {
      type: 'message_delta',
      usage: { output_tokens: 7, input_tokens: null, cache_read_input_tokens: null },
      delta: { stop_reason: 'end_turn' },
    },
    { type: 'message_stop' },
  )
  assert.equal(await cloud('anthropic', stream, reports, { onDelta: () => {} }), 'answer')
  await cloud(
    'anthropic',
    Response.json({ ...anthropic, usage: { ...usage, input_tokens: Number.MAX_SAFE_INTEGER } }),
    reports,
  )
  assert.deepEqual(reports, [
    { inputTokens: 19, outputTokens: 7 },
    { inputTokens: 19, outputTokens: 7 },
    { outputTokens: 7 },
  ])
})

test('Open WebUI and Pangu report only chat counters through the account connection', async () => {
  const reply = { ...chat, usage: { prompt_tokens: 17, completion_tokens: 4, extra: secret } }
  const web = [{ token: secret }, { data: [{ id: task.model }] }, reply]
  const iam = Response.json(
    {
      token: {
        project: { name: 'cn-southwest-2', id: 'a'.repeat(32) },
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      },
    },
    { status: 201, headers: { 'X-Subject-Token': secret } },
  )
  const clients = createConnections({
    webui: createWebUI({ port: '3000', fetchImpl: async () => Response.json(web.shift()) }),
    pangu: createPangu({
      fetchImpl: async (url) => (url.includes('/auth/tokens') ? iam : Response.json(reply)),
    }),
  })
  const reports = []
  await clients.connect({ provider: 'openwebui', email: 'user@example.invalid', password: 'sample' })
  await clients.connect({
    provider: 'pangu',
    domain: 'sample',
    username: 'example',
    password: 'sample',
    model: task.model,
  })
  for (const provider of ['openwebui', 'pangu'])
    assert.equal(await clients.invoke({ ...task, provider, onUsage: (u) => reports.push(u) }), 'answer')
  assert.deepEqual(reports, [
    { inputTokens: 17, outputTokens: 4 },
    { inputTokens: 17, outputTokens: 4 },
  ])
  await clients.clear()
})

test('Ollama reads count fields from JSON and terminal NDJSON, not cached subsets', async (t) => {
  const done = {
    message: { content: 'answer' },
    done: true,
    prompt_eval_count: 8,
    prompt_eval_cached_count: 6,
    eval_count: 9,
  }
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: task.model }] })
    return JSON.parse(req.body).stream ? new Response(JSON.stringify(done) + '\n') : Response.json(done)
  })
  const reports = []
  const options = { ...task, provider: 'ollama', onUsage: (u) => reports.push(u) }
  assert.equal(await invoke(options), 'answer')
  assert.equal(await invoke({ ...options, onDelta: () => {} }), 'answer')
  assert.deepEqual(reports, [
    { inputTokens: 8, outputTokens: 9 },
    { inputTokens: 8, outputTokens: 9 },
  ])
})

// A fake PATH and in-memory stdio exercise the CLI adapter without launching any real client.
test('Codex, Gemini and Qwen use only successful terminal usage, never private events or per-turn duplicates', async (t) => {
  const bin = await mkdtemp(join(tmpdir(), 'concentus-usage-'))
  const path = process.env.PATH
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const home = process.env[homeKey]
  process.env[homeKey] = bin
  t.after(async () => {
    if (home === undefined) delete process.env[homeKey]
    else process.env[homeKey] = home
    process.env.PATH = path
    await rm(bin, { recursive: true, force: true })
  })
  process.env.PATH = bin
  for (const cmd of ['codex', 'gemini', 'qwen'])
    await writeFile(join(bin, cmd + (process.platform === 'win32' ? '.exe' : '')), '', { mode: 0o700 })
  const reports = []
  let output,
    exit = 0
  const calls = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.equal(dirname(file), bin)
    assert.equal(options.shell, false)
    calls.push(args)
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
    queueMicrotask(() => {
      child.stdout.end(args.includes('--help') ? '--max-tool-calls --safe-mode' : output)
      child.emit('close', exit)
    })
    return child
  })
  const ask = (provider, tokenLimit) =>
    invoke({ ...task, provider, tokenLimit, onUsage: (u) => reports.push(u) })
  const event = (type, data) => JSON.stringify({ type, ...data }) + '\n'
  const complete = event('turn.completed', {
    usage: {
      input_tokens: 21,
      output_tokens: 3,
      cached_input_tokens: 19,
      reasoning_output_tokens: 1,
      extra: secret,
    },
  })
  const privateEvents = event('item.completed', {
    item: { type: 'agent_message', phase: 'commentary', text: secret },
  })
  const final = event('item.completed', {
    item: { type: 'agent_message', phase: 'final_answer', text: ' answer ' },
  })
  output = privateEvents + complete
  await assert.rejects(ask('codex'), /未完成/)
  output =
    privateEvents +
    final +
    event('turn.failed', { error: { message: 'Incomplete response returned, reason: max_output_tokens' } })
  await assert.rejects(ask('codex'), /未完成/)
  output = privateEvents + final + complete
  exit = 1
  await assert.rejects(ask('codex'), { code: 'ECLIEXIT' })
  assert.deepEqual(reports, [])
  exit = 0
  assert.equal(await ask('codex'), 'answer')
  assert.deepEqual(await ask('codex', 512), {
    text: ' answer ',
    limited: false,
    limitApplied: false,
    outputTokens: 3,
  })
  assert.equal(calls.length, 5)
  assert.ok(
    calls.every((args) => args.includes('--json') && args.includes('read-only') && args.at(-1) === '-'),
  )
  output = JSON.stringify({
    response: 'answer',
    stats: {
      models: {
        a: { tokens: { prompt: 5, candidates: 2, cached: 4 } },
        b: { tokens: { prompt: 3, candidates: 1, thoughts: 9 } },
      },
    },
  })
  assert.equal(await ask('gemini'), 'answer')
  output = JSON.stringify([
    { type: 'assistant', usage: { output_tokens: 6 } },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      result: 'answer',
      usage: { input_tokens: 20, cache_read_input_tokens: 7, output_tokens: 6 },
    },
  ])
  assert.equal(await ask('qwencli'), 'answer')
  assert.deepEqual(reports, [
    { inputTokens: 21, outputTokens: 3 },
    { inputTokens: 21, outputTokens: 3 },
    { inputTokens: 8, outputTokens: 3 },
    { inputTokens: 20, outputTokens: 6 },
  ])
})
