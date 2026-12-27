import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnection } from '../pages/api.mjs'
import { inspect, runTask, sites, planTask, budgetError } from '../pages/engine.mjs'

const ids = ['moonshotWeb', 'deepseekWeb', 'doubaoWeb']
const base = { ids, prompt: 'Plan a small book club.', lang: 'en' }
const single = { ...base, mode: 'single', ids: ids.slice(0, 1) }
const relay = { ...base, mode: 'relay' }
const start = (spec, step) => runTask(spec, new AbortController().signal, step)
const handoff =
  'Part one\n<concentus-handoff>{"progress":"Opening complete","next":"Set a date"}</concentus-handoff>'
const secret = 'api_key=synthetic_123456789'

test('Pages allows only the three official sites and uses the shared text checks', () => {
  assert.deepEqual(sites, [
    { id: 'deepseekWeb', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
    { id: 'doubaoWeb', name: 'Doubao', url: 'https://www.doubao.com/chat/' },
    { id: 'moonshotWeb', name: 'Kimi', url: 'https://www.kimi.com/' },
  ])
  assert.equal(inspect('Ordinary task'), '')
  for (const value of ['/Users/Reader/Documents', '127.0.0.1', 'UTC+08:00']) {
    assert.equal(inspect(value), 'private')
    assert.equal(inspect(value + ' ' + secret), 'secret')
  }
})

test('unsupported routes, malformed tasks and credentials are rejected before the first step', async () => {
  const started = []
  for (const changes of [
    { mode: 'other' },
    { lang: 'other' },
    { ids: [] },
    { ids: ['codex'] },
    { ids: ['museManual'] },
    { ids: ['deepseek'] },
    { ids: ['__proto__'] },
    { ids: new Array(1) },
    { ids },
    { mode: 'compare' },
    { mode: 'team', ids: [ids[0], ids[0]] },
    { mode: 'relay' },
    { ...relay, limit: 255 },
    { ...relay, limit: 32769 },
    { ...relay, limit: 256.5 },
    { prompt: ' ' },
    { prompt: 'x'.repeat(12001) },
    { prompt: secret },
  ]) {
    await assert.rejects(start({ ...single, ...changes }, (step) => started.push(step)))
  }
  assert.deepEqual(started, [])
})

test('single accepts exact length limits and preserves the text, including private warnings', async () => {
  const prompt = 'UTC+08:00'.padEnd(12000, 'x')
  const answer = 'A'.repeat(64000)
  const result = await start({ ...single, prompt }, async (step) => {
    assert.deepEqual(step, { index: 0, id: ids[0], stage: 'answer', prompt })
    return answer
  })
  assert.equal(result, answer)
  for (const bad of ['', '  ', 'x'.repeat(64001), null, 42, secret]) {
    await assert.rejects(start(single, async () => bad))
  }
})

test('comparison starts all sites together, keeps original selection order and makes no requests', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'))
  const selected = [...ids]
  const gates = ids.map(() => Promise.withResolvers())
  const started = []
  const task = start({ ...base, mode: 'compare', ids: selected }, (step) => {
    started.push(step)
    return gates[step.index].promise
  })
  selected.reverse()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    started,
    ids.map((id, index) => ({ id, index, stage: 'answer', prompt: base.prompt })),
  )
  for (const i of [2, 0, 1]) gates[i].resolve('Reply ' + i)
  assert.equal(await task, undefined)
  assert.equal(network.mock.callCount(), 0)
})

test('the relay follows explicit handoffs and ends immediately on a complete answer', async () => {
  const steps = []
  const result = await start(relay, async (step) => {
    steps.push(step)
    return step.index ? 'Saturday.' : handoff
  })
  assert.equal(result, 'Part one\n\nSaturday.')
  assert.deepEqual(
    steps.map(({ id, index, stage }) => [id, index, stage]),
    [
      [ids[0], 0, 'relay'],
      [ids[1], 1, 'relay'],
    ],
  )
  assert.match(steps[0].prompt, /4096 tokens/)
  assert.match(steps[1].prompt, /Set a date/)
  assert.match(steps[1].prompt, /Part one/)
  assert.equal(
    await start({ ...relay, lang: 'zh', limit: 256 }, (step) => {
      assert.equal(step.index, 0)
      assert.match(step.prompt, /256 Token/)
      return '已完成。'
    }),
    '已完成。',
  )
  await assert.rejects(start(relay, (step) => handoff.replace('Set a date', 'Continue ' + step.index)))
})

