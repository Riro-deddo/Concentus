import test from 'node:test'
import assert from 'node:assert/strict'
import { hideRecent, recentCombinations } from '../shared/recent-combinations.mjs'
import { restoreFlow } from '../shared/saved-flows.mjs'

const providers = { codex: {}, agy: {}, kimiWeb: {} }
const routes = [
  { provider: 'codex', model: 'a' },
  { provider: 'agy', model: 'b' },
]
const results = (...states) => states.map((status) => ({ status, output: 'private answer' }))
const run = (time, overrides) => ({
  id: String(time),
  time,
  mode: 'parallel',
  demo: false,
  prompt: 'private prompt',
  steps: routes,
  results: results('done', 'done'),
  ...overrides,
})
const team = (time, lead, reviewer) =>
  run(time, {
    team: { lead, reviewer },
    results: results('done', 'done', 'error', 'done'),
  })
const discussion = (time, rounds) =>
  run(time, {
    team: { lead: 1, reviewer: 0, rounds },
    results: results(...Array(2 + routes.length * (rounds + 1)).fill('done')),
  })
const relay = (time, tokenLimit) =>
  run(time, {
    mode: 'relay',
    tokenLimit,
    results: results('done', 'skipped'),
  })

test('recent combinations contain only resolved routes and never carry task or account data', () => {
  const record = {
    ...team(2, 1, 0),
    account: 'private',
    steps: routes.map((s) => ({
      ...s,
      instruction: 'private instruction',
      policy: 'value',
      budget: 2,
      key: 'private key',
    })),
  }
  const [flow] = recentCombinations([record], providers)
  assert.deepEqual(flow, {
    id: 'recent:2',
    updatedAt: 2,
    name: '并行协作',
    mode: 'parallel',
    steps: routes,
    prompt: '',
    demo: false,
    lead: 1,
    reviewer: 0,
  })
  const draft = restoreFlow(flow)
  assert.equal(draft.lead, draft.selected[1])
  assert.equal(draft.reviewer, draft.selected[0])
  assert.equal(draft.prompt, '')
  assert.deepEqual(
    draft.slots.map((s) => s.instruction),
    ['', ''],
  )
  assert.notEqual(flow.steps[0], record.steps[0])
})

test('recent keeps the newest exact configuration while distinguishing order, channel, roles, mode and budget', () => {
  const history = [
    run(1),
    team(2, 0, 0),
    team(3, 1, 0),
    team(4, 1, 1),
    relay(5, 512),
    relay(6, 4096),
    run(7, { steps: [...routes].reverse() }),
    run(8, { steps: [{ provider: 'agy', model: 'a' }, routes[1]] }),
    run(9, { prompt: 'new topic', results: results('error', 'done') }),
    team(10, 1, 0),
    relay(11, 512),
  ]
  const flows = recentCombinations(history, providers)
  assert.deepEqual(
    flows.map((f) => f.updatedAt),
    [11, 10, 9, 8, 7, 6, 4, 2],
  )
  assert.equal(flows[0].name, '模型接力')
  assert.equal(flows[0].tokenLimit, 512)
  assert.equal(flows[0].steps.length, 2)
  assert.equal(flows[2].name, '并行对比')
  assert.equal(flows[2].compare, true)
  assert.equal(flows[4].steps[0].provider, 'agy')
  assert.equal(flows[6].reviewer, flows[6].lead)
  assert.equal(history[0].time, 1)
})

test('live reply limits and round-based combinations are distinct in recents', () => {
  const live = discussion(2, 2)
  live.team.live = true
  const flows = recentCombinations([discussion(1, 2), live], providers)
  assert.deepEqual(
    flows.map((f) => restoreFlow(f).live),
    [true, false],
  )
})

test('recent combinations distinguish discussion settings, treating old runs as zero rounds', () => {
  const history = [team(1, 1, 0), discussion(2, 0), discussion(3, 2), discussion(4, 3), discussion(5, 2)]
  const flows = recentCombinations(history, providers)
  assert.deepEqual(
    flows.map((f) => [f.updatedAt, restoreFlow(f).rounds]),
    [
      [5, 2],
      [4, 3],
      [2, 0],
    ],
  )
  assert.doesNotMatch(JSON.stringify(flows), /private/)
  const kept = hideRecent(history, providers, flows[0])
  assert.deepEqual(
    recentCombinations(kept, providers).map((f) => f.updatedAt),
    [4, 2],
  )
  assert.ok(hideRecent(history, providers, flows[2])[0].hiddenFromRecent)
})

test('ignore invalid discussion counts, inconsistent result lengths and empty exchanges', () => {
  const one = discussion(1, 1)
  const invalid = [
    discussion(2, 4),
    discussion(3, 0.5),
    { ...one, team: { ...one.team, rounds: 2 } },
    { ...one, results: results('done', 'error', 'error', 'skipped', 'skipped', 'done') },
  ]
  assert.deepEqual(recentCombinations(invalid, providers), [])
})

