import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createApp } from '../server/http.mjs'
import { execute, validate } from '../server/engine.mjs'
import { createConnections } from '../server/connections.mjs'
import { readCloudStream } from '../server/answer-stream.mjs'
import { createTaskBudget, prepareTaskBudget } from '../server/task-budget.mjs'
import { taskSnapshot } from '../shared/task-checkpoint.mjs'
import { teamCheckpoint } from '../shared/team-checkpoint.mjs'
import { runTotals, cumulativeTotals, validTotals } from '../shared/execution-log.mjs'

const paid = { provider: 'openrouter', model: 'sample/text' }
const local = { provider: 'ollama', model: 'qwen:8b' }
const quote = (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: 512 })
const signal = () => new AbortController().signal
const task = {
  mode: 'relay',
  steps: [paid, local],
  tokenLimit: 4096,
  limits: { usd: 1, calls: 2 },
  prompt: 'Write a note.',
}

test('separate HTTP preview and dispatch bind exact task, rates and step limits before any further request', async (t) => {
  let offer = quote(paid.model)
  const calls = []
  const app = createApp({
    discover: async () => [],
    quote: () => offer,
    invoke: async (request) => {
      calls.push(request)
      request.onUsage({ inputTokens: 123, outputTokens: 8 })
      request.onCost(0.0012)
      return { text: 'done', limited: false, limitApplied: true }
    },
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const post = (endpoint, body) =>
    fetch(origin + '/api/budget-' + endpoint, {
      method: 'POST',
      headers: { origin, 'x-local-client': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const { budget, stamp } = await (await post('preview', task)).json()
  assert.equal(budget.reservedUsd, 0.011024)
  assert.deepEqual(budget.relayLimits, [512, 4096])
  assert.match(stamp, /^[a-f0-9]{64}$/)
  assert.equal((await post('run', task)).status, 409)
  const approved = { ...task, executionDetails: true, budgetStamp: stamp }
  for (const change of [
    { prompt: 'unapproved' },
    { limits: { calls: 2, usd: 2 } },
    { steps: [local, paid] },
    { budgetStamp: 'stale' },
  ]) {
    const response = await post('run', { ...approved, ...change })
    assert.equal(response.status, 409)
    await response.json()
  }
  for (const change of [
    { inputPrice: 10, outputPrice: 20, outputLimit: 2048 },
    { outputLimit: 256 },
    { context: 5000, inputPrice: 2 },
  ]) {
    offer = { ...quote(paid.model), ...change }
    assert.equal((await post('run', approved)).status, 409)
  }
  assert.equal(calls.length, 0)
  const fresh = await (await post('preview', task)).json()
  assert.equal(fresh.budget.reservedUsd, budget.reservedUsd)
  assert.notEqual(fresh.stamp, stamp)
  const response = await post('run', { ...approved, budgetStamp: fresh.stamp })
  assert.equal(response.status, 200)
  const lines = (await response.text())
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].budgetStamp, undefined)
  assert.deepEqual(calls[0].maxPrice, { prompt: 2, completion: 2, request: 0 })
  assert.ok(lines.some((line) => line.status === 'running' && line.reportedUsd === 0.0012))
  const settled = lines.filter((line) => line.status !== 'running')
  assert.equal(settled[0].reportedUsd, 0.0012)
  assert.equal(settled[0].inputTokens, 123)
  assert.equal(settled[0].effectiveTokenLimit, 512)
  assert.ok(Number.isSafeInteger(settled[0].elapsedMs))
  assert.equal(settled[1].elapsedMs, undefined)
})

test('a rate change within a run halts the next call even when below the hard cap', async () => {
  let rate = quote(paid.model)
  const spec = validate({ ...task, steps: [paid, paid] })
  let calls = 0
  const invoke = async () => {
    calls++
    rate = { ...rate, inputPrice: 2 }
    return { limited: true, text: 'part' }
  }
  const budget = prepareTaskBudget(spec, { invoke, quote: () => rate })
  const rows = []
  await execute(spec, {
    signal: signal(),
    budget,
    invoke,
    executionDetails: true,
    emit: (e) => {
      rows[e.index] = e
    },
  })
  assert.equal(calls, 1)
  assert.equal(rows[1].attempted, false)
  assert.equal(rows[1].status, 'error')
  assert.equal(rows[1].budget.calls, 1)
  assert.match(rows[1].error, /报价/)
})

test('content filtering and tool stops keep valid token counters and billing without accepting trailing text', async (t) => {
  for (const stream of [false, true])
    for (const finish_reason of ['content_filter', 'tool_calls', 'length']) {
      await t.test((stream ? 'SSE ' : 'JSON ') + finish_reason, async () => {
        const usage = { prompt_tokens: 123, completion_tokens: 8, cost: 0.0012 }
        const events = [
          { choices: [{ delta: { content: 'do not render' }, finish_reason }] },
          { choices: [{ delta: { content: 'late' }, finish_reason: 'stop' }] },
          { choices: [], usage },
          { choices: [], usage: { prompt_tokens: -5, cost: 'invalid' } },
          '[DONE]',
        ]
        const clients = createConnections({
          fetchImpl: async () =>
            stream
              ? new Response(
                  events
                    .map((v) => 'data: ' + (typeof v === 'string' ? v : JSON.stringify(v)) + '\n\n')
                    .join(''),
                  { headers: { 'content-type': 'text/event-stream' } },
                )
              : Response.json({ choices: [{ message: { content: 'do not render' }, finish_reason }], usage }),
        })
        await clients.connect({ provider: 'openrouter', apiKey: 'local-fixture' })
        const ledger = createTaskBudget({ steps: [paid], limits: { usd: 1 }, invoke: clients.invoke, quote })
        const deltas = [],
          seen = []
        await assert.rejects(
          ledger.invoke({
            ...paid,
            prompt: 'test',
            signal: signal(),
            ...(stream && { onDelta: (text) => deltas.push(text) }),
            onUsage: (value) => seen.push(value),
          }),
        )
        assert.deepEqual(deltas, [])
        assert.deepEqual(seen, [{ inputTokens: 123, outputTokens: 8 }])
        assert.equal(ledger.summary().reportedUsd, 0.0012)
        assert.equal(ledger.summary().unpricedCalls, 0)
      })
    }
})

test('an initial checkpoint interrupted before dispatch acknowledgement has uncertain call counts', () => {
  const run = taskSnapshot({
    ...task,
    limits: undefined,
    results: [{ status: 'waiting' }, { status: 'waiting' }],
  })
  assert.equal(runTotals(run, task.steps).partial, true)
  assert.equal(runTotals({ ...run, budget: { calls: 0 } }, task.steps).partial, false)
})

test('a reported overage blocks later paid relay calls without erasing the first answer', async (t) => {
  const steps = [paid, { ...paid, model: 'sample/second' }]
  const spec = validate({ ...task, steps, limits: { usd: 0.025, calls: 2 } })
  for (const cost of [0.001, 0.014, 0.035]) {
    let sent = 0
    const clients = createConnections({
      quote,
      async fetchImpl() {
        sent++
        return Response.json({
          choices: [{ message: { content: 'body' + sent }, finish_reason: sent === 1 ? 'length' : 'stop' }],
          usage: { prompt_tokens: 123, completion_tokens: 8, cost: sent === 1 ? cost : 0.0001 },
        })
      },
    })
    t.after(() => clients.clear())
    await clients.connect({ provider: 'openrouter', apiKey: 'fixture-test-only' })
    const rows = []
    await execute(spec, {
      ...clients,
      signal: signal(),
      executionDetails: true,
      emit: (e) => (rows[e.index] = e),
    })
    const blocked = cost + 0.011024 > spec.limits.usd
    assert.equal(sent, blocked ? 1 : 2)
    assert.equal(rows[0].output, 'body1')
    assert.equal(rows[0].reportedUsd, cost)
    assert.equal(rows[1].budget.calls, sent)
    if (blocked) {
      assert.equal(rows[1].budget.exposureUsd, cost)
      assert.equal(rows[1].status, 'error')
      assert.equal(rows[1].attempted, false)
      assert.match(rows[1].error, /预算/)
    } else assert.equal(rows[1].status, 'done')
  }
})

test('a bill received before stream completion blocks the next paid admission immediately and only counts once', async () => {
  const finish = Promise.withResolvers()
  const ledger = createTaskBudget({
    steps: [paid],
    limits: { usd: 0.03 },
    quote,
    async invoke(step) {
      if (step.prompt === 'stream') {
        step.onCost(0.02)
        step.onCost(0.02)
        return finish.promise
      }
      return 'unexpected dispatch'
    },
  })
  const pending = ledger.invoke({ ...paid, prompt: 'stream' })
  try {
    await assert.rejects(ledger.invoke({ ...paid, prompt: 'queued' }), /预算/)
  } finally {
    finish.resolve('ok')
    await pending
  }
  assert.equal(ledger.summary().reportedUsd, 0.02)
  assert.equal(ledger.summary().exposureUsd, 0.02)
})

test('corrected in-flight costs are replaced per request without losing concurrent reports', async () => {
  const gate = Promise.withResolvers()
  const meter = createTaskBudget({
    steps: [paid, paid],
    quote,
    async invoke(step) {
      if (step.prompt === 'first') {
        step.onCost(1_000_000)
        await gate.promise
        step.onCost(0)
      } else {
        step.onCost(0.000000001)
        gate.resolve()
      }
      return 'ok'
    },
  })
  await Promise.all(['first', 'second'].map((prompt) => meter.invoke({ ...paid, prompt })))
  assert.equal(meter.summary().reportedCalls, 2)
  assert.equal(meter.summary().reportedUsd, 0.000000001)
  assert.equal(meter.summary().unpricedCalls, 0)
})

test('single-model fallback also respects the lower verified output ceiling', async () => {
  const caps = []
  const ledger = createTaskBudget({
    steps: [paid],
    limits: { outputTokens: 1024 },
    quote,
    invoke: async (step) => caps.push(step.outputLimit),
  })
  await ledger.invoke(paid)
  assert.deepEqual(caps, [512])
})

test('an interrupted stream snapshots acknowledged cost and usage exactly once before finalization', async () => {
  const abort = new AbortController()
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  const spec = validate({ mode: 'single', prompt: 'test', steps: [paid], limits: { usd: 0.02 } })
  const events = []
  const running = execute(spec, {
    signal: abort.signal,
    executionDetails: true,
    quote,
    async invoke(step) {
      step.onCost(0.031)
      step.onCost(0.031)
      step.onUsage({ inputTokens: 123, outputTokens: 8 })
      ready.resolve()
      await release.promise
      return 'ignored'
    },
    emit: (e) => events.push(e),
  })
  await ready.promise
  abort.abort()
  release.resolve()
  await assert.rejects(running)
  const last = events.at(-1)
  assert.equal(last.status, 'running')
  assert.equal(last.budget.reportedCalls, 1)
  assert.equal(last.budget.reportedUsd, 0.031)
  assert.equal(last.budget.exposureUsd, 0.031)
  assert.equal(last.budget.unpricedCalls, 0)
  const saved = taskSnapshot({ ...spec, results: [{ ...last, output: 'partial' }] })
  assert.equal(saved.results[0].status, 'stopped')
  assert.equal(saved.results[0].reportedUsd, 0.031)
  assert.equal(saved.results[0].inputTokens, 123)
  assert.equal(saved.results[0].outputTokens, 8)
  assert.equal(saved.results[0].output, undefined)
})

test('post-stop provider errors preserve the bill and counters without declaring success', async () => {
  for (const code of [429, 503]) {
    const received = [],
      costs = []
    const response = new Response(
      'data: {"choices":[{"finish_reason":"stop","delta":{"content":"done"}}]}\n\ndata: {"usage":{"prompt_tokens":123,"completion_tokens":8,"cost":0.003}}\n\ndata: {"error":{"code":' +
        code +
        '}}\n\n',
    )
    await assert.rejects(
      readCloudStream(
        response.body,
        'openrouter',
        'fixture',
        () => {},
        signal(),
        (r) => received.push(r),
        (n) => costs.push(n),
      ),
      code === 429 ? /频繁/ : /未能完成/,
    )
    assert.deepEqual(received, [{ inputTokens: 123, outputTokens: 8 }])
    assert.deepEqual(costs, [0.003])
  }
})

test('a later refusal or billed error cannot turn an earlier stop into success', async () => {
  for (const trailer of [{ choices: [{ finish_reason: 'content_filter' }] }, { error: { code: 503 } }]) {
    const counts = [],
      costs = []
    const frames = [
      { choices: [{ finish_reason: 'stop', delta: { content: 'answer' } }] },
      { ...trailer, usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.003 } },
    ]
    const response = new Response(frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join(''))
    await assert.rejects(
      readCloudStream(
        response.body,
        'openrouter',
        'fixture',
        () => {},
        signal(),
        (r) => counts.push(r),
        (n) => costs.push(n),
      ),
    )
    assert.deepEqual(counts, [{ inputTokens: 10, outputTokens: 2 }])
    assert.deepEqual(costs, [0.003])
  }
})

test('a complete SSE choice cancels heartbeat-only trailers without waiting for the request deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let cancelled = false
  const received = []
  const response = new ReadableStream({
    start(c) {
      c.enqueue(
        new TextEncoder().encode(
          'data: {"choices":[{"finish_reason":"stop","delta":{"content":"done"}}]}\n\ndata: {"usage":{"prompt_tokens":123,"completion_tokens":8}}\n\n: heartbeat\n\n',
        ),
      )
    },
    cancel() {
      cancelled = true
    },
  })
  const task = readCloudStream(
    response,
    'openrouter',
    'fixture',
    () => {},
    signal(),
    (r) => received.push(r),
  )
  await new Promise((r) => setImmediate(r))
  t.mock.timers.tick(2100)
  assert.equal(cancelled, true)
  assert.equal(await task, 'done')
  assert.deepEqual(received, [{ inputTokens: 123, outputTokens: 8 }])
})

test('a declined discussion step occupies a slot but never counts as an admitted call', async () => {
  for (const language of ['zh', 'en']) {
    const rows = []
    const steps = [paid, paid]
    const spec = validate({
      mode: 'parallel',
      prompt: 'discuss',
      steps,
      language,
      team: { lead: 0, reviewer: 1, live: true, rounds: 1, callBudget: 6 },
      limits: { usd: 0.07 },
    })
    await execute(spec, {
      signal: signal(),
      quote,
      executionDetails: true,
      invoke: async (s) => {
        s.onCost(0.08)
        return 'fallback'
      },
      emit: (e) => {
        rows[e.index] = e
      },
    })
    assert.equal(rows.at(-1).budget.calls, 1)
    assert.match(rows.at(-1).note, language === 'en' ? /3 of 6 discussion slots/ : /3 \/ 6 个讨论步骤/)
    assert.doesNotMatch(rows.at(-1).note, /共调用 3|3 of 6 calls/)
  }
})

test('concurrent costs stay reserved independently, including charges reported before failure', async () => {
  const held = Promise.withResolvers()
  const ledger = createTaskBudget({
    steps: [paid, local],
    limits: { usd: 0.034 },
    quote,
    async invoke(step) {
      if (step.prompt === 'pending') return held.promise
      if (step.prompt === 'refused') {
        step.onCost(0.0120000001)
        throw Error('refused')
      }
      return 'ok'
    },
  })
  const waiting = ledger.invoke({ ...paid, prompt: 'pending' })
  try {
    await assert.rejects(ledger.invoke({ ...paid, prompt: 'refused' }), /refused/)
    await assert.rejects(ledger.invoke({ ...paid, prompt: 'would exceed cap' }), /预算/)
    assert.equal(ledger.summary().exposureUsd, 0.023024001)
    assert.equal(await ledger.invoke(local), 'ok')
  } finally {
    held.resolve('ok')
    await waiting
  }
})

test('a broken billing trailer preserves validated usage and the first terminal error', async () => {
  for (const filtered of [false, true]) {
    const received = []
    const stream = new ReadableStream({
      start(controller) {
        const finish = filtered
          ? 'data: {"choices":[{"finish_reason":"content_filter"}]}\n\n'
          : 'data: {"choices":[{"finish_reason":"stop"}]}\n\n'
        controller.enqueue(
          new TextEncoder().encode(
            finish + 'data: {"choices":[],"usage":{"prompt_tokens":123,"completion_tokens":8}}\n\n',
          ),
        )
      },
      pull(controller) {
        controller.error(Error('network lost'))
      },
    })
    await assert.rejects(
      readCloudStream(
        stream,
        'openrouter',
        'fixture',
        () => assert.fail(),
        signal(),
        (row) => received.push(row),
      ),
      filtered ? /拒绝/ : /流中断/,
    )
    assert.deepEqual(received, [{ inputTokens: 123, outputTokens: 8 }])
  }
})

test('a malformed final event keeps only counters from a confirmed terminal choice', async () => {
  for (const terminal of [true, false]) {
    const received = []
    const data = {
      choices: [{ finish_reason: terminal ? 'stop' : null }],
      usage: { prompt_tokens: 123, completion_tokens: 8 },
    }
    const response = new Response('data: ' + JSON.stringify(data) + '\n\ndata: {"truncated":')
    await assert.rejects(
      readCloudStream(
        response.body,
        'openrouter',
        'fixture',
        () => assert.fail(),
        signal(),
        (row) => received.push(row),
      ),
      /无效/,
    )
    assert.deepEqual(received, terminal ? [{ inputTokens: 123, outputTokens: 8 }] : [])
  }
})

test('a never-closing billing trailer is cancelled and cannot replace the original error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let cancelled = false
  const received = []
  const response = new ReadableStream({
    start(c) {
      c.enqueue(
        new TextEncoder().encode(
          'data: {"choices":[{"finish_reason":"content_filter"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":2}}\n\n',
        ),
      )
    },
    cancel() {
      cancelled = true
    },
  })
  const task = assert.rejects(
    readCloudStream(
      response,
      'openrouter',
      'fixture',
      () => assert.fail(),
      signal(),
      (row) => received.push(row),
    ),
    /拒绝/,
  )
  await new Promise((r) => setImmediate(r))
  t.mock.timers.tick(2100)
  await task
  assert.equal(cancelled, true)
  assert.deepEqual(received, [{ inputTokens: 15, outputTokens: 2 }])
})

