import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { BudgetError, budgetSteps, validateLimits, validateRoutes } from '../shared/budget-controls.mjs'
import { createTaskBudget, prepareTaskBudget } from '../server/task-budget.mjs'
import { createCatalog } from '../server/catalog.mjs'
import { invoke as native } from '../server/providers.mjs'
import { createConnections } from '../server/connections.mjs'
import { execute, validate } from '../server/engine.mjs'
import { createApp } from '../server/http.mjs'

const local = { provider: 'ollama', model: 'qwen:8b' }
const cli = { provider: 'codex', model: 'test' }
const paid = { provider: 'openrouter', model: 'example/text' }
const quote = (model) => ({ model, inputPrice: 1, outputPrice: 2, context: 10000 })
const single = { mode: 'single', language: 'en', steps: [paid], prompt: 'test' }
const signal = () => new AbortController().signal

test('limits never coerce bad numbers, unrecognized fields, null or missing fields to free requests', () => {
  assert.equal(validateLimits(undefined), undefined)
  assert.deepEqual(validateLimits({ usd: 0 }), { usd: 0 })
  for (const bad of [
    {},
    { calls: 0 },
    { calls: 1.5 },
    { calls: '2' },
    { outputTokens: null },
    { outputTokens: 32769 },
    { usd: Infinity },
    { usd: 1e-7 },
    { usd: -1 },
    { usd: '0' },
    { price: 0 },
    null,
    [],
    false,
  ])
    assert.throws(() => validateLimits(bad), BudgetError)
  assert.throws(() => validate({ ...single, limits: { usd: 0 }, handoff: true }), BudgetError)
  assert.throws(() => validate({ ...single, limits: { usd: 0 }, demo: true }), BudgetError)
  assert.throws(() => validateRoutes({ calls: 1 }, [{ provider: 'deepseekWeb' }], 'en'), /Website/)
  for (const step of [cli, { provider: 'openwebui' }, { provider: 'qwencli' }, { provider: 'unknown' }]) {
    assert.throws(() => validateRoutes({ usd: 2 }, [step]), BudgetError)
    assert.throws(() => validateRoutes({ outputTokens: 128 }, [step]), BudgetError)
  }
  assert.throws(() => validateRoutes({ usd: 0 }, [{ ...local, model: 'qwen:cloud' }]), BudgetError)
  assert.throws(() => validateRoutes({ usd: 0 }, [{ ...local, model: 'cloud-xx:8b' }]), BudgetError)
  assert.doesNotThrow(() => validateRoutes({ calls: 1 }, [cli]))
})

test('only fresh direct OpenRouter text offers with complete prices and output control authorize spending', async (t) => {
  let now = Date.now()
  const data = Array.from({ length: 55 }, (_, i) => ({
    id: 'example/text-' + i,
    canonical_slug: 'example/text-' + i,
    name: 'Text ' + i,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    context_length: 10000,
    pricing: { prompt: '0.000001', completion: '0.000002' },
    supported_parameters: ['max_tokens'],
  }))
  data[1].pricing.request = '0.01'
  data[2].pricing.completion = null
  data[3].pricing.input_cache_write = '0.00002'
  data[4].supported_parameters = []
  data[5].context_length = null
  data[6].expiration_date = '2000-01-01'
  data[7].pricing = { prompt: '0', completion: '0' }
  data[8].pricing.internal_reasoning = '0.001'
  data[9].pricing.request = {}
  data.push(data[10])
  const catalog = createCatalog({
    file: null,
    now: () => now,
    fetchImpl: async (url) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/models')
      return Response.json({ data })
    },
  })
  t.after(() => catalog.close())
  await catalog.refresh(true)
  assert.equal(catalog.quote(data[0].id).inputPrice, 1)
  assert.equal(catalog.quote(data[7].id).inputPrice, 0)
  for (const i of [1, 2, 3, 4, 5, 6, 8, 9, 10]) assert.equal(catalog.quote(data[i].id), undefined)
  now += 86400000
  assert.equal(catalog.quote(data[0].id), undefined)
})

