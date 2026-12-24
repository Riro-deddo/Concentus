import test from 'node:test'
import assert from 'node:assert/strict'
import { execute, validate } from '../server/engine.mjs'
import { createConnections } from '../server/connections.mjs'
import { createTaskBudget, prepareTaskBudget } from '../server/task-budget.mjs'
import { readCloudStream } from '../server/answer-stream.mjs'
import { invoke as native } from '../server/providers.mjs'
import { usageReport, usageTableMarkdown } from '../shared/usage-summary.mjs'

const paid = { provider: 'openrouter', model: 'example/text' }
const local = { provider: 'ollama', model: 'qwen:8b' }
const usage = { prompt_tokens: 123, completion_tokens: 8 }
const signal = () => new AbortController().signal
const rate = (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: 512 })
const relay = { mode: 'relay', tokenLimit: 4096, steps: [paid, local], prompt: 'Compose a short note' }
const limits = { calls: 2, usd: 0.05 }
const stream = (...events) =>
  new Response(
    events
      .map((event) => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n')
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  )

test('a provider cutoff keeps reported counts and the reservation without a successful answer', async () => {
  const clients = createConnections({
    fetchImpl: async () =>
      Response.json({ choices: [{ message: { content: 'unfinished' }, finish_reason: 'length' }], usage }),
  })
  await clients.connect({ provider: paid.provider, apiKey: 'test-not-a-key' })
  const rows = []
  await execute(
    validate({ mode: 'single', prompt: 'Explain', steps: [paid], limits: { ...limits, outputTokens: 8 } }),
    { signal: signal(), quote: rate, invoke: clients.invoke, emit: (e) => (rows[e.index] = e) },
  )
  const row = rows[0]
  assert.equal(row.status, 'error')
  assert.equal(row.output, undefined)
  assert.equal(row.budget.calls, 1)
  assert.equal(row.budget.estimatedUsd, 0.000139)
  assert.equal(row.budget.reservedUsd, 0.010016)
  assert.deepEqual(usageReport({ results: rows }, [paid], (s) => s.model, 'en').total, [
    'Total',
    '1',
    '123',
    '8',
  ])
})

test('a length stop waits for a usage-only SSE trailer but can never become a successful completion', async () => {
  const received = []
  const clients = createConnections({
    fetchImpl: async () =>
      stream(
        { choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }] },
        { choices: [{ delta: { content: 'late' }, finish_reason: 'stop' }] },
        { choices: [], usage: { ...usage, cost: 0.0012 } },
        '[DONE]',
      ),
  })
  await clients.connect({ provider: paid.provider, apiKey: 'test-not-a-key' })
  const budget = createTaskBudget({ steps: [paid], limits, invoke: clients.invoke, quote: rate })
  const text = []
  await assert.rejects(
    budget.invoke({
      ...paid,
      prompt: 'hello',
      signal: signal(),
      onUsage: (u) => received.push(u),
      onDelta: (x) => text.push(x),
    }),
    /截断/,
  )
  assert.deepEqual(received, [{ inputTokens: 123, outputTokens: 8 }])
  assert.equal(budget.summary().reportedUsd, 0.0012)
  assert.equal(budget.summary().unpricedCalls, 0)
  assert.ok(!text.join('').includes('late'))
})

test('a separate billing event does not erase counters from a truncated stream', async () => {
  const received = []
  const costs = []
  const response = stream(
    { choices: [{ finish_reason: 'length' }], usage },
    { choices: [], usage: { cost: 0.0001 } },
    '[DONE]',
  )
  await assert.rejects(
    readCloudStream(
      response.body,
      'openrouter',
      'test-fixture',
      () => {},
      signal(),
      (u) => received.push(u),
      (cost) => {
        if (Number.isFinite(cost)) costs.push(cost)
      },
    ),
    /截断/,
  )
  assert.deepEqual(received, [{ inputTokens: 123, outputTokens: 8 }])
  assert.deepEqual(costs, [0.0001])
})

