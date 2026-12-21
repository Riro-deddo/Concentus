import test from 'node:test'
import assert from 'node:assert/strict'
import { comboMode, comboMove, comboToggle } from '../shared/combo-selection.mjs'
import { restoreFlow, snapshotFlow } from '../shared/saved-flows.mjs'

const draft = Object.freeze({
  prompt: '审阅',
  demo: false,
  mode: 'parallel',
  slots: Object.freeze(
    Array.from('abcdefg', (id) => ({ id, provider: 'codex', model: id, instruction: '' })),
  ),
  selected: Object.freeze(['c', 'a', 'b']),
  lead: 'b',
  reviewer: 'c',
  tokenLimit: 1536,
})

test('mode changes never select implicitly and retain valid roles and budget', () => {
  for (const mode of ['single', 'compare', 'relay', 'parallel']) {
    const empty = comboMode({ ...draft, selected: [] }, mode)
    assert.deepEqual(empty.selected, [])
    assert.equal(empty.lead, undefined)
    assert.equal(empty.reviewer, undefined)
    assert.equal(empty.compare, mode === 'compare')
  }
  const compare = comboMode(draft, 'compare')
  assert.equal(compare.mode, 'parallel')
  assert.equal(compare.compare, true)
  const team = comboMode(comboMode(compare, 'relay'), 'parallel')
  assert.deepEqual(team, { ...draft, compare: false })
  const single = comboMode(team, 'single')
  assert.deepEqual(single.selected, ['c'])
  assert.equal(single.lead, undefined)
  assert.equal(single.reviewer, 'c')
  const replacement = comboToggle(single, 'b')
  assert.deepEqual(replacement.selected, ['b'])
  assert.equal(replacement.reviewer, undefined)
  assert.deepEqual(comboMode(replacement, 'parallel').selected, ['b'])
})

test('participant changes can cross six and still clear stale roles', () => {
  assert.equal(comboToggle(draft, 'missing'), draft)
  const seven = ['d', 'e', 'f', 'g'].reduce(comboToggle, draft)
  assert.deepEqual(seven.selected, ['c', 'a', 'b', 'd', 'e', 'f', 'g'])
  const next = comboToggle(seven, 'c')
  assert.deepEqual(next.selected, ['a', 'b', 'd', 'e', 'f', 'g'])
  assert.equal(next.reviewer, undefined)
  assert.equal(next.lead, 'b')
  const restored = restoreFlow(snapshotFlow(next, '跟随主模型'))
  assert.equal(restored.lead, restored.selected[1])
  assert.equal(restored.reviewer, undefined)
  assert.equal(comboToggle(comboToggle(next, 'b'), 'b').lead, undefined)
  assert.deepEqual(draft.selected, ['c', 'a', 'b'])
})

test('large groups keep order, roles and an explicit total budget across collaboration modes', () => {
  const slots = Array.from({ length: 32 }, (_, i) => ({ id: String(i), provider: 'codex', model: 'm' + i }))
  const base = { ...draft, slots, selected: [], live: true, rounds: 2, callBudget: 48 }
  const ids = slots.map((s) => s.id)
  const group = { ...ids.reduce(comboToggle, base), lead: '31', reviewer: '19' }
  const compared = comboMode(group, 'compare')
  const relay = comboMove(comboMode(compared, 'relay'), 31, -1)
  const team = comboMode(relay, 'parallel')
  assert.deepEqual(compared.selected, ids)
  assert.deepEqual(team.selected, [...ids.slice(0, -2), '31', '30'])
  assert.equal(team.callBudget, 48)
  assert.equal(team.lead, '31')
  assert.equal(team.reviewer, '19')
})

test('relay moves are bounded, and role IDs follow their models after reordering and saving', () => {
  assert.equal(comboMove(draft, 0, 1), draft)
  const relay = comboMode(draft, 'relay')
  for (const [index, by] of [
    [0, -1],
    [2, 1],
    [-1, 1],
    [3, -1],
    [0, 2],
    [1.5, -1],
  ])
    assert.equal(comboMove(relay, index, by), relay)
  const moved = comboMove(comboMove(relay, 0, 1), 2, -1)
  assert.deepEqual(moved.selected, ['a', 'b', 'c'])
  assert.deepEqual(relay.selected, draft.selected)
  const saved = restoreFlow(snapshotFlow(moved, '接力'))
  assert.equal(saved.tokenLimit, 1536)
  assert.deepEqual(
    saved.slots.map((s) => s.model),
    ['a', 'b', 'c'],
  )
  const team = restoreFlow(snapshotFlow(comboMode(moved, 'parallel'), '协作'))
  assert.equal(team.lead, team.selected[1])
  assert.equal(team.reviewer, team.selected[2])
  assert.equal(team.prompt, draft.prompt)
})
