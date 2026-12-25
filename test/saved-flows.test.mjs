import test from 'node:test'
import assert from 'node:assert/strict'
import { flowKey, persistFlows, readFlows, restoreFlow, snapshotFlow } from '../shared/saved-flows.mjs'
import { pickLead } from '../shared/auto-plan.mjs'

const sources = { codex: {}, openrouter: {}, agy: {} }
const draft = {
  mode: 'parallel',
  prompt: '  请检查以下内容\n',
  demo: false,
  slots: [
    { id: 'a', provider: 'codex', model: 'example-1', detected: true, instruction: 'old' },
    { id: 'b', provider: 'agy', model: 'not-selected' },
    { id: 'c', provider: 'openrouter', model: 'a/b:free', policy: 'value', budget: 0 },
  ],
  selected: ['c', 'a'],
  lead: 'a',
  reviewer: 'c',
}

test('save only selected routes in task order, with policies and roles, never runtime fields', () => {
  const flow = snapshotFlow(draft, '  检查  ', 'saved')
  assert.equal(flow.id, 'saved')
  assert.equal(flow.name, '检查')
  assert.equal(flow.prompt, draft.prompt)
  assert.deepEqual(flow.steps, [
    { provider: 'openrouter', model: 'a/b:free', policy: 'value', budget: 0 },
    { provider: 'codex', model: 'example-1' },
  ])
  assert.equal(flow.lead, 1)
  assert.equal(flow.reviewer, 0)
  const first = restoreFlow(flow)
  const next = restoreFlow(flow)
  assert.equal(first.lead, first.slots[1].id)
  assert.equal(first.reviewer, first.slots[0].id)
  assert.deepEqual(
    first.selected,
    first.slots.map((s) => s.id),
  )
  assert.equal(first.slots[0].instruction, '')
  assert.ok(first.selected.every((id) => !next.selected.includes(id) && !draft.selected.includes(id)))
  first.slots[0].model = 'other'
  assert.equal(flow.steps[0].model, 'a/b:free')
})

test('follow-lead is distinct from explicit same-model review, stale choices use UI defaults', () => {
  const auto = snapshotFlow({ ...draft, reviewer: undefined }, '跟随')
  assert.equal(restoreFlow(auto).reviewer, undefined)
  const pinned = restoreFlow(snapshotFlow({ ...draft, reviewer: draft.lead }, '指定'))
  assert.equal(pinned.reviewer, pinned.lead)
  const stale = snapshotFlow({ ...draft, lead: 'b', reviewer: 'b' }, '已取消选择')
  assert.equal(stale.lead, 0)
  assert.equal(stale.reviewer, undefined)
})

test('new team presets preserve an automatic lead and an optional pinned reviewer after a storage round trip', () => {
  const slots = [draft.slots[0], { id: 'c', provider: 'openrouter', model: 'example:1.5b' }]
  for (const reviewer of [undefined, 'c']) {
    const flow = snapshotFlow(
      { ...draft, slots, lead: undefined, reviewer, rounds: 2, live: true },
      '自动选主',
    )
    assert.equal(flow.autoLead, true)
    assert.equal(flow.lead, undefined)
    assert.equal(flow.auto, undefined)
    let data
    persistFlows([flow], { setItem: (_, value) => (data = value) })
    const [saved] = readFlows(sources, { getItem: () => data })
    assert.deepEqual(saved, flow)
    const next = restoreFlow(saved)
    assert.equal(next.lead, undefined)
    assert.equal(next.reviewer, reviewer ? next.selected[0] : undefined)
    assert.equal(snapshotFlow(next, '另存').autoLead, true)
    const [first, second] = next.selected
    const models = Object.fromEntries(next.slots.map((s) => [s.id, s]))
    assert.equal(pickLead(next, { models }), second)
    assert.equal(pickLead({ ...next, blind: true }, { models }), first)
    assert.equal(pickLead({ ...next, blind: true, lead: second }, { models }), second)
    const pinned = snapshotFlow({ ...next, lead: first }, '固定首位')
    assert.equal(pinned.lead, 0)
    assert.equal(pinned.autoLead, undefined)
    const restored = restoreFlow(pinned)
    assert.equal(restored.lead, restored.selected[0])
  }
})

test('legacy missing roles and default blind review keep the first participant as lead', () => {
  const old = snapshotFlow(draft, '旧版组合')
  delete old.lead
  const [saved] = readFlows(sources, { getItem: () => JSON.stringify([old]) })
  assert.equal(saved.autoLead, undefined)
  assert.equal(saved.lead, 0)
  const blind = snapshotFlow({ ...draft, blind: true, rounds: 1, lead: undefined }, '匿名互评')
  assert.equal(blind.autoLead, undefined)
  assert.equal(blind.lead, 0)
  const restored = restoreFlow(blind)
  assert.equal(restored.blind, true)
  assert.equal(restored.lead, restored.selected[0])
  for (const option of [
    { auto: true },
    { compare: true },
    { mode: 'single', selected: ['a'] },
    { mode: 'relay' },
  ])
    assert.equal(snapshotFlow({ ...draft, ...option, lead: undefined }, '其他模式').autoLead, undefined)
})

