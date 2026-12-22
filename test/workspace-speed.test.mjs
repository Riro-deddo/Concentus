import assert from 'node:assert/strict'
import test from 'node:test'
import { workspacePolicy } from '../shared/workspace-speed.mjs'
import { createTimings, routeWork } from '../server/workspace-routing.mjs'
import { runModels } from '../server/workspace-team.mjs'

const steps = [
  { provider: 'codex', model: 'verified' },
  { provider: 'ollama', model: 'qwen:1.5b' },
]
const files = [{ path: 'add.mjs', content: 'export const add = (a, b) => a - b' }]
const base = {
  steps,
  team: { lead: 1, reviewer: 0 },
  language: 'en',
  mode: 'review',
  paths: ['add.mjs'],
  prompt: 'Member #1: Fix the operator.\nMember #2: Test zero.',
}
const discover = async () =>
  steps.map(({ provider, model }) => ({
    id: provider,
    status: 'ready',
    verifiedModels: [model],
  }))
const plan = JSON.stringify({
  tasks: [
    { id: 1, task: 'Fix the operator.' },
    { id: 2, task: 'Test zero.' },
  ],
})
const proposal = JSON.stringify({
  summary: 'Use addition',
  files: [{ path: 'add.mjs', edits: [{ find: 'a - b', replace: 'a + b' }] }],
})

test('call estimates cover solo tasks, large teams and the boundaries for balanced planning', () => {
  const estimate = (options) => workspacePolicy({ ...base, speed: 'balanced', ...options })
  for (const speed of ['fast', 'balanced', 'deep']) {
    assert.deepEqual(estimate({ speed, steps: steps.slice(0, 1) }), {
      calls: 1,
      localPlan: false,
      peerReview: false,
    })
  }
  for (const [speed, calls] of [
    ['fast', 10],
    ['balanced', 11],
    ['deep', 22],
  ]) {
    assert.equal(estimate({ speed, steps: Array(10) }).calls, calls)
  }
  assert.equal(estimate({ paths: Array(3), prompt: 'x'.repeat(1600) }).calls, 3)
  for (const change of [
    { paths: Array(4) },
    { prompt: 'x'.repeat(1601) },
    { prompt: 'Security audit' },
    { prompt: '跨模块重构' },
  ]) {
    assert.deepEqual(estimate(change), { calls: 4, localPlan: false, peerReview: false })
    assert.equal(estimate({ ...change, speed: 'fast' }).calls, 2)
  }
})

test('latency history changes scheduling but never overrides explicit assignments or leaks between models', () => {
  const timings = createTimings()
  const task = { ...base, prompt: 'Fix the operator', team: { lead: 0, reviewer: 1 } }
  assert.match(routeWork(task, steps, timings).tasks[0], /implement/i)
  timings.record(steps[0], 120000)
  timings.record(steps[1], 1000)
  assert.equal(timings.get({ ...steps[0], model: 'other' }), undefined)
  assert.equal(timings.get({ ...steps[0], provider: 'other' }), undefined)
  const routed = routeWork(task, steps, timings)
  assert.deepEqual(routed.order, [0, 1])
  assert.match(routed.tasks[1], /implement/i)
  assert.deepEqual(routeWork(base, steps, timings).tasks, ['Fix the operator.', 'Test zero.'])
  const explicit = { ...task, prompt: '成员 #2：实现修复。最后给出总结。', language: 'zh' }
  const { tasks } = routeWork(explicit, steps, timings)
  assert.match(tasks[0], /测试/)
  assert.equal(tasks[1], '实现修复')
  assert.match(routeWork({ ...task, mode: 'read' }, steps, timings).tasks[1], /root cause/i)
})

test('partial assignments respect numbered roles and ignore examples inside fenced code', () => {
  const prompt =
    'Member #1: Implement the change. Member #2: Add tests.\n```txt\nMember #3: example only\n```'
  const team = [...steps, { provider: 'codex', model: 'another' }]
  const { tasks } = routeWork({ ...base, prompt }, team, createTimings())
  assert.equal(tasks[0], 'Implement the change.')
  assert.equal(tasks[1], 'Add tests.')
  assert.match(tasks[2], /interfaces/)
})