test('per-call elapsed time and costs stay with their own slot even without limits and out-of-order replies', async () => {
  const spec = validate({ mode: 'parallel', steps: [paid, paid, local], prompt: 'test' })
  const gate = Promise.withResolvers()
  const rows = []
  let n = 0
  await execute(spec, {
    executionDetails: true,
    resources: () => ({ cores: 8, freeBytes: 2 ** 34 }),
    signal: signal(),
    quote,
    invoke: async (s) => {
      if (s.provider === 'ollama') return 'local'
      if (++n === 1) {
        await gate.promise
        s.onCost(0.0012)
        return 'first'
      }
      gate.resolve()
      s.onUsage({ inputTokens: 123, outputTokens: 8 })
      throw Error('no result')
    },
    emit: (e) => {
      rows[e.index] = e
    },
  })
  assert.equal(rows[0].reportedUsd, 0.0012)
  assert.equal(rows[1].estimatedUsd, 0.000139)
  assert.equal(rows[1].status, 'error')
  assert.ok(rows.every((row) => Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0 && !row.budget))
  const total = runTotals({ ...spec, results: rows }, spec.steps)
  assert.equal(total.attempts, 3)
  assert.equal(total.unknown, 0)
  assert.equal(total.estimatedUsd, 0.000139)
  assert.equal(total.reportedUsd, 0.0012)
  assert.equal(validTotals(total), true)
  assert.equal(validTotals({ ...total, unknown: 4 }), false)
})