test('invalid automatic lead settings cannot replace a pinned lead or change the saved execution mode', () => {
  const flow = snapshotFlow({ ...draft, lead: undefined }, '自动选主')
  for (const patch of [
    { lead: 0 },
    { autoLead: 'true' },
    { autoLead: 1 },
    { auto: true },
    { compare: true },
    { mode: 'relay', tokenLimit: 512 },
    { blind: true, rounds: 1 },
  ]) {
    const data = JSON.stringify([{ ...flow, ...patch }, flow])
    assert.deepEqual(readFlows(sources, { getItem: () => data }), [flow])
  }
})

test('live reply budgets persist without changing older round-based combinations', () => {
  const live = snapshotFlow({ ...draft, live: true, rounds: 2 }, '实时')
  const other = snapshotFlow({ ...draft, rounds: 2 }, '等齐')
  const saved = readFlows(sources, { getItem: () => JSON.stringify([live, other]) })
  assert.equal(restoreFlow(saved[0]).live, true)
  assert.equal(restoreFlow(saved[0]).rounds, 2)
  assert.equal(restoreFlow(saved[1]).live, false)
  assert.equal(snapshotFlow({ ...draft, live: true, rounds: 0 }, '分工').live, undefined)
  assert.equal(snapshotFlow({ ...draft, live: true, rounds: 2, compare: true }, '对比').live, undefined)
  assert.throws(() => snapshotFlow({ ...draft, live: 'yes', rounds: 2 }, '无效'), /讨论方式/)
})

test('discussion rounds survive storage without enabling new calls in old or unrelated combinations', () => {
  const old = snapshotFlow(draft, '旧组合')
  assert.ok(!Object.hasOwn(old, 'rounds'))
  const flows = [old, ...[0, 1, 2, 3].map((rounds) => snapshotFlow({ ...draft, rounds }, '讨论 ' + rounds))]
  let data
  persistFlows(flows, { setItem: (_, value) => (data = value) })
  const saved = readFlows(sources, { getItem: () => data })
  assert.deepEqual(saved, flows)
  assert.deepEqual(
    saved.map((flow) => restoreFlow(flow).rounds),
    [0, 0, 1, 2, 3],
  )
  for (const options of [{ compare: true }, { mode: 'single', selected: ['a'] }, { mode: 'relay' }]) {
    const flow = snapshotFlow({ ...draft, rounds: 2, ...options }, '其他模式')
    assert.equal(flow.rounds, undefined)
    assert.equal(restoreFlow(flow).rounds, undefined)
  }
  for (const rounds of [-1, 4, 1.5, '2', null, true]) {
    assert.throws(() => snapshotFlow({ ...draft, rounds }, '无效'), /轮数/)
  }
})

test('comparison, single presets and rehearsal keep only active settings and allow an empty prompt', () => {
  const compare = snapshotFlow({ ...draft, compare: true, tokenLimit: 512 }, '对比')
  assert.equal(restoreFlow(compare).compare, true)
  assert.equal(compare.tokenLimit, undefined)
  assert.equal(compare.lead, undefined)
  assert.equal(compare.reviewer, undefined)
  const single = snapshotFlow({ ...draft, mode: 'single', selected: ['a'], prompt: '', demo: true }, '演练')
  assert.equal(single.steps.length, 1)
  assert.equal(single.prompt, '')
  assert.equal(restoreFlow(single).demo, true)
  assert.notEqual(single.id, compare.id)
})

test('relay preserves order, defaults and budget endpoints and rejects invalid limits', () => {
  const relay = { ...draft, mode: 'relay' }
  assert.equal(snapshotFlow(relay, '接力').tokenLimit, 4096)
  for (const tokenLimit of [256, 8192, 32768]) {
    const flow = snapshotFlow({ ...relay, tokenLimit }, '接力')
    assert.equal(flow.lead, undefined)
    assert.equal(restoreFlow(flow).tokenLimit, tokenLimit)
    assert.deepEqual(
      restoreFlow(flow).slots.map((s) => s.model),
      ['a/b:free', 'example-1'],
    )
  }
  for (const tokenLimit of [255, 32769, 1000.5, '1024']) {
    assert.throws(() => snapshotFlow({ ...relay, tokenLimit }, '接力'), /Token/)
  }
})

