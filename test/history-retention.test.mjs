import test from 'node:test'
import assert from 'node:assert/strict'
import * as storage from '../shared/task-checkpoint.mjs'
const old = { id: 'pending', interrupted: true, prompt: 'important' }
const completed = Array.from({ length: 24 }, (_, n) => ({ id: String(n), prompt: 'done' }))
test('reopening an older step cannot exhaust storage or strand future completed tasks', () => {
  const pending = completed.slice(0, 20).map((r) => ({ ...r, interrupted: true }))
  const runs = [...pending, { ...old, resumedBy: 'latest' }, { id: 'latest' }]
  const reopened = storage.removeTask(runs, 'latest')
  assert.equal(storage.overflowsCheckpoints(runs, reopened), true)
  assert.equal(storage.overflowsCheckpoints(runs, storage.removeTask(runs, '0')), false)
  assert.equal(storage.overflowsCheckpoints(runs, []), false)
})
test('recent results cannot displace unfinished tasks and completed history stays bounded', () => {
  const list = storage.retainedHistory([...completed, old])
  assert.deepEqual(list, [...completed.slice(0, 20), old])
  assert.deepEqual(storage.removeTask(list, old.id), completed.slice(0, 20))
  assert.deepEqual(
    storage.retainedHistory([...completed, { ...old, resumedBy: '0' }]),
    completed.slice(0, 20),
  )
})
test('IndexedDB history can exceed the legacy mirror limit without losing finished or pending work', () => {
  const bulky = { id: 'old', prompt: 'x'.repeat(1000000) }
  const fresh = { id: 'new', prompt: 'y'.repeat(900000) }
  assert.deepEqual(storage.retainedHistory([fresh, bulky, old]), [fresh, bulky, old])
  const interrupted = { ...bulky, interrupted: true }
  assert.deepEqual(storage.retainedHistory([fresh, interrupted]), [fresh, interrupted])
  assert.deepEqual(storage.retainedHistory([fresh]), [fresh])
  const pending = completed.slice(0, 20).map((r) => ({ ...r, interrupted: true }))
  assert.throws(() => storage.retainedHistory([old, ...pending]), /checkpoint/i)
  assert.equal(storage.retainedHistory([...pending, bulky]).length, 21)
})

test('backup imports are idempotent and reject conflicts or eviction of existing entries', () => {
  const source = { ...old, resumedBy: 'done' },
    tip = { ...old, id: 'done' }
  assert.deepEqual(storage.mergeArchive([], [tip, source]), [tip, source])
  assert.deepEqual(storage.mergeArchive([source, tip], [tip, source]), [source, tip])
  assert.throws(() => storage.mergeArchive([old], [source, tip]), /conflict/)
  assert.throws(() => storage.mergeArchive(completed.slice(0, 20), completed.slice(20)), /capacity/)
  assert.throws(() => storage.mergeArchive([], [{ ...source, resumedBy: 'pending' }]), /cycle/)
  assert.throws(() => storage.mergeArchive([], [source]), /missing/i)
})
test('later checkpoints reuse the unchanged parent rather than rewriting its answers', () => {
  const parent = { ...old, resumedBy: 'new' }
  const updated = storage.recordTask([{ id: 'new' }, parent], { id: 'new', prompt: 'next' }, parent.id)
  assert.equal(updated[1], parent)
})
