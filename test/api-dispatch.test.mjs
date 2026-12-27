import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApiDispatch } from '../server/api-dispatch.mjs'
import { execute, validate } from '../server/engine.mjs'
import { prepareTaskBudget } from '../server/task-budget.mjs'
import { createBoardInvoker } from '../server/board-invoke.mjs'
import { createWorkspace } from '../server/workspace.mjs'
import { createConnections } from '../server/connections.mjs'
import { chooseModelWithReason } from '../shared/policy.mjs'
import { taskSnapshot } from '../shared/task-checkpoint.mjs'
import { teamCheckpoint } from '../shared/team-checkpoint.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }

const direct = { provider: 'anthropic', model: 'claude-a' }
const other = { provider: 'anthropic', model: 'claude-b' }
const cli = { provider: 'claude', model: 'claude-a' }
const local = { provider: 'ollama', model: 'qwen:8b' }
const assigned = JSON.stringify({
  tasks: [
    { id: 1, task: 'First' },
    { id: 2, task: 'Second' },
  ],
})
const signal = () => new AbortController().signal

function fixture(limits = {}) {
  const requests = []
  const totals = []
  const clients = {
    connectionRevision: () => 'original',
    apiLimits: () => limits,
    invoke: async () => 'Done',
  }
  async function run(details, used = 0) {
    const spec = validate({ mode: 'single', prompt: 'Explain.', steps: [direct], language: 'en', ...details })
    const apiDispatch = createApiDispatch(clients, {
      language: 'en',
      used: { anthropic: used },
      steps: spec.steps,
      onReserve: (_, n) => totals.push(n),
    })
    const invoke = (step) => {
      requests.push(step)
      return clients.invoke(step)
    }
    const rows = []
    const budget = prepareTaskBudget(spec, { ...clients, invoke }, apiDispatch)
    await execute(spec, {
      signal: signal(),
      invoke,
      budget,
      apiDispatch,
      resources: () => ({ cores: 4 }),
      executionDetails: true,
      streamAnswers: true,
      emit: (row) => (rows[row.index] = row),
    })
    return { spec, rows, preview: budget?.preview }
  }
  return { clients, run, requests, totals }
}

test('fixed and automatic choices exclude only the affected Claude API route while blocked', () => {
  const ok = { id: 'anthropic', status: 'configured' }
  const select = (client, policy = 'fixed', alternative = []) =>
    chooseModelWithReason({ ...direct, policy }, [{ ...direct, score: 90 }], [client, ...alternative], 'en')
      .step
  for (const block of [
    { retryAfter: Date.now() + 60_000 },
    { apiBlocked: true },
    { apiStatus: { paused: true } },
  ]) {
    const blocked = { ...ok, ...block }
    assert.throws(() => select(blocked), /Advanced settings/)
    assert.throws(() => select(blocked, 'smart'))
    assert.equal(select(blocked, 'smart', [{ id: 'claude', status: 'ready' }]).provider, 'claude')
  }
  assert.throws(
    () => select({ ...ok, apiBlocked: true, apiStatus: { reason: 'credentials' } }),
    /proxy credentials/,
  )
  assert.equal(select({ ...ok, retryAfter: Date.now() - 1 }).provider, direct.provider)
  assert.equal(select({ ...ok, limitedModels: [direct.model] }).provider, direct.provider)
})