test('parallel and collaboration preflight reject insufficient budgets before any call', async (t) => {
  const invoke = t.mock.fn(async () => 'done')
  const spec = { ...single, mode: 'parallel', steps: [paid, paid] }
  for (const options of [
    { limits: { calls: 1 } },
    { limits: { usd: 0.020399, outputTokens: 100 } },
    { team: { lead: 0, reviewer: 1 }, limits: { calls: 3 } },
    {
      team: { lead: 1, reviewer: 1, rounds: 1, blind: true },
      limits: { calls: 5 },
      steps: [paid, { ...paid, model: 'example/other' }],
    },
  ])
    await assert.rejects(
      execute(validate({ ...spec, ...options }), { invoke, quote, signal: signal(), emit: () => {} }),
      BudgetError,
    )
  assert.equal(invoke.mock.callCount(), 0)
  const events = []
  await execute(validate({ ...spec, limits: { usd: 0.0204, outputTokens: 100 } }), {
    invoke,
    quote,
    signal: signal(),
    emit: (e) => events.push(e),
  })
  assert.equal(invoke.mock.callCount(), 2)
  assert.deepEqual(
    events.filter((e) => e.status === 'running').map((e) => e.budget.calls),
    [1, 2],
  )
  assert.equal(events.at(-1).budget.reservedUsd, 0.0204)
})

test('live preflight accounts for the most expensive eligible speaker and reserves final review', () => {
  const spec = validate({
    ...single,
    mode: 'parallel',
    steps: [local, paid],
    team: { live: true, rounds: 3, lead: 0, reviewer: 0, callBudget: 5 },
    limits: { usd: 0.020399, outputTokens: 100 },
  })
  assert.throws(() => prepareTaskBudget(spec, { quote }), BudgetError)
  assert.doesNotThrow(() =>
    prepareTaskBudget({ ...spec, limits: { usd: 0.0204, outputTokens: 100 } }, { quote }),
  )
})

test('a capped paid reviewer leaves only local optional turns in the worst-case reservation', () => {
  const spec = validate({
    ...single,
    mode: 'parallel',
    steps: [local, paid],
    team: { live: true, rounds: 3, lead: 0, reviewer: 1, callBudget: 10 },
    limits: { usd: 0.0204, outputTokens: 100 },
  })
  const clients = { quote, apiLimits: () => ({ calls: 2 }) }
  const { preview } = prepareTaskBudget(spec, clients)
  assert.deepEqual(preview, { calls: 7, reservedUsd: 0.0204, unpricedCalls: 0 })
  assert.throws(() => prepareTaskBudget(spec, { quote, apiLimits: () => ({ calls: 3 }) }), BudgetError)
})

test('unexpected spending suppresses a paid optional check before it can displace the final review', async () => {
  const spec = validate({
    ...single,
    mode: 'parallel',
    steps: [local, paid],
    team: { auto: true, independent: true, live: true, rounds: 2, lead: 0, reviewer: 1, callBudget: 6 },
    limits: { usd: 0.0306, outputTokens: 100 },
  })
  const rows = []
  let paidCalls = 0
  await execute(spec, {
    signal: signal(),
    emit: (event) => (rows[event.index] = event),
    quote,
    async invoke({ provider, onCost, prompt }) {
      if (provider === 'ollama') return 'East.'
      assert.doesNotMatch(prompt, /Counterexample check/)
      if (++paidCalls === 1) onCost(0.012)
      return 'West.'
    },
  })
  assert.equal(paidCalls, 2)
  assert.equal(rows.at(-1).status, 'done')
  assert.equal(rows.at(-1).budget.calls, 3)
  assert.match(rows.at(-1).note, /Review reserved/)
})

