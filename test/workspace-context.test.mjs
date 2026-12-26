import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareWorkspace, runModels } from '../server/workspace-team.mjs'
import { normalizeContext } from '../shared/context-plan.mjs'
import { createTimings } from '../server/workspace-routing.mjs'
import { BudgetError } from '../shared/budget-controls.mjs'

const steps = [
  { provider: 'codex', model: 'coder' },
  { provider: 'ollama', model: 'qwen:1b' },
  { provider: 'claude', model: 'reviewer' },
]
const files = [
  { path: 'src/cart.ts', content: "import { round } from './price'\nexport const total = n => round(n)" },
  { path: 'src/price.ts', content: 'export const round = Math.round' },
  { path: 'test/cart.test.ts', content: "import { total } from '../src/cart'\nassert.equal(total(1), 1)" },
  { path: 'README.md', content: 'Guide to the test project' },
]
const base = {
  steps,
  speed: 'balanced',
  mode: 'review',
  prompt:
    'Member #1: Implement src/cart.ts. Member #2: Add tests. Member #3: Update README.md and src/price.ts.',
  paths: files.map((f) => f.path),
  language: 'en',
  context: { mode: 'smart' },
  team: { lead: 0, reviewer: 2 },
}
function harness(body, input = files) {
  const calls = []
  const clients = {
    discover: async () =>
      body.steps.map(({ provider, model }) => ({
        id: provider,
        status: 'ready',
        verifiedModels: [model],
        models: [model],
      })),
    async invoke({ provider, model, prompt }) {
      const data = JSON.parse(prompt.split('\n').at(-1))
      const phase = data.members
        ? 'plan'
        : data.target
          ? 'peer'
          : data.contributions
            ? 'review'
            : body.team
              ? 'develop'
              : 'single'
      const index = body.steps.findIndex((s) => s.provider === provider && s.model === model)
      calls.push({ phase, index, paths: data.selectedFiles.map((f) => f.path), prompt })
      if (phase === 'plan')
        return JSON.stringify({ tasks: data.members.map((id) => ({ id, task: 'Member ' + id })) })
      return phase + ' ' + index
    },
  }
  return {
    calls,
    execute: (prepared, timings) =>
      runModels(clients, body, input, new AbortController().signal, undefined, undefined, timings, prepared),
  }
}

test('each speed uses previewed files and only the confirmed model calls', async () => {
  for (const speed of ['fast', 'balanced', 'deep']) {
    const body = { ...base, speed }
    const timings = createTimings()
    const prepared = prepareWorkspace(body, files, timings)
    const { context, calls } = prepared
    assert.deepEqual(context.paths, base.paths)
    assert.equal(calls.length, { fast: 3, balanced: 5, deep: 8 }[speed])
    assert.equal(calls.at(-1).phase, 'review')
    assert.deepEqual(calls.at(-1).paths, base.paths)
    assert.ok(context.members[0].workPaths.includes('src/cart.ts'))
    assert.ok(context.members[1].workPaths.includes('test/cart.test.ts'))
    assert.equal(context.members[0].workPaths.includes('src/price.ts'), speed !== 'fast')
    assert.ok(!context.members[0].workPaths.includes('README.md'))
    assert.ok(context.members.every((m) => m.inputTokens > 0))
    assert.doesNotMatch(
      JSON.stringify({ calls, context }),
      /Math.round|assert.equal|Guide to the test|Member #/,
    )
    const service = harness(body)
    timings.record(steps[0], 999999)
    await service.execute(prepared, timings)
    assert.equal(service.calls.length, calls.length)
    for (const actual of service.calls) {
      const projected = calls.find((c) => c.phase === actual.phase && c.index === actual.index)
      assert.deepEqual(actual.paths, projected.paths)
      assert.equal(projected.provider, steps[actual.index].provider)
      assert.ok(projected.inputTokens >= 1)
    }
  }
})

test('the smart planner never receives other members’ private path metadata', async () => {
  const path = 'customer-private-name/spec.ts'
  const input = [...files, { path, content: 'non-shared sample' }]
  const body = {
    ...base,
    speed: 'deep',
    prompt: 'Review this implementation',
    paths: input.map((f) => f.path),
    context: { mode: 'smart', assignments: { [path]: [1] } },
  }
  const service = harness(body, input)
  await service.execute()
  const plan = service.calls.find((c) => c.phase === 'plan')
  assert.ok(!plan.paths.includes(path))
  assert.doesNotMatch(plan.prompt, /customer-private-name|non-shared sample/)
  assert.ok(service.calls.find((c) => c.phase === 'develop' && c.index === 1).paths.includes(path))
})

test('user overrides take priority over inferred roles and dependencies across all phases', async () => {
  const body = {
    ...base,
    speed: 'deep',
    context: { mode: 'smart', assignments: { 'src/price.ts': [1], 'README.md': [] } },
  }
  const service = harness(body)
  await service.execute()
  for (const call of service.calls) {
    assert.equal(call.paths.includes('src/price.ts'), call.index === 1 || call.phase === 'review')
    assert.equal(call.paths.includes('README.md'), call.phase === 'review')
  }
  for (const context of [undefined, { mode: 'all' }]) {
    const legacy = harness({ ...body, context })
    await legacy.execute()
    assert.ok(legacy.calls.every((c) => c.paths.length === files.length))
  }
})