test('every API enforces its own connection allowance and provider-specific output field', async (t) => {
  const providers = Object.keys(cloud)
  const requests = []
  const clients = createConnections({
    native: { discover: async () => [] },
    async transport(url, init, proxy, _, provider) {
      requests.push({ url, body: JSON.parse(init.body), proxy, provider })
      if (provider === 'openai')
        return Response.json({
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
        })
      if (provider === 'anthropic')
        return Response.json({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' })
      return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
    },
  })
  t.after(() => clients.clear())
  const steps = []
  for (const [index, provider] of providers.entries()) {
    const model = cloud[provider].models[0]
    await clients.connect({ provider, model, apiKey: 'test-' + provider + '-key' })
    await clients.configureApi(provider, {
      action: 'save',
      revision: clients.apiSettings(provider).settings.revision,
      settings: {
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 9000 + index,
        auth: false,
        autoRefresh: false,
        maxCalls: 1,
        maxOutput: 256 + index,
      },
    })
    steps.push({ provider, model }, { provider, model: 'second' })
  }
  assert.equal(requests.length, 0)
  const counts = {}
  const guard = createApiDispatch(clients, {
    language: 'en',
    steps,
    onReserve: (provider, used) => {
      counts[provider] = used
    },
  })
  const results = []
  const run = (steps) =>
    execute(validate({ language: 'en', mode: 'parallel', prompt: 'Test.', steps }), {
      apiDispatch: guard,
      signal: signal(),
      invoke: clients.invoke,
      executionDetails: true,
      emit: (event) => (results[event.index] = event),
    })
  await assert.rejects(run(steps), /Required 2, remaining 1/)
  assert.equal(requests.length, 0)
  assert.deepEqual(counts, {})
  await run(steps.filter((_, index) => index % 2 === 0))
  assert.equal(requests.length, providers.length)
  for (const [index, provider] of providers.entries()) {
    const { url, body, proxy } = requests.find((step) => step.provider === provider)
    assert.equal(url, cloud[provider].endpoint)
    assert.equal(proxy.port, 9000 + index)
    const fields = { openai: 'max_output_tokens', bedrock: 'max_completion_tokens' }
    assert.equal(body[fields[provider] ?? 'max_tokens'], 256 + index)
    assert.equal(counts[provider], 1)
    assert.equal(results[index].status, 'done', provider + ': ' + results[index].error)
    assert.throws(() => guard.reserve(provider, 256), /call limit/)
  }
  for (const id of ['codex', 'claude', 'openwebui', 'pangu', 'ollama', 'gemini']) {
    assert.equal(guard.reserve(id, 1024), 1024)
    assert.equal(counts[id], undefined)
  }
})

test('the OpenRouter dollar reservation uses the stricter connection output ceiling', async () => {
  const step = { provider: 'openrouter', model: 'vendor/name' }
  const spec = validate({ prompt: 'Test', mode: 'single', steps: [step], limits: { usd: 0.0103 } })
  const sent = []
  const budget = prepareTaskBudget(spec, {
    apiLimits: () => ({ outputTokens: 128 }),
    quote: (model) => ({ model, inputPrice: 1, outputPrice: 2, context: 10000, outputLimit: 1024 }),
    invoke: async (req) => sent.push(req),
  })
  assert.equal(budget.preview.reservedUsd, 0.010256)
  await budget.invoke({ ...step, signal: signal(), prompt: spec.prompt })
  assert.equal(sent[0].outputLimit, 128)
  assert.equal(budget.summary().reservedUsd, 0.010256)
})

test('concurrent admissions reserve once per actual Claude attempt, leaving Claude Code unaffected', async () => {
  const { run, totals, requests } = fixture({ calls: 1, outputTokens: 512 })
  for (const limits of [undefined, { calls: 3 }])
    await assert.rejects(
      run({ mode: 'parallel', steps: [direct, other, cli], limits }),
      /Required 2, remaining 1/,
    )
  assert.equal(requests.length, 0)
  const { rows } = await run({
    mode: 'parallel',
    steps: [direct, cli],
    limits: { calls: 3 },
  })
  assert.deepEqual(totals, [1])
  assert.deepEqual(
    requests.map((s) => [s.provider, s.outputLimit]),
    [
      ['anthropic', 512],
      ['claude', undefined],
    ],
  )
  assert.equal(rows[1].budget.calls, 2)
  assert.equal(rows[1].budget.unpricedCalls, 2)
})

test('auto reserves final review before a challenge, even without explicit task limits', async () => {
  const input = {
    mode: 'parallel',
    steps: [cli, direct],
    team: { lead: 0, reviewer: 1, auto: true, rounds: 2, live: true, independent: true, callBudget: 6 },
  }
  for (const limits of [undefined, { calls: 5 }]) {
    for (const calls of [1, 2, 3]) {
      const { run, requests, clients } = fixture({ calls, outputTokens: 300 })
      clients.invoke = async ({ provider, prompt }) =>
        prompt.includes('Counterexample check')
          ? '<concentus-pass/>'
          : provider === 'anthropic'
            ? 'North.'
            : 'East.'
      const task = { ...input, limits }
      if (calls === 1) {
        await assert.rejects(run(task), /Required 2, remaining 1/)
        assert.equal(requests.length, 0)
        continue
      }
      await assert.rejects(run(task, calls - 1), /Required 2, remaining 1/)
      assert.equal(requests.length, 0)
      const { rows, preview } = await run(task)
      if (limits) assert.equal(preview.calls, calls + 2)
      assert.equal(requests.length, calls + 1)
      assert.equal(requests.at(-1).provider, 'anthropic')
      assert.equal(requests.at(-1).outputLimit, 300)
      assert.equal(rows.at(-1).status, 'done')
      if (calls === 2) assert.match(rows.at(-1).note, /Review reserved/)
    }
  }
})

test('shared live speakers cannot spend the fixed opening, drafts or review slots', async () => {
  for (const live of [true, false]) {
    const task = {
      mode: 'parallel',
      steps: [direct, other],
      team: { lead: 0, reviewer: 1, rounds: 1, ...(live && { live, callBudget: 6 }) },
    }
    const { run, requests, clients } = fixture({ calls: 5 })
    clients.invoke = async ({ model }) => (requests.length === 1 ? assigned : model + requests.length)
    if (!live) {
      await assert.rejects(run(task), /Required 6, remaining 5/)
      assert.equal(requests.length, 0)
      continue
    }
    const { rows } = await run(task)
    assert.equal(requests.length, 5)
    assert.equal(rows.at(-1).status, 'done')
    assert.equal(
      rows.some((row) => row.status === 'error'),
      false,
    )
  }
})

test('supplemental output ceilings never raise a user limit or the direct default', async () => {
  const { requests, run } = fixture({ outputTokens: 16000 })
  await run({ limits: { outputTokens: 300 } })
  await run({})
  assert.deepEqual(
    requests.map((s) => s.outputLimit),
    [300, 8192],
  )
})

test('relay prompts, budget preview, and provider use the same ceiling and retain previous usage', async () => {
  const { run, totals, requests, clients } = fixture({ calls: 2, outputTokens: 400 })
  clients.invoke = async () => ({ text: 'first.', limited: true, outputTokens: 400 })
  await assert.rejects(
    run(
      {
        mode: 'relay',
        steps: [direct, other, direct],
        tokenLimit: 1024,
        resume: [{ text: 'start.' }],
        limits: { calls: 2, outputTokens: 700 },
      },
      1,
    ),
    /relay step 3/,
  )
  assert.equal(requests.length, 0)
  const { rows, preview } = await run(
    {
      mode: 'relay',
      steps: [direct, other],
      tokenLimit: 1024,
      resume: [{ text: 'start.' }],
      limits: { calls: 2, outputTokens: 700 },
    },
    1,
  )
  assert.deepEqual(preview.relayLimits, [400])
  assert.deepEqual(totals, [2])
  assert.equal(requests.length, 1)
  assert.match(requests[0].prompt, /400 tokens.*340 tokens/)
  assert.equal(requests[0].tokenLimit, 400)
  assert.equal(requests[0].outputLimit, 400)
  assert.equal(rows[1].effectiveTokenLimit, 400)
  assert.equal(rows[1].budget.calls, 1)
  assert.equal(rows[1].exhausted, true)
})

test('a paused or replaced connection blocks a queued review before reserving calls', async () => {
  for (const change of ['paused', 'replaced']) {
    const { run, totals, requests, clients } = fixture()
    clients.invoke = async ({ provider }) => {
      if (provider === 'anthropic') return 'Draft'
      if (requests.length === 1) return assigned
      await Promise.resolve()
      if (change === 'paused')
        clients.apiLimits = () => {
          throw Error('Paused')
        }
      else clients.connectionRevision = () => 'replacement'
      return 'Second draft'
    }
    const { rows } = await run({
      mode: 'parallel',
      steps: [local, direct],
      team: { lead: 0, reviewer: 1 },
    })
    assert.equal(requests.length, 3)
    assert.deepEqual(totals, [1])
    assert.equal(rows.at(-1).attempted, false)
    assert.match(rows.at(-1).error, change === 'paused' ? /Paused/ : /connection changed/)
  }
})

test('interrupted stream keeps visible output locally and blocks dependent calls including other reviewers', async () => {
  const { run, totals, requests, clients } = fixture({ calls: 3 })
  clients.invoke = async ({ provider, onDelta }) => {
    if (provider === 'anthropic') {
      onDelta('A partial')
      onDelta(' draft')
      throw Error('Stream interrupted')
    }
    return requests.length === 1 ? assigned : 'Other draft'
  }
  const { rows, spec } = await run({
    mode: 'parallel',
    steps: [local, direct],
    team: { lead: 0, reviewer: 0, live: true, independent: true, rounds: 1, callBudget: 4 },
  })
  assert.equal(requests.length, 3)
  assert.deepEqual(totals, [1])
  assert.equal(rows[2].status, 'error')
  assert.equal(rows[2].output, 'A partial draft')
  assert.equal(rows[2].attempted, true)
  assert.equal(rows.at(-1).attempted, false)
  const saved = taskSnapshot({ ...spec, results: rows })
  assert.equal(saved.interrupted, true)
  assert.equal(saved.results[2].output, 'A partial draft')
  const checkpoint = teamCheckpoint(saved)
  assert.ok(checkpoint)
  assert.doesNotMatch(JSON.stringify(checkpoint), /A partial/)
})

test('board model IDs share one allowance across fresh turn budgets and withdraw unsent calls', async () => {
  const requests = []
  let withdrawn = 0
  const invoker = createBoardInvoker({
    language: 'en',
    calls: 4,
    members: [direct, other],
    clients: {
      apiLimits: () => ({ calls: 1, outputTokens: 128 }),
      invoke: async (req) => {
        requests.push(req)
        return '{"silent":true}'
      },
    },
  })
  const turn = (member) =>
    invoker.invoke({
      member,
      messages: [{ id: 1, from: 'user', to: '*', text: 'Question' }],
      read: 0,
      signal: signal(),
      onCharge() {},
      onStart() {},
      onWithdraw() {
        withdrawn++
      },
    })
  await turn(direct)
  await assert.rejects(turn(other), /call limit/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].outputLimit, 128)
  assert.equal(withdrawn, 1)
  assert.equal(invoker.receipts().unknown, 1)
})

test('approved and legacy workspaces use the same task cap for planning and implementation', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-admit-')))
  await writeFile(join(root, 'readme.txt'), 'Read this')
  const sent = []
  const clients = {
    discover: async () => [{ id: 'anthropic', status: 'ready', verifiedModels: [direct.model, other.model] }],
    apiLimits: () => ({ calls: 1, outputTokens: 900 }),
    invoke: async (request) => {
      sent.push(request)
      return assigned
    },
  }
  const workspace = createWorkspace(clients)
  t.after(async () => {
    workspace.close()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const { id } = await workspace.handle({ action: 'open', language: 'en', path: root }, signal())
  const body = {
    id,
    language: 'en',
    paths: ['readme.txt'],
    mode: 'read',
    prompt: 'Inspect',
    steps: [direct, other],
    team: { lead: 0, reviewer: 1 },
  }
  const context = { mode: 'all' }
  for (const req of [
    { action: 'preview', context },
    { action: 'develop' },
    { action: 'develop-v2', context, stamp: 'stale' },
  ]) {
    await assert.rejects(workspace.handle({ ...body, ...req }, signal()), /call limit/)
    assert.equal(sent.length, 0)
  }
  clients.apiLimits = () => ({ calls: 4, outputTokens: 900 })
  const { stamp } = await workspace.handle({ ...body, action: 'preview', context }, signal())
  clients.apiLimits = () => ({ calls: 3, outputTokens: 900 })
  await assert.rejects(
    workspace.handle({ ...body, action: 'develop-v2', context, stamp }, signal()),
    /call limit.*4.*3/,
  )
  assert.equal(sent.length, 0)
  clients.apiLimits = () => ({ calls: 4, outputTokens: 900 })
  await workspace.handle({ ...body, action: 'develop-v2', context, stamp }, signal())
  assert.equal(sent.length, 4)
  assert.ok(sent.every((request) => request.outputLimit === 900))
})