test('only used multi-model routes with completed participant work count', () => {
  assert.deepEqual(
    recentCombinations(
      [
        run(1, { demo: true }),
        run(2, { mode: 'single', steps: routes.slice(0, 1), results: results('done') }),
        relay(3, undefined),
        run(4, { results: results('error', 'stopped') }),
        run(5, { results: results('skipped', 'skipped') }),
        { ...team(6, 0, 1), results: results('done', 'error', 'stopped', 'done') },
      ],
      providers,
    ),
    [],
  )
  const [manual] = recentCombinations(
    [
      run(7, {
        steps: [
          { provider: 'kimiWeb', model: '' },
          { provider: 'codex', model: '' },
        ],
      }),
    ],
    providers,
  )
  assert.equal(manual.steps[0].model, '')
  assert.equal(manual.steps[1].model, '')
})

test('damaged records are ignored without hiding valid combinations or exposing duplicate IDs', () => {
  const invalid = [
    null,
    {},
    run(1, { id: '' }),
    run(1, { time: NaN }),
    run(1, { mode: 'bad' }),
    run(1, { demo: 'false' }),
    run(1, { steps: [null, routes[1]] }),
    run(1, { steps: [{ provider: 'toString', model: 'a' }, routes[1]] }),
    run(1, { steps: [{ provider: 'codex', model: 'bad id' }, routes[1]] }),
    run(1, { results: [null, { status: 'done' }] }),
    run(1, { results: results('done') }),
    run(1, { team: {} }),
    team(1, -1, 0),
    team(1, 0, 2),
    relay(1, 0),
    relay(1, 32769),
    run(1, { tokenLimit: 4096 }),
    { ...team(1, 0, 0), mode: 'relay', tokenLimit: 4096 },
  ]
  assert.deepEqual(recentCombinations(invalid, providers), [])
  assert.deepEqual(recentCombinations(null, providers), [])
  const choices = recentCombinations([...invalid, run(2), { ...relay(3, 512), id: '2' }], providers)
  assert.equal(choices.length, 1)
  assert.equal(choices[0].tokenLimit, 512)
})

test('recent discussions preserve the call cap and separate otherwise identical configurations', () => {
  function live(time, callBudget) {
    const record = discussion(time, 2)
    record.team = { ...record.team, live: true, callBudget }
    return record
  }
  const flows = recentCombinations([live(1, 4), live(2, 7), live(3, 4), live(4, 3)], providers)
  assert.deepEqual(
    flows.map((f) => [f.updatedAt, restoreFlow(f).callBudget]),
    [
      [3, 4],
      [2, 7],
    ],
  )
})

test('ten distinct combinations are retained after deduplication, not ten tasks', () => {
  const history = Array.from({ length: 16 }, (_, i) => relay(i, 512 + i))
  history.push(relay(16, 527), relay(17, 527))
  const recent = recentCombinations(history, providers)
  assert.deepEqual(
    recent.map((f) => f.updatedAt),
    [17, 14, 13, 12, 11, 10, 9, 8, 7, 6],
  )
})

test('removing a recent combination keeps tasks intact, hides older duplicates and allows future uses', () => {
  const history = [team(1, 1, 0), team(2, 1, 1), run(3), team(4, 1, 0)]
  const original = structuredClone(history)
  const [choice] = recentCombinations(history, providers)
  const updated = hideRecent(history, providers, choice)
  assert.deepEqual(history, original)
  assert.deepEqual(updated, [
    { ...history[0], hiddenFromRecent: true },
    history[1],
    history[2],
    { ...history[3], hiddenFromRecent: true },
  ])
  const reloaded = JSON.parse(JSON.stringify(updated))
  assert.deepEqual(
    recentCombinations(reloaded, providers).map((f) => f.updatedAt),
    [3, 2],
  )
  const future = [team(5, 1, 0), ...reloaded]
  assert.deepEqual(
    recentCombinations(future, providers).map((f) => f.updatedAt),
    [5, 3, 2],
  )
})

test('clearing recents covers all eligible history including rows outside the ten visible choices', () => {
  const eligible = Array.from({ length: 13 }, (_, i) => relay(i, 1024 + i))
  const others = [
    run(14, { demo: true }),
    relay(15, undefined),
    run(16, { results: results('error', 'error') }),
    null,
  ]
  const history = [...eligible, ...others]
  const updated = hideRecent(history, providers)
  assert.equal(updated.length, history.length)
  assert.deepEqual(
    updated.slice(0, eligible.length),
    eligible.map((r) => ({ ...r, hiddenFromRecent: true })),
  )
  assert.deepEqual(updated.slice(eligible.length), others)
  assert.deepEqual(recentCombinations(updated, providers), [])
  assert.deepEqual(hideRecent(updated, providers), updated)
  assert.equal(recentCombinations(history, providers).length, 10)
})
