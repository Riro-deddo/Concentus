import test from 'node:test'
import assert from 'node:assert/strict'
import { draftCache, portableDraft } from '../shared/draft-cache.mjs'

function store() {
  const data = new Map()
  return {
    get length() {
      return data.size
    },
    key: (i) => [...data.keys()][i],
    setItem: (id, text) => data.set(id, text),
    getItem: (id) => data.get(id) ?? null,
    removeItem: (id) => data.delete(id),
  }
}

test('drafts are opt-in, isolated by task, expire in seven days and never clear history', () => {
  const db = store()
  db.setItem('concentus:history:v1', 'untouched')
  let time = 500
  const local = draftCache(db, () => time)
  assert.equal(local.enabled(), false)
  assert.equal(local.save('compose', 'no'), false)
  assert.equal(db.length, 1)
  local.setEnabled(true)
  local.save('follow:a', { prompt: 'A' })
  local.save('follow:b', { prompt: 'B' })
  local.save('workspace:x', 'workspace')
  assert.deepEqual(draftCache(db, () => time).read('follow:a'), { prompt: 'A' })
  local.drop('follow:b')
  assert.equal(local.read('follow:b'), undefined)
  assert.equal(local.read('workspace:x'), 'workspace')
  time += 7 * 86400000
  assert.equal(local.read('follow:a'), undefined)
  local.save('compose', 'a')
  local.setEnabled(false)
  local.setEnabled(true)
  assert.equal(local.read('compose'), undefined)
  assert.equal(db.getItem('concentus:history:v1'), 'untouched')
})

test('drafts preserve selected routes and answer IDs without copying answers or connection data', () => {
  const slots = ['a', 'b'].map((id) => ({
    provider: 'codex',
    model: id,
    id,
    instruction: '',
    apiKey: 'do not store',
  }))
  const draft = {
    prompt: 'hello',
    mode: 'single',
    demo: true,
    slots,
    selected: ['b'],
    answerSelection: [2],
    excludedRounds: [1, 3],
    keepShared: true,
    shareAnswers: true,
    turns: [{ answer: 'sensitive' }],
  }
  const copy = portableDraft(draft, { codex: {} })
  assert.equal(copy.prompt, 'hello')
  assert.equal(copy.slots.length, 1)
  assert.deepEqual(copy.answerSelection, [2])
  assert.deepEqual(copy.excludedRounds, [1, 3])
  assert.equal(copy.keepShared, undefined)
  assert.equal(copy.shareAnswers, undefined)
  assert.equal(copy.slots[0].model, 'b')
  assert.doesNotMatch(JSON.stringify(copy), /apiKey|sensitive|turns/)
  assert.equal(portableDraft({ ...draft, selected: ['unavailable'] }, { codex: {} }), undefined)
  assert.equal(portableDraft(draft, {}), undefined)
  assert.equal(portableDraft({ prompt: 23 }), undefined)
})

test('draft cache tolerates blocked storage, corrupted values and quota exhaustion', () => {
  const db = store()
  const local = draftCache(db)
  local.setEnabled(true)
  local.save('compose', 'text')
  db.setItem(db.key(1), '{broken')
  assert.equal(local.read('compose'), undefined)
  db.setItem = () => {
    throw new Error('quota')
  }
  assert.equal(local.save('compose', 'text'), false)
  db.getItem = () => {
    throw new Error('disabled')
  }
  assert.equal(local.enabled(), false)
  assert.equal(local.read('compose'), undefined)
})

test('draft recovery reminds users to re-add materials without saving cards, recipients or instructions', () => {
  const draft = {
    prompt: 'draft text',
    mode: 'single',
    demo: false,
    slots: [{ id: 'a', model: 'a', provider: 'codex', instruction: 'private note' }],
    selected: ['a'],
    materials: [{ name: 'private name', text: 'private excerpt', to: 'private audience' }],
  }
  const saved = portableDraft(draft, { codex: {} })
  assert.equal(saved.missingCards, true)
  assert.doesNotMatch(JSON.stringify(saved), /private|materials/)
  assert.deepEqual(portableDraft(saved, { codex: {} }), saved)
  assert.equal(portableDraft({ ...draft, materials: [] }, { codex: {} }).missingCards, undefined)
})

test('clearing and expiration tolerate storage keys being reordered during removal', () => {
  const db = store()
  const key = db.key
  db.key = (i) => key(db.length % 2 ? i : db.length - 1 - i)
  db.setItem('unrelated', 'keep')
  let now = 100
  const local = draftCache(db, () => now)
  local.setEnabled(true)
  for (let i = 0; i < 20; i++) local.save('follow:' + i, { prompt: 'pending' })
  now += 7 * 86400000
  local.save('workspace:x', 'current')
  local.sweep()
  assert.equal(db.length, 3)
  assert.equal(local.read('workspace:x'), 'current')
  for (let i = 0; i < 20; i++) local.save('proposal:' + i, 'local-only')
  assert.equal(local.setEnabled(false), true)
  assert.equal(db.length, 1)
  assert.equal(db.getItem('unrelated'), 'keep')
})

test('a failed removal cannot report successful cleanup or restore a leftover on opt-in', () => {
  const db = store()
  const local = draftCache(db)
  local.setEnabled(true)
  local.save('follow:x', 'unsent')
  const remove = db.removeItem
  db.removeItem = (key) => (key.includes('follow:') ? undefined : remove(key))
  assert.equal(local.setEnabled(false), false)
  db.removeItem = remove
  db.removeItem('concentus:keep-drafts:v1')
  assert.equal(local.setEnabled(true), true)
  assert.equal(local.read('follow:x'), undefined)
})
