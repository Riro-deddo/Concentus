import test from 'node:test'
import assert from 'node:assert/strict'
import {
  taskSnapshot,
  comparisonPlan,
  comparisonRequest,
  unchangedSource,
  recordTask,
  removeTask,
  reopensCheckpoint,
} from '../shared/task-checkpoint.mjs'

const spec = {
  id: 'first',
  prompt: 'Compare ideas',
  mode: 'parallel',
  language: 'en',
  demo: false,
  steps: ['a', 'b', 'c'].map((model) => ({ provider: 'codex', model })),
}
const done = { status: 'done', output: 'already answered', outputTokens: 80, inputTokens: 14 }

test('a checkpoint excludes partial streams, reply forms, tickets and replay payloads', () => {
  const original = {
    ...spec,
    resumeTeam: { rows: ['transient'] },
    resume: ['transient'],
    results: [
      { ...done, ticket: 'transient', delta: 'transient', webPrompt: 'transient' },
      { status: 'running', output: 'transient' },
      { status: 'handoff', webPrompt: 'transient' },
      { status: 'waiting' },
    ],
  }
  const saved = taskSnapshot(original)
  assert.equal(saved.interrupted, true)
  assert.equal(saved.hiddenFromRecent, true)
  assert.deepEqual(saved.results, [
    done,
    { status: 'stopped', attempted: true },
    { status: 'stopped', attempted: true },
    { status: 'stopped', attempted: false },
  ])
  assert.doesNotMatch(JSON.stringify(saved), /transient/)
  assert.equal(original.results[1].status, 'running')
})

test('comparison retries keep original routes and carry no answers or usage into new requests', () => {
  const failed = { status: 'error', error: 'old error' }
  const plan = comparisonPlan({ ...spec, results: [failed, done, failed] })
  assert.deepEqual(plan.remaining, [0, 2])
  assert.deepEqual(plan.carried[1], { status: 'done', output: done.output, carried: true })
  const request = comparisonRequest({ ...spec, results: [failed, done, failed] }, plan.remaining)
  assert.deepEqual(request, {
    mode: 'parallel',
    language: 'en',
    demo: false,
    prompt: spec.prompt,
    steps: [spec.steps[0], spec.steps[2]],
  })
  assert.equal(comparisonRequest(spec, [1]).mode, 'single')
  assert.equal(comparisonPlan({ ...spec, results: [done, done, done] }), undefined)
  assert.equal(comparisonPlan({ ...spec, team: {}, results: [done, failed, done] }), undefined)
})

test('only a final answer completes a team or token relay, even with unused rows', () => {
  for (const options of [{ team: { lead: 0, reviewer: 1 } }, { mode: 'relay', tokenLimit: 2000 }]) {
    const partial = taskSnapshot({ ...spec, ...options, results: [done, { status: 'waiting' }] })
    assert.equal(partial.interrupted, true)
    const completed = taskSnapshot({ ...partial, results: [{ ...done, final: true }, { status: 'skipped' }] })
    assert.ok(!completed.interrupted)
  }
  assert.ok(!taskSnapshot({ ...spec, results: [done, done, done] }).interrupted)
})

test('repeated interruption selects only the latest checkpoint and rejects stale confirmations', () => {
  const first = taskSnapshot({ ...spec, results: [done, { status: 'waiting' }, { status: 'waiting' }] })
  assert.equal(unchangedSource([first], structuredClone(first)), true)
  assert.equal(unchangedSource([], first), false)
  assert.equal(unchangedSource([{ ...first, prompt: 'changed' }], first), false)
  const second = { ...first, id: 'next' }
  const history = recordTask([first], second, first.id)
  assert.equal(unchangedSource(history, first), false)
  assert.equal(unchangedSource(history, second), true)
  assert.deepEqual(recordTask(history, second, first.id), history)
  const final = recordTask(history, { ...spec, id: 'final', results: [done, done, done] }, second.id)
  assert.equal(final.filter((item) => item.interrupted && !item.resumedBy).length, 0)
  assert.equal(first.resumedBy, undefined)
})

test('deleting the newest continuation unlocks only its previous checkpoint, never a stale copy', () => {
  const a = taskSnapshot({ ...spec, results: [done, { status: 'waiting' }, { status: 'waiting' }] })
  const b = { ...a, id: 'b' }
  const c = { ...a, id: 'c' }
  const history = recordTask(recordTask([a], b, a.id), c, b.id)
  assert.ok(reopensCheckpoint(history, c.id))
  assert.ok(!reopensCheckpoint(history, b.id))
  const restored = removeTask(history, c.id)
  assert.equal(restored[0].id, b.id)
  assert.equal(restored[0].resumedBy, undefined)
  assert.ok(unchangedSource(restored, restored[0]))
  assert.ok(!unchangedSource(restored, history[1]))
  assert.equal(restored[1].resumedBy, b.id)
  assert.equal(history[1].resumedBy, c.id)
  const bridged = removeTask(history, b.id)
  assert.equal(bridged[1].resumedBy, c.id)
  assert.deepEqual(removeTask(bridged, c.id), [a])
  assert.deepEqual(removeTask(history, a.id), history.slice(0, 2))
})