test('teams isolate first drafts, then share one snapshot for cross-review and finish with the lead', async () => {
  const steps = []
  const gate = Promise.withResolvers()
  const task = start({ ...base, mode: 'team' }, async (step) => {
    steps.push(step)
    if (step.stage === 'lead') {
      return JSON.stringify({ tasks: ids.map((_, i) => ({ id: i + 1, task: 'ANGLE-' + i })) })
    }
    if (step.stage === 'review') return 'Final report\n<concentus-review>[]</concentus-review>'
    if (step.index === 2) await gate.promise
    return 'OPINION-' + step.index
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(steps.length, 4)
  assert.match(steps[0].prompt, /JSON object with a tasks array/)
  for (const draft of steps.slice(1)) assert.doesNotMatch(draft.prompt, /OPINION-|ANGLE-/)
  gate.resolve()
  assert.equal(await task, 'Final report')
  assert.deepEqual(
    steps.map((s) => s.index),
    [0, 1, 2, 3, 4, 5, 6, 7],
  )
  assert.deepEqual(
    steps.map((s) => s.id),
    [ids[0], ...ids, ...ids, ids[0]],
  )
  assert.deepEqual(
    steps.map((s) => s.stage),
    ['lead', ...Array(6).fill('member'), 'review'],
  )
  for (const review of steps.slice(4, 7)) {
    assert.match(review.prompt, /ANGLE-1/)
    for (const i of [1, 2, 3]) assert.ok(review.prompt.includes('OPINION-' + i))
    assert.doesNotMatch(review.prompt, /OPINION-[456]/)
  }
  for (const i of [1, 2, 3, 4, 5, 6]) assert.ok(steps[7].prompt.includes('OPINION-' + i))
})

test('stop releases waiting steps without waiting for user input or accepting a late handoff', async () => {
  for (const mode of ['single', 'compare', 'team', 'relay']) {
    const ac = new AbortController()
    const spec = mode === 'single' ? single : { ...base, mode }
    const gate = Promise.withResolvers()
    let calls = 0
    const task = runTask(spec, ac.signal, () => {
      calls++
      return gate.promise
    })
    await new Promise((resolve) => setImmediate(resolve))
    ac.abort()
    await assert.rejects(task, { name: 'AbortError' })
    gate.resolve(handoff)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, mode === 'compare' ? ids.length : 1)
    await assert.rejects(runTask(spec, ac.signal, assert.fail), { name: 'AbortError' })
  }
})

test('a failed or sensitive reply cannot be forwarded to another site or produce a partial success', async () => {
  for (const mode of ['relay', 'compare', 'team']) {
    const seen = []
    await assert.rejects(
      start({ ...base, mode }, async (step) => {
        seen.push(step)
        if (step.stage === 'lead') return 'Use default checks'
        if (step.id === ids[0]) return secret
        return new Promise(() => {})
      }),
      /credentials/,
    )
    assert.ok(seen.every((s) => !s.prompt.includes(secret)))
    assert.ok(seen.every((s) => s.stage !== 'review'))
  }
})

const routes = ['api:A', 'api:B', 'api:C']
const parallel = { ...base, mode: 'compare', ids: routes }
const auto = { ...parallel, mode: 'auto' }
const team = { ...parallel, mode: 'team', lead: 1, reviewer: 2 }
const tick = () => new Promise((resolve) => setImmediate(resolve))
function apiTask(spec, call, overrides = {}, manual = assert.fail, controller = new AbortController()) {
  return runTask(spec, controller.signal, manual, { approved: [...spec.ids], call, ...overrides })
}

test('one deterministic plan for selection, approval and execution, no calls during preview', async () => {
  const seen = []
  const call = async (step) => {
    seen.push(step)
    return { text: 'Answer ' + step.id }
  }
  for (const [prompt, count, level, max] of [
    ['Translate this word', 1, 'direct', 1],
    ['Compare two ideas', 2, 'review', 5],
    ['Design an architecture', 3, 'complex', 7],
  ]) {
    seen.length = 0
    const spec = { ...auto, prompt }
    const plan = planTask(spec)
    assert.equal(plan.level, level)
    assert.deepEqual(plan.ids, routes.slice(0, count))
    assert.equal(plan.calls, max)
    assert.equal(plan.apiCalls, max)
    assert.equal(plan.mode, count > 1 ? 'team' : 'single')
    assert.equal(seen.length, 0)
    const answer = await apiTask(spec, call, { approved: plan.ids })
    assert.equal(answer, 'Answer ' + plan.ids.at(-1))
    assert.deepEqual(
      seen.slice(0, count).map((step) => step.id),
      plan.ids,
    )
    assert.ok(seen.every((step) => plan.ids.includes(step.id)))
    assert.ok(seen.length <= max)
    if (count > 1) {
      assert.ok(seen.slice(0, count).every((step) => !step.cross && !step.prompt.includes('Answer api:')))
      assert.equal(seen.at(-1).stage, 'review')
      assert.ok(seen.slice(count, -1).some((step) => step.cross))
      assert.ok(
        seen.slice(count, -1).every((step) => plan.ids.every((id) => step.prompt.includes('Answer ' + id))),
      )
    }
  }
})

test('selected API targets require approval, validation fails before launching any manual or paid step', async () => {
  let sent = 0
  const forbidden = async () => {
    sent++
    return { text: 'unexpected' }
  }
  for (const options of [{ approved: [] }, { approved: routes.slice(0, 1) }, { call: undefined }]) {
    await assert.rejects(
      apiTask({ ...parallel, ids: [ids[0], ...routes] }, forbidden, options, forbidden),
      /Confirm all API/,
    )
  }
  for (const change of [
    { maxCalls: -1 },
    { maxCalls: 0 },
    { maxCalls: 513 },
    { maxCalls: 7.1 },
    { maxTokens: 0 },
    { maxTokens: Infinity },
    { maxTokens: 16777217 },
    { maxTokens: 1.1 },
    { maxTokens: 2047 },
    { maxCalls: 7 },
    { reviewer: -1 },
    { reviewer: 3 },
    { lead: '1' },
    { lead: 3.1 },
    { ids: ['', 'api:A'] },
    { ids: ['api:A', 'api:A'] },
  ])
    await assert.rejects(apiTask({ ...team, ...change }, forbidden))
  assert.equal(sent, 0)
  assert.equal(planTask(team).apiCalls, 8)
  assert.equal(budgetError({ ...team, maxCalls: 8, maxTokens: 2048 }), '')
  assert.match(budgetError({ ...team, maxCalls: 7 }), /8 API calls/)
  assert.match(budgetError({ ...team, maxTokens: 2047 }), /2048/)
})

test('parallel API calls reserve the entire output budget before dispatch and account for actual usage', async () => {
  const gates = routes.map(() => Promise.withResolvers())
  const pending = [],
    ticks = [],
    output = []
  const spec = { ...parallel, maxTokens: 1000, maxCalls: 3 }
  const task = apiTask(
    spec,
    async (step, opts) => {
      pending.push([step.id, opts.maxTokens, opts.onDelta])
      opts.onDelta('part ' + step.index)
      return gates[step.index].promise
    },
    { onUsage: (u) => ticks.push(u), onDelta: (s, v) => output.push([s.id, v]) },
  )
  // The shared scheduler adapts to available CPUs. Release two requests
  // before waiting for the third so this also runs on a single core.
  await tick()
  assert.ok(pending.length >= 2)
  gates[1].resolve({ text: 'second', inputTokens: 7, outputTokens: 4, cost: 0.25 })
  gates[0].resolve({ text: 'first', inputTokens: 3, outputTokens: 6, cost: 0 })
  gates[2].resolve({ text: 'third', inputTokens: 9, outputTokens: 2, cost: 0.25 })
  assert.equal(await task, undefined)
  assert.deepEqual(
    pending.map(([, n]) => n),
    [333, 333, 333],
  )
  assert.deepEqual(ticks.at(-1), { calls: 3, input: 19, output: 12, cost: 0.5, estimated: false })
  for (const [, , late] of pending) late('late')
  assert.deepEqual(
    output,
    routes.map((id, i) => [id, 'part ' + i]),
  )
})

test('team lead, simultaneous isolated first drafts, one cross-review and a separately selected reviewer', async () => {
  const turns = []
  const usage = []
  const gate = Promise.withResolvers()
  const answer = apiTask(
    team,
    async (step) => {
      turns.push(step)
      if (step.stage === 'lead')
        return { text: JSON.stringify({ tasks: routes.map((_, i) => ({ id: i + 1, task: 'angle' + i })) }) }
      if (step.stage === 'review') return { text: 'Conclusion\n<concentus-review>[]</concentus-review>' }
      if (step.index === 2) await gate.promise
      return { text: 'note-' + step.index }
    },
    { onUsage: (x) => usage.push(x) },
  )
  await tick()
  assert.equal(turns[0].id, routes[1])
  assert.ok(turns.length >= 3 && turns.length <= 4)
  gate.resolve()
  assert.equal(await answer, 'Conclusion')
  const drafts = turns.filter((step) => step.stage === 'member' && !step.cross)
  assert.equal(drafts.length, 3)
  for (const step of drafts) assert.doesNotMatch(step.prompt, /angle[0-9]|note-[0-9]/)
  const checks = turns.filter((step) => step.cross)
  assert.equal(checks.length, 3)
  for (const step of checks) {
    assert.match(step.prompt, /angle2/)
    for (const i of [1, 2, 3]) assert.ok(step.prompt.includes('note-' + i))
    assert.doesNotMatch(step.prompt, /note-[456]/)
  }
  assert.equal(turns.at(-1).id, routes[2])
  assert.equal(turns.at(-1).stage, 'review')
  assert.equal(usage.at(-1).calls, 8)
  assert.ok(usage.at(-1).estimated && usage.at(-1).output > 0 && usage.at(-1).input > 0)
  assert.equal(usage.at(-1).cost, undefined)
})

test('relay reserves capped steps, respects measured thresholds, joins cutoffs and never invents completion', async () => {
  const spec = { ...parallel, mode: 'relay', maxTokens: 900 }
  const seen = []
  const result = await apiTask(spec, async (step, { maxTokens }) => {
    assert.equal(maxTokens, 300)
    assert.match(step.prompt, /300 tokens/)
    seen.push(step)
    if (step.index === 0) return { text: 'first ', limited: true, outputTokens: 300 }
    if (step.index === 1) return { text: handoff, outputTokens: 255 }
    return { text: 'End.' }
  })
  assert.match(seen[1].prompt, /first/)
  assert.match(seen[2].prompt, /Set a date/)
  assert.match(result, /Part one\n\nEnd\./)
  let sent = 0
  await apiTask(spec, async () => {
    sent++
    return { text: handoff, outputTokens: 200 }
  })
  assert.equal(sent, 1)
  await assert.rejects(apiTask(spec, async () => ({ text: 'partial', limited: true })))
  await assert.rejects(
    apiTask(spec, async () => ({ text: 'excess', outputTokens: 301 })),
    /above/,
  )
  await assert.rejects(
    apiTask(parallel, async () => ({ text: 'partial', limited: true })),
    /cut off/,
  )
})

test('manual relay forwarding requires approval of the exact answer and all potential API recipients', async () => {
  const spec = { ...relay, ids: [ids[0], routes[0], routes[1]] }
  const seen = []
  const call = async (step) => {
    seen.push(step)
    return { text: 'End.' }
  }
  for (const confirmManual of [undefined, () => false, () => 1]) {
    await assert.rejects(
      apiTask(spec, call, { confirmManual }, async () => handoff),
      /not approved/,
    )
  }
  assert.equal(seen.length, 0)
  const approved = []
  const result = await apiTask(
    spec,
    call,
    {
      confirmManual: async (step, text, to) => {
        approved.push([step.forward, text, to])
        return true
      },
    },
    async () => handoff,
  )
  assert.deepEqual(approved, [[true, handoff, routes.slice(0, 2)]])
  assert.equal(result, 'Part one\n\nEnd.')
  assert.equal(seen.length, 1)
  assert.match(seen[0].prompt, /Set a date/)
  await apiTask({ ...spec, mode: 'compare' }, call, {}, async (step) => {
    assert.equal(step.forward, undefined)
    return 'Independent'
  })
  assert.ok(seen.every((s) => !s.prompt.includes('Independent')))
})

test('shared notes are read per step, gated for secrets and rechecked before disclosing device details', async () => {
  const spec = { ...relay, ids: [ids[0], routes[0]] }
  let note = ''
  const seen = []
  const call = async (step) => {
    seen.push(step)
    return { text: 'Done.' }
  }
  const hooks = { confirmManual: () => true, notes: () => note }
  for (const [value, error] of [
    [secret, /credentials/],
    ['UTC+08:00', /device information/],
    ['x'.repeat(12001), /12,000/],
  ]) {
    note = ''
    await assert.rejects(
      apiTask(spec, call, hooks, async (step) => {
        assert.doesNotMatch(step.prompt, /board notes/)
        note = value
        return handoff
      }),
      error,
    )
  }
  assert.equal(seen.length, 0)
  note = ''
  await apiTask(
    spec,
    call,
    { ...hooks, confirmPrivate: (step) => step.prompt.includes('UTC+08:00') },
    async () => {
      note = 'New board note UTC+08:00'
      return handoff
    },
  )
  assert.equal(seen.length, 1)
  assert.match(seen[0].prompt, /New board note/)
  await assert.rejects(
    apiTask(team, async () => ({ text: secret })),
    /credentials/,
  )
})

test('no retries, abort pending siblings, serialize one model across tasks and ignore late stream events', async () => {
  const spec = { ...single, ids: [routes[0]] }
  const ac = new AbortController()
  const seconds = new AbortController()
  const gate = Promise.withResolvers()
  const deltas = []
  const calls = []
  const first = apiTask(
    spec,
    async (step, opts) => {
      calls.push(opts)
      return gate.promise
    },
    { onDelta: (_, text) => deltas.push(text) },
    assert.fail,
    ac,
  )
  const queued = apiTask(spec, async () => assert.fail('Queued call ran'), {}, assert.fail, seconds)
  const next = apiTask(spec, async () => ({ text: 'Next' }))
  await tick()
  assert.equal(calls.length, 1)
  seconds.abort()
  await assert.rejects(queued, { name: 'AbortError' })
  ac.abort()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(await next, 'Next')
  calls[0].onDelta('late')
  gate.resolve({ text: 'late answer' })
  assert.deepEqual(deltas, [])
  const aborted = []
  let sent = 0
  await assert.rejects(
    apiTask(parallel, async (step, opts) => {
      aborted.push(opts.signal)
      sent++
      if (step.index === 1) throw Error('failed')
      return new Promise(() => {})
    }),
    /failed/,
  )
  assert.ok(aborted.every((s) => s.aborted))
  assert.ok(sent >= 2 && sent <= 3)
})

test('live credentials stay out of the task, notes and automatic handoff, including an echoed value', async (t) => {
  const key = 'ExampleDisposableGatewayValue'
  const client = createConnection({
    kind: 'gateway',
    baseURL: 'https://public.invalid/v1',
    key,
    models: routes,
    lang: 'en',
  })
  t.after(() => client.dispose())
  const pending = { ...parallel, mode: 'relay' }
  const calls = []
  const deltas = []
  const received = []
  const invoke = (step, options) => client.chat({ model: step.id, prompt: step.prompt, ...options })
  const network = t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    assert.equal(String(url), 'https://public.invalid/v1/chat/completions')
    assert.equal(headers.Authorization, 'Bearer ' + key)
    const params = JSON.parse(body)
    assert.equal(body.includes(key), false)
    calls.push(params)
    const closed = calls.length > 1
    const stream =
      [
        {
          choices: [
            { delta: { content: closed ? 'ending' : 'Opening ' }, finish_reason: closed ? 'stop' : 'length' },
          ],
        },
        { choices: [], usage: { prompt_tokens: 22, completion_tokens: closed ? 5 : 256, cost: 0.0001 } },
      ]
        .map((row) => 'data: ' + JSON.stringify(row) + '\n\n')
        .join('') + 'data: [DONE]\n\n'
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  assert.equal(inspect('Sensitive text ' + key), 'secret')
  await assert.rejects(apiTask({ ...pending, prompt: key }, invoke), /credentials/)
  await assert.rejects(apiTask(pending, invoke, { notes: () => key }), /credentials/)
  await assert.rejects(
    apiTask(pending, async () => ({ text: key, limited: true })),
    /credentials/,
  )
  assert.equal(network.mock.callCount(), 0)
  const result = await apiTask({ ...pending, maxTokens: 768 }, invoke, {
    onDelta: (_, x) => deltas.push(x),
    onUsage: (data) => received.push(data),
  })
  assert.equal(result, 'Opening ending')
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map((call) => call.max_tokens),
    [256, 256],
  )
  assert.deepEqual(
    calls.map((call) => call.model),
    routes.slice(0, 2),
  )
  assert.match(calls[1].messages[0].content, /Opening/)
  assert.equal(deltas.join(''), result)
  assert.deepEqual(received.at(-1), { input: 44, output: 261, calls: 2, cost: 0.0002, estimated: false })
  client.dispose()
  assert.equal(inspect(key), '')
})