test('live task limits shorten optional dialogue without consuming the reviewer or restored calls', async () => {
  const task = {
    ...single,
    mode: 'parallel',
    steps: [cli, { ...cli, model: 'other' }],
    team: { live: true, rounds: 3, lead: 0, reviewer: 1, callBudget: 10 },
  }
  assert.throws(() => validate({ ...task, limits: { calls: 3 } }), /at least 4/)
  const fresh = validate({ ...task, limits: { calls: 4 } })
  assert.equal(fresh.team.callBudget, 4)
  const resumeTeam = {
    tasks: ['first', 'second'],
    rows: [
      { index: 0, output: '1. first\n2. second' },
      { index: 1, sequence: 1, output: 'previous idea' },
      { index: 2, sequence: 2, output: 'another idea' },
    ],
    quiet: [{ index: 3, seenThrough: 2 }],
  }
  const resumed = validate({ ...task, limits: { calls: 1 }, resumeTeam })
  assert.equal(resumed.team.callBudget, 5)
  for (const spec of [fresh, resumed]) {
    const events = [],
      calls = []
    await execute(spec, {
      signal: signal(),
      emit: (e) => events.push(e),
      invoke: async ({ model }) => {
        calls.push(model)
        return 'discussion ' + model + ' ' + calls.length
      },
    })
    assert.equal(calls.length, spec.limits.calls)
    assert.equal(calls.at(-1), 'other')
    assert.equal(events.at(-1).final, true)
    assert.equal(events.at(-1).budget.calls, spec.limits.calls)
  }
})

test('resuming a team can cap remaining calls without reauthorizing a completed client', async () => {
  const task = {
    ...single,
    mode: 'parallel',
    steps: [cli, local],
    team: { lead: 0, reviewer: 1 },
    limits: { calls: 2, usd: 0, outputTokens: 100 },
    resumeTeam: {
      tasks: ['a', 'b'],
      rows: [
        { index: 0, output: '1. a\n2. b' },
        { index: 1, output: 'saved draft' },
      ],
    },
  }
  const spec = validate(task)
  const calls = [],
    events = []
  const budget = prepareTaskBudget(spec, {
    invoke: async ({ provider, outputLimit }) => {
      calls.push([provider, outputLimit])
      return 'done'
    },
  })
  assert.equal(budget.preview.calls, 2)
  await assert.rejects(budget.invoke(cli), /model changed/)
  await execute(spec, { budget, signal: signal(), emit: (e) => events.push(e) })
  assert.deepEqual(calls, [
    ['ollama', 100],
    ['ollama', 100],
  ])
  assert.equal(events.at(-1).final, true)
  assert.throws(() => validate({ ...task, team: { lead: 0, reviewer: 0 } }), /codex/)
  assert.throws(
    () => validate({ ...task, resumeTeam: { ...task.resumeTeam, reviewOnly: true } }),
    /checkpoint/,
  )
})

test('resumed live and blind budgets include any remaining possible speaker and the reviewer', () => {
  const base = {
    ...single,
    mode: 'parallel',
    steps: [cli, local],
    limits: { calls: 1, usd: 0 },
  }
  const live = {
    ...base,
    team: { lead: 0, reviewer: 1, rounds: 1, live: true, callBudget: 6 },
    resumeTeam: {
      tasks: ['a', 'b'],
      rows: [
        { index: 0, output: '1. a\n2. b' },
        { index: 1, sequence: 1, output: 'saved first' },
        { index: 2, sequence: 2, output: 'saved second' },
      ],
    },
  }
  // Preview runs before the server folds the new call limit into the live policy.
  assert.deepEqual(budgetSteps(live), [local])
  assert.deepEqual(budgetSteps({ ...live, limits: { calls: 2 } }), [cli, local])
  assert.equal(prepareTaskBudget(validate(live), {}).preview.calls, 1)
  assert.throws(() => validate({ ...live, limits: { calls: 2, usd: 0 } }), /codex/)
  const rows = [
    { index: 0, output: 'criteria' },
    { index: 1, alias: 'B', output: 'first' },
    { index: 2, alias: 'A', output: 'second' },
    { index: 3, output: 'first critique' },
    { index: 4, output: 'second critique' },
  ]
  const blind = {
    ...base,
    team: { lead: 0, reviewer: 1, rounds: 1, blind: true },
    resumeTeam: { rows },
  }
  assert.equal(prepareTaskBudget(validate(blind), {}).preview.calls, 1)
  assert.throws(
    () => validate({ ...blind, resumeTeam: { rows: rows.filter((r) => r.index !== 3) } }),
    /codex/,
  )
})