test('failure and interruption usage stays in totals and identifies partial counts without double billing', () => {
  const results = [
    { status: 'done', inputTokens: 31, outputTokens: 6 },
    { status: 'error', inputTokens: 23, outputTokens: 9 },
    { status: 'stopped', attempted: true, inputTokens: 10, outputTokens: -2 },
    { status: 'error', attempted: false, inputTokens: 500, outputTokens: 600 },
    { status: 'done', carried: true, inputTokens: 77, outputTokens: 88 },
  ]
  for (const language of ['en', 'zh']) {
    const report = usageReport(
      { results },
      results.map(() => paid),
      (s) => s.model,
      language,
    )
    assert.deepEqual(report.total.slice(1), ['3', '64', '15 (2/3)'])
    assert.match(
      usageTableMarkdown(report),
      language === 'zh'
        ? /失败或中断 2 步，输入 33，输出 9 \(1\/2\)/
        : /Failed or interrupted steps · 2. Input · 33. Output · 9 \(1\/2\)/,
    )
  }
})

test('known OpenAI, Anthropic and Ollama limits retain only validated terminal counters', async (t) => {
  const received = []
  const report = (u) => received.push(u)
  for (const [provider, response] of [
    [
      'openai',
      stream({
        type: 'response.incomplete',
        response: {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          usage: { input_tokens: 17, output_tokens: 8 },
        },
      }),
    ],
    [
      'anthropic',
      stream(
        { type: 'message_start', message: { usage: { input_tokens: 15, cache_read_input_tokens: 2 } } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 8 } },
        { type: 'message_stop' },
      ),
    ],
  ]) {
    await assert.rejects(readCloudStream(response.body, provider, 'test-fixture', () => {}, signal(), report))
  }
  t.mock.method(globalThis, 'fetch', async (url) =>
    url.endsWith('/tags')
      ? Response.json({ models: [{ name: local.model }] })
      : Response.json({
          message: { content: 'partial' },
          done: true,
          done_reason: 'length',
          prompt_eval_count: 17,
          eval_count: 8,
        }),
  )
  await assert.rejects(native({ ...local, prompt: 'test', onUsage: report }), /截断/)
  assert.deepEqual(received, Array(3).fill({ inputTokens: 17, outputTokens: 8 }))
})

test('per-step output budgets drive each relay prompt, provider request, preview and saved result in both languages', async () => {
  for (const language of ['zh', 'en'])
    for (const config of [limits, { calls: 2 }, undefined]) {
      const requests = []
      const clients = createConnections({
        fetchImpl: async (_, init) => {
          requests.push(JSON.parse(init.body))
          return Response.json({ choices: [{ message: { content: 'start' }, finish_reason: 'length' }] })
        },
      })
      await clients.connect({ provider: paid.provider, apiKey: 'test-not-a-key' })
      const invoke = (step) => {
        if (step.provider === 'openrouter') return clients.invoke(step)
        requests.push({ max_tokens: step.tokenLimit, messages: [{ content: step.prompt }] })
        return { text: 'done', limited: false, limitApplied: true }
      }
      const spec = validate({ ...relay, language, limits: config })
      const budget = prepareTaskBudget(spec, { invoke, quote: rate })
      if (config) assert.deepEqual(budget.preview.relayLimits, [512, 4096])
      const rows = []
      await execute(spec, { signal: signal(), budget, invoke, quote: rate, emit: (e) => (rows[e.index] = e) })
      assert.deepEqual(
        requests.map((r) => r.max_tokens),
        [512, 4096],
      )
      assert.match(requests[0].messages[0].content, /512.*435/)
      assert.match(requests[1].messages[0].content, /4096.*3481/)
      assert.deepEqual(
        rows.map((r) => r.effectiveTokenLimit),
        [512, 4096],
      )
      assert.equal(rows[1].final, true)
    }
})

test('resumed relay prices only remaining steps and blocks a changed provider limit before dispatch', async (t) => {
  let outputLimit = 400
  const quote = (model) => ({ ...rate(model), outputLimit })
  const invoke = t.mock.fn(async () => ({ text: 'done', limited: false, limitApplied: true }))
  const spec = validate({ ...relay, steps: [local, paid], resume: [{ text: 'draft' }], limits })
  const budget = prepareTaskBudget(spec, { invoke, quote })
  assert.deepEqual(budget.preview.relayLimits, [400])
  outputLimit = 300
  const rows = []
  await execute(spec, { signal: signal(), budget, invoke, quote, emit: (e) => (rows[e.index] = e) })
  assert.equal(rows[1].status, 'error')
  assert.equal(invoke.mock.callCount(), 0)
  assert.equal(rows[1].budget.calls, 0)
})