test('validate names, prompt length, model count, missing slots and duplicate selections', () => {
  const max = '字'.repeat(48)
  assert.equal(snapshotFlow({ ...draft, prompt: '字'.repeat(12000) }, max).name, max)
  assert.throws(() => snapshotFlow(draft, '  '), /名称/)
  assert.throws(() => snapshotFlow(draft, max + '字'), /名称/)
  assert.throws(() => snapshotFlow({ ...draft, prompt: '字'.repeat(12001) }, max), /12000/)
  for (const selected of [[], ['a'], ['a', 'a'], ['a', 'missing']]) {
    assert.throws(() => snapshotFlow({ ...draft, selected }, max), /模型/)
  }
  assert.throws(() => snapshotFlow({ ...draft, mode: 'single' }, max), /模型/)
  const slots = Array.from({ length: 7 }, (_, i) => ({ ...draft.slots[0], id: String(i) }))
  const selected = slots.map((s) => s.id)
  assert.equal(snapshotFlow({ ...draft, slots, selected }, max).steps.length, 7)
  assert.equal(snapshotFlow({ ...draft, slots, selected: selected.slice(1) }, max).steps.length, 6)
})

test('large live combinations keep explicit budgets and validate them against participant count', () => {
  const slots = Array.from({ length: 32 }, (_, i) => ({ ...draft.slots[0], id: String(i), model: 'm-' + i }))
  const base = {
    ...draft,
    slots,
    selected: slots.map((s) => s.id),
    lead: '17',
    reviewer: '31',
    rounds: 2,
    live: true,
  }
  for (const callBudget of [undefined, 34, 75, 200]) {
    const saved = snapshotFlow({ ...base, callBudget }, '团队')
    const [flow] = readFlows(sources, { getItem: () => JSON.stringify([saved]) })
    const restored = restoreFlow(flow)
    assert.equal(restored.selected.length, 32)
    assert.equal(restored.lead, restored.selected[17])
    assert.equal(restored.reviewer, restored.selected[31])
    assert.equal(restored.callBudget, callBudget)
  }
  for (const callBudget of [0, -1, 33, 34.1, '72', NaN, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => snapshotFlow({ ...base, callBudget }, '团队'), /预算/)
  assert.equal(snapshotFlow({ ...base, live: false, callBudget: 36 }, '逐轮').callBudget, undefined)
})

test('store and reload workflows independently of task history, without a count cutoff', () => {
  const data = new Map([['concentus:history:v1', 'untouched']])
  const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) }
  const flows = Array.from({ length: 31 }, (_, i) => snapshotFlow(draft, '工作流 ' + i))
  persistFlows(flows, storage)
  assert.equal(data.get('concentus:history:v1'), 'untouched')
  assert.ok(data.has(flowKey))
  assert.deepEqual(readFlows(sources, storage), flows)
  persistFlows([], storage)
  assert.deepEqual(readFlows(sources, storage), [])
})

test('keep dynamic selection rules until execution and support repeated models as distinct slots', () => {
  const slots = ['fixed', 'latest', 'smart', 'value', 'domestic'].map((policy) => ({
    id: policy,
    provider: 'codex',
    model: 'same-1',
    policy,
    ...(policy === 'value' && { budget: 2.5 }),
  }))
  const selected = slots.map((slot) => slot.id)
  const flow = snapshotFlow({ ...draft, slots, selected, lead: 'smart', reviewer: 'value' }, '策略')
  const [saved] = readFlows(sources, { getItem: () => JSON.stringify([flow]) })
  const restored = restoreFlow(saved)
  assert.deepEqual(
    restored.slots.map((s) => s.policy),
    selected,
  )
  assert.equal(restored.slots[3].budget, 2.5)
  assert.equal(restored.lead, restored.selected[2])
  assert.equal(restored.reviewer, restored.selected[3])
  assert.equal(new Set(restored.selected).size, slots.length)
})

test('ignore corrupt, unsupported or duplicate records and strip extra fields from accepted data', () => {
  const flow = snapshotFlow(draft, 'keep')
  const bad = [
    null,
    { ...flow, demo: 'false' },
    { ...flow, updatedAt: 'never' },
    { ...flow, mode: 'other' },
    { ...flow, lead: 2 },
    { ...flow, reviewer: -1 },
    { ...flow, steps: [] },
    ...[
      { provider: 'unknown' },
      { provider: 'toString' },
      { model: {} },
      { policy: 'unknown' },
      { budget: -1 },
    ].map((change) => ({ ...flow, steps: [{ ...flow.steps[0], ...change }, flow.steps[1]] })),
  ]
  const extra = { ...flow, results: [], steps: flow.steps.map((step) => ({ ...step, apiKey: 'omit' })) }
  const storage = { getItem: () => JSON.stringify([...bad, extra, { ...flow, name: 'duplicate' }]) }
  assert.deepEqual(readFlows(sources, storage), [flow])
  for (const value of [null, '{', '{}']) assert.deepEqual(readFlows(sources, { getItem: () => value }), [])
})

test('unavailable reads fall back to empty while storage failures reach the save dialog', () => {
  const fail = () => {
    throw Error('storage denied')
  }
  assert.deepEqual(readFlows(sources, { getItem: fail }), [])
  assert.throws(() => persistFlows([snapshotFlow(draft, 'test')], { setItem: fail }), /storage denied/)
})