test('a resumed discussion distinguishes occupied slots from the interrupted attempts that need retrying', async () => {
  const steps = [
    { provider: 'codex', model: 'm1' },
    { provider: 'agy', model: 'm2' },
  ]
  const first = validate({
    mode: 'parallel',
    language: 'zh',
    prompt: 'Plan trip',
    steps,
    team: { lead: 0, reviewer: 1, rounds: 1, live: true, callBudget: 4 },
    limits: { calls: 4 },
  })
  const sequence = [steps[0], ...steps, ...steps, steps[1]]
  const results = Array.from({ length: 6 }, () => ({ status: 'waiting' }))
  const controller = new AbortController()
  let attempts = 0
  const entered = Promise.withResolvers()
  await assert.rejects(
    execute(first, {
      executionDetails: true,
      resources: () => ({ cores: 8, freeBytes: 2 ** 34 }),
      signal: controller.signal,
      invoke: async ({ provider, signal }) => {
        attempts++
        if (attempts === 1)
          return JSON.stringify({
            tasks: [
              { id: 1, task: 'first' },
              { id: 2, task: 'second' },
            ],
          })
        if (provider === 'agy') {
          entered.resolve()
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          )
        }
        await entered.promise
        return 'first response'
      },
      emit(e) {
        results[e.index] = e
        if (e.index === 1 && e.status === 'done') controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  const run = taskSnapshot({ ...first, results })
  const resumeTeam = teamCheckpoint(run)
  const second = validate({ ...first, resumeTeam })
  let again = 0
  const rows = []
  await execute(second, {
    executionDetails: true,
    signal: signal(),
    invoke: async () => {
      again++
      return 'next response ' + again
    },
    emit(e) {
      rows[e.index] = e
    },
  })
  const prior = runTotals(run, sequence)
  const current = runTotals({ ...second, results: rows, prior }, sequence)
  assert.equal(prior.attempts, 3)
  assert.equal(current.attempts, 2)
  assert.equal(cumulativeTotals(current, prior).attempts, 5)
  assert.equal(cumulativeTotals(current, prior).unknown, 5)
  assert.equal(runTotals({ ...second, results: rows }, sequence).partial, true)
  assert.match(rows.at(-1).note, /已占用 4 \/ 4/)
  assert.equal(rows.filter((r) => r.carried).length, 2)
  assert.equal(attempts + again, 5)
})
