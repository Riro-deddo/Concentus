import assert from 'node:assert/strict'
import test from 'node:test'
import { comboMode, discussionChoice } from '../shared/combo-selection.mjs'
import { hideRecent, recentCombinations } from '../shared/recent-combinations.mjs'
import { persistFlows, readFlows, restoreFlow, snapshotFlow } from '../shared/saved-flows.mjs'

const providers = { codex: {} }
const draft = {
  mode: 'parallel',
  prompt: 'Plan a weekend workshop',
  demo: false,
  slots: ['a', 'b'].map((id) => ({ id, provider: 'codex', model: 'model-' + id })),
  selected: ['b', 'a'],
  lead: 'a',
  reviewer: 'b',
  rounds: 2,
  live: true,
  callBudget: 7,
}
const blind = { ...draft, ...discussionChoice('blind') }

test('blind selection fixes one round, clears the live budget and resets on mode changes', () => {
  assert.equal(blind.blind, true)
  assert.equal(blind.live, false)
  assert.equal(blind.rounds, 1)
  assert.equal(blind.callBudget, undefined)
  for (const choice of ['0', '1', '3', 'live-1', 'live-2']) {
    const switched = { ...blind, ...discussionChoice(choice) }
    assert.equal(switched.blind, undefined)
    assert.equal(switched.live, choice.startsWith('live-'))
    assert.equal(switched.rounds, Number(choice.at(-1)))
    assert.equal(snapshotFlow(switched, choice).blind, undefined)
  }
  assert.equal(comboMode(blind, 'parallel').blind, true)
  for (const mode of ['single', 'compare', 'relay']) {
    const switched = comboMode(blind, mode)
    assert.equal(switched.blind, undefined)
    assert.equal(comboMode(switched, 'parallel').blind, undefined)
    assert.equal(snapshotFlow(switched, mode).blind, undefined)
  }
})

test('blind presets retain roles without saving run aliases or changing existing one-round setups', () => {
  const preset = snapshotFlow({ ...blind, aliases: ['A', 'B'] }, '匿名互评')
  assert.equal(preset.blind, true)
  assert.ok(!('aliases' in preset || 'callBudget' in preset || 'live' in preset))
  const regular = snapshotFlow({ ...draft, live: false, rounds: 1 }, '普通讨论')
  const storage = new Map()
  persistFlows([preset, regular], { setItem: (k, v) => storage.set(k, v) })
  const [saved, old] = readFlows(providers, { getItem: (k) => storage.get(k) })
  const restored = restoreFlow(saved)
  assert.equal(restored.blind, true)
  assert.equal(restored.live, false)
  assert.equal(restored.rounds, 1)
  assert.equal(restored.lead, restored.selected[1])
  assert.equal(restored.reviewer, restored.selected[0])
  assert.equal(restoreFlow(old).blind, undefined)
})

test('incompatible or malformed blind settings cannot silently turn into regular discussions', () => {
  for (const changes of [{ live: true }, { rounds: 0 }, { rounds: 2 }, { callBudget: 6 }, { blind: 'true' }])
    assert.throws(() => snapshotFlow({ ...blind, ...changes }, 'test'), /讨论方式/)
})

test('recent blind and ordinary one-round setups remain distinct and can be hidden separately', () => {
  const { mode, demo, steps, lead, reviewer, rounds } = snapshotFlow(blind, '匿名互评')
  const run = {
    mode,
    demo,
    steps,
    team: { lead, reviewer, rounds },
    results: Array.from({ length: 6 }, () => ({ status: 'done', output: 'Private answer' })),
  }
  const runs = [
    { ...run, time: 3, id: 'blind', team: { ...run.team, blind: true } },
    { ...run, time: 2, id: 'regular' },
    { ...run, time: 1, id: 'earlier', team: { ...run.team, blind: true } },
  ]
  const recent = recentCombinations(runs, providers)
  assert.equal(recent.length, 2)
  assert.equal(recent[0].blind, true)
  assert.equal(recent[1].blind, undefined)
  assert.doesNotMatch(JSON.stringify(recent), /Private answer/)
  const hidden = hideRecent(runs, providers, recent[0])
  assert.deepEqual(recentCombinations(hidden, providers), [recent[1]])
})