for (const [speed, prompt, phases] of [
  ['fast', base.prompt, ['develop', 'review']],
  ['balanced', base.prompt, ['develop', 'develop', 'review']],
  ['balanced', 'Cross-module migration', ['plan', 'develop', 'develop', 'review']],
  ['deep', base.prompt, ['plan', 'develop', 'develop', 'peer', 'peer', 'review']],
]) {
  test(
    speed + ' executes the advertised ' + phases.length + ' calls with the selected reviewer',
    async () => {
      const body = { ...base, speed, prompt }
      const calls = []
      const timings = createTimings()
      timings.record(steps[1], 15000)
      const clients = {
        discover,
        async invoke({ provider, prompt, onUsage }) {
          const data = JSON.parse(prompt.split('\n').at(-1))
          const phase = data.members
            ? 'plan'
            : data.target
              ? 'peer'
              : data.contributions
                ? 'review'
                : 'develop'
          calls.push({ provider, data, phase })
          onUsage({ inputTokens: 5, outputTokens: 2 })
          if (phase === 'plan') return plan
          if (phase === 'review') return proposal
          return phase + ' by ' + provider
        },
      }
      const result = await runModels(
        clients,
        body,
        files,
        new AbortController().signal,
        undefined,
        () => ({ freeBytes: 1 }),
        timings,
      )
      assert.equal(workspacePolicy(body).calls, calls.length)
      assert.deepEqual(
        calls.map((c) => c.phase),
        phases,
      )
      assert.deepEqual(result.usage, { inputTokens: calls.length * 5, outputTokens: calls.length * 2 })
      assert.equal(result.text, proposal)
      assert.equal(result.reports[0].phase, 'plan')
      assert.equal(!!result.reports[0].local, !phases.includes('plan'))
      if (phases.includes('plan')) {
        assert.equal(calls[0].provider, 'ollama')
        assert.deepEqual(calls[0].data.members, [1, 2])
      }
      const developers = calls.filter((c) => c.phase === 'develop')
      assert.equal(developers[0].provider, 'ollama')
      assert.equal(developers[0].data.assignment, 'Test zero.')
      const review = calls.at(-1)
      assert.equal(review.provider, 'codex')
      assert.equal(review.data.task, prompt)
      assert.deepEqual(review.data.selectedFiles, files)
      assert.deepEqual(
        review.data.contributions.map((c) => c.id),
        speed === 'fast' ? [2] : [1, 2],
      )
      if (speed === 'fast') assert.equal(review.data.ownAssignment, 'Fix the operator.')
      if (speed === 'deep') {
        for (const { data, provider } of calls.filter((c) => c.phase === 'peer')) {
          const other = provider === 'codex' ? 'ollama' : 'codex'
          assert.equal(data.target.contribution, 'develop by ' + other)
          const feedback = review.data.peerReviews.find((entry) => entry.id === data.member)
          assert.equal(feedback.target, data.target.id)
          assert.equal(feedback.feedback, 'peer by ' + provider)
        }
      }
    },
  )
}

test(
  'streamed previews and advisory counts arrive before a slower member, with no duplicate fallback',
  { timeout: 5000 },
  async () => {
    const events = []
    const release = Promise.withResolvers()
    const checked = Promise.withResolvers()
    const invalid = ['```js', 'export const n = ;', '```'].join('\n')
    let review
    const clients = {
      discover,
      async invoke({ provider, prompt, onDelta }) {
        const data = JSON.parse(prompt.split('\n').at(-1))
        if (data.contributions) {
          review = data
          return proposal
        }
        if (provider === 'codex') {
          await release.promise
          return 'Finished CLI reply'
        }
        onDelta(invalid.slice(0, 3))
        onDelta(invalid.slice(3))
        return invalid
      },
    }
    function emit(event) {
      events.push(event)
      if (event.phase === 'develop' && event.index === 1 && event.status === 'done') checked.resolve(event)
    }
    const stream = runModels(
      clients,
      { ...base, speed: 'balanced', stream: true },
      files,
      new AbortController().signal,
      emit,
      () => ({ cores: 2 }),
    )
    const preview = (index) =>
      events
        .filter((e) => e.phase === 'develop' && e.index === index)
        .map((e) => e.delta)
        .join('')
    try {
      const early = await checked.promise
      assert.equal(early.checks, 1)
      assert.equal(preview(1), invalid)
      assert.equal(preview(0), '')
      assert.equal(review, undefined)
    } finally {
      release.resolve()
    }
    const { reports, usage } = await stream
    assert.equal(preview(0), 'Finished CLI reply')
    assert.equal(reports[2].checks, 1)
    assert.match(review.contributions[1].notes[0], /syntax/)
    assert.ok(reports.every((r) => Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0))
    assert.equal(usage, undefined)
  },
)

test('single-model preview caps do not truncate the final response', async () => {
  const full = 'x'.repeat(20000)
  const events = []
  const clients = {
    discover,
    async invoke({ onDelta }) {
      onDelta(full)
      return full
    },
  }
  const task = {
    ...base,
    team: undefined,
    steps: steps.slice(0, 1),
    mode: 'read',
    stream: true,
    speed: 'deep',
  }
  const { text, reports } = await runModels(clients, task, files, new AbortController().signal, (e) =>
    events.push(e),
  )
  assert.equal(events.map((e) => e.delta).join('').length, 16384)
  assert.deepEqual(
    reports.map((r) => r.phase),
    ['single'],
  )
  assert.equal(text, full)
})