test('admission charges each concurrent attempt once, with no refund for failure or interruption', async (t) => {
  const pending = Promise.withResolvers()
  const invoke = t.mock.fn(() => pending.promise)
  const budget = createTaskBudget({
    steps: [paid],
    language: 'en',
    limits: { calls: 1, usd: 0.02 },
    invoke,
    quote,
  })
  const underway = budget.invoke(paid)
  await assert.rejects(budget.invoke(paid), BudgetError)
  pending.reject(Error('cancelled'))
  await assert.rejects(underway, /cancelled/)
  await assert.rejects(budget.invoke(paid), BudgetError)
  assert.equal(invoke.mock.callCount(), 1)
  assert.deepEqual(budget.summary(), { calls: 1, reservedUsd: 0.018192, unpricedCalls: 1 })
  await assert.rejects(budget.invoke({ ...paid, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(budget.summary().calls, 1)
})

test('price changes and partial quotes are rechecked immediately before dispatch, ignoring browser prices', async (t) => {
  let rate = quote(paid.model)
  const invoke = t.mock.fn()
  const budget = createTaskBudget({
    limits: { usd: 0.02 },
    steps: [{ ...paid, inputPrice: 0 }],
    quote: () => rate,
    invoke,
  })
  const preview = budget.preflight([{ index: 0, inputTokens: 1 }])
  assert.equal(preview.reservedUsd, 0.018192)
  assert.equal(budget.summary().calls, 0)
  for (const invalid of [
    { inputPrice: 100 },
    { context: null },
    { outputPrice: null },
    { model: 'other' },
    { outputLimit: 0 },
  ]) {
    rate = { ...quote(paid.model), ...invalid }
    await assert.rejects(
      budget.invoke({ ...paid, rate: quote(paid.model), maxPrice: { request: 10 } }),
      BudgetError,
    )
  }
  rate = undefined
  await assert.rejects(budget.invoke(paid), BudgetError)
  assert.equal(invoke.mock.callCount(), 0)
})

test('USD enforcement sends upstream caps, records billed cost separately and never trusts arbitrary metadata', async () => {
  const bodies = []
  const clients = createConnections({
    quote,
    fetchImpl: async (_, init) => {
      bodies.push(JSON.parse(init.body))
      const usage = {
        prompt_tokens: 104,
        completion_tokens: 23,
        cost: bodies.length === 1 ? 0.000123 : 'invalid',
      }
      const row = { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage }
      if (bodies.length === 3)
        return new Response(
          'data: ' +
            JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) +
            '\n\ndata: ' +
            JSON.stringify({ choices: [], usage: { ...usage, cost: 0.0004 } }) +
            '\n\ndata: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      return Response.json(row)
    },
  })
  await clients.connect({ provider: 'openrouter', apiKey: 'fake-private-key' })
  const budget = createTaskBudget({
    steps: [paid],
    limits: { outputTokens: 100, usd: 0.1 },
    invoke: clients.invoke,
    quote: clients.quote,
  })
  for (const extra of [{}, {}, { onDelta: () => {} }])
    assert.equal(await budget.invoke({ ...paid, prompt: 'task', signal: signal(), ...extra }), 'ok')
  for (const body of bodies) {
    assert.equal(body.max_tokens, 100)
    assert.deepEqual(body.provider, {
      require_parameters: true,
      allow_fallbacks: false,
      max_price: { prompt: 1, completion: 2, request: 0 },
    })
    assert.ok(!JSON.stringify(body).includes('fake-private-key'))
  }
  assert.equal(budget.summary().reportedUsd, 0.000123 + 0.0004)
  assert.equal(budget.summary().estimatedUsd, 0.00015)
  assert.equal(budget.summary().unpricedCalls, 0)
})

test('local Ollama enforces the output cap without changing non-relay response shape', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/tags'))
      return Response.json({ models: [{ name: local.model, capabilities: ['completion'] }] })
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    assert.equal(JSON.parse(init.body).options.num_predict, 73)
    return Response.json({ message: { content: 'result' }, done: true })
  })
  const budget = createTaskBudget({ steps: [local], limits: { usd: 0, outputTokens: 73 }, invoke: native })
  assert.equal(await budget.invoke({ ...local, prompt: 'task' }), 'result')
  assert.deepEqual(budget.summary(), { calls: 1, reservedUsd: 0, unpricedCalls: 0 })
})