test('local-only inputs reject any remote team before planning, even with manual scopes', async () => {
  for (const speed of ['fast', 'balanced', 'deep']) {
    for (const mode of ['all', 'smart']) {
      for (const selected of [steps, [steps[1], { provider: 'ollama', model: 'rogue:cloud' }]]) {
        const body = {
          ...base,
          speed,
          steps: selected,
          team: { lead: 1, reviewer: 1 },
          context: { mode, localOnly: ['src/cart.ts'] },
        }
        const service = harness(body)
        await assert.rejects(service.execute(), /Ollama/)
        assert.equal(service.calls.length, 0)
      }
    }
  }
  const local = {
    ...base,
    steps: steps.map((_, i) => ({ provider: 'ollama', model: 'local-' + i })),
    speed: 'deep',
    context: { mode: 'smart', localOnly: ['src/cart.ts'] },
  }
  const service = harness(local)
  await service.execute()
  assert.equal(service.calls.length, 8)
})

test('excluded files never enter shared plans, prompts, contributions or review', async () => {
  const body = {
    ...base,
    prompt: 'Fix total',
    speed: 'deep',
    context: { mode: 'all', localOnly: ['README.md'], excluded: ['README.md'] },
  }
  const prepared = prepareWorkspace(body, files)
  const service = harness(body)
  await service.execute(prepared)
  assert.doesNotMatch(JSON.stringify(service.calls), /README\.md|Guide to the test/)
  assert.deepEqual(prepared.context.paths, body.paths.slice(0, -1))
  const viaPrompt = harness({ ...body, prompt: 'Summarize README.md' })
  await assert.rejects(viaPrompt.execute(), /Ollama/)
  assert.equal(viaPrompt.calls.length, 0)
})

test('invalid preflight, stale file names, duplicate model selections and malformed overrides fail closed', async () => {
  for (const change of [
    { paths: ['../x.ts'] },
    { paths: [...base.paths, 'other.ts'] },
    { steps: [steps[0], steps[0], steps[2]] },
    { steps: [{ provider: 'unknown', model: 'x' }], team: undefined },
    { team: { lead: 8, reviewer: 1 } },
    ...[
      null,
      { mode: 'manual' },
      { mode: 'smart', localOnly: 'x' },
      { mode: 'smart', excluded: ['ghost'] },
      { mode: 'smart', assignments: { 'src/cart.ts': [0, 0] } },
      { mode: 'smart', assignments: { 'src/cart.ts': [3] } },
      { mode: 'smart', assignments: { 'foo.ts': [0] } },
      { mode: 'smart', assignments: { 'src/cart.ts': [null] } },
    ].map((context) => ({ context })),
  ]) {
    const body = { ...base, ...change }
    assert.throws(() => prepareWorkspace(body, files))
    const service = harness(body)
    await assert.rejects(service.execute())
    assert.equal(service.calls.length, 0)
  }
})

test('recipient overrides follow model identity, not the slot number, and local flags survive exclusions', () => {
  const selected = ['src/cart.ts']
  const options = {
    mode: 'smart',
    localOnly: selected,
    excluded: selected,
    assignments: { 'src/cart.ts': [1] },
    memberKeys: steps.map((s) => s.provider + '|' + s.model),
  }
  const removed = normalizeContext(options, selected, [steps[2], steps[0]])
  assert.deepEqual(removed.localOnly, selected)
  assert.deepEqual(removed.excluded, selected)
  const active = normalizeContext({ ...options, excluded: [] }, selected, [steps[1], steps[2]])
  assert.deepEqual(active.assignments['src/cart.ts'], [0])
  assert.deepEqual(
    normalizeContext({ ...options, excluded: [] }, selected, [steps[0]]).assignments['src/cart.ts'],
    [],
  )
  assert.deepEqual(options.localOnly, selected)
})

test('single-model read has one final reader, but never bypasses local-only flags', async () => {
  const context = { mode: 'smart', assignments: { 'src/cart.ts': [] }, localOnly: ['src/cart.ts'] }
  const body = { ...base, mode: 'read', team: undefined, steps: [steps[1]], context }
  for (const step of [
    steps[0],
    { provider: 'ollama', model: 'qwen:cloud-beta' },
    { provider: 'ollama', model: 'cloud-xx:8b' },
  ]) {
    const remote = harness({ ...body, steps: [step] })
    await assert.rejects(remote.execute(), /Ollama/)
    assert.deepEqual(remote.calls, [])
  }
  const local = harness(body)
  await local.execute()
  assert.equal(local.calls.length, 1)
  assert.deepEqual(local.calls[0].paths, base.paths)
})

test('a refreshed timing sample can only change queue order after the preview', () => {
  const timings = createTimings()
  const body = { ...base, prompt: 'Fix the cart and update its tests.' }
  const before = prepareWorkspace(body, files, timings)
  timings.record(steps[1], 200000)
  const after = prepareWorkspace(body, files, timings)
  assert.notDeepEqual(before.route.order, after.route.order)
  assert.deepEqual(before.route.tasks, after.route.tasks)
  assert.deepEqual(before.context, after.context)
  assert.deepEqual(before.calls, after.calls)
})

test('an interrupted budget reservation preserves its actionable reason', async () => {
  const error = new BudgetError('Price no longer available')
  const clients = {
    discover: async () => [{ id: 'codex', status: 'ready', verifiedModels: ['coder'] }],
    invoke: async () => {
      throw error
    },
  }
  await assert.rejects(
    runModels(clients, { ...base, steps: [steps[0]], team: undefined }, files, new AbortController().signal),
    (e) => e === error,
  )
})