test('resume charges only remaining relay steps and applies the lower of both caps', async () => {
  const spec = validate({
    ...single,
    mode: 'relay',
    steps: [cli, local],
    tokenLimit: 1024,
    limits: { calls: 1, outputTokens: 512, usd: 0 },
    resume: [{ text: 'partial' }],
  })
  const events = []
  await execute(spec, {
    invoke: async (step) => {
      assert.equal(step.provider, 'ollama')
      assert.equal(step.tokenLimit, 512)
      return { text: 'done', limited: false }
    },
    signal: signal(),
    emit: (e) => events.push(e),
  })
  assert.equal(events.at(-1).budget.calls, 1)
  assert.equal(events.at(-1).status, 'done')
})

test('dedicated endpoint rejects downgraded requests and rejects a bad plan before streaming', async (t) => {
  const invoke = t.mock.fn(async () => 'done')
  const server = createApp({ discover: async () => [], invoke, quote })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.emit('shutdown')
    server.close()
    server.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = { origin, 'x-local-client': '1', 'content-type': 'application/json' }
  const post = (body, path = '/api/budget-run') =>
    fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) })
  const state = await (await fetch(origin + '/api/clients', { headers })).json()
  assert.equal(state.budgetControls, true)
  assert.equal(state.workspacePreview, true)
  for (const action of ['preview', 'develop-v2']) {
    const res = await post({ action, language: 'en' }, '/api/workspace')
    assert.equal(res.status, action === 'preview' ? 200 : 400)
    assert.ok((await res.json()).error)
  }
  assert.equal((await post(single)).status, 400)
  assert.equal((await post({ ...single, limits: { calls: 1 } }, '/api/run')).status, 400)
  const preview = await post({ ...single, limits: { usd: 1 } }, '/api/budget-preview')
  assert.equal(preview.status, 200)
  assert.deepEqual((await preview.json()).budget, { calls: 1, reservedUsd: 0.018192, unpricedCalls: 0 })
  const blocked = await post({ ...single, limits: { usd: 0 } }, '/api/budget-preview')
  assert.equal(blocked.status, 200)
  assert.match((await blocked.json()).error, /limit/)
  const response = await post({
    ...single,
    limits: { usd: 0 },
    steps: [{ ...paid, inputPrice: 0, outputPrice: 0 }],
  })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /limit/)
  assert.equal(invoke.mock.callCount(), 0)
  const result = await post({ ...single, limits: { calls: 1 } })
  assert.equal(result.status, 200)
  assert.match(await result.text(), /"budget":\{"calls":1/)
  assert.equal(invoke.mock.callCount(), 1)
})
