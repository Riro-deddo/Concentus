import assert from 'node:assert/strict'
import test from 'node:test'
import { autoPlan, autoDescription, pickLead } from '../shared/auto-plan.mjs'
import { cleanProfiles, recordPerformance, taskKind } from '../shared/model-performance.mjs'
import { allocateMaterials } from '../shared/materials.mjs'

const a = { provider: 'ollama', model: 'alpha:1.5b-q4' }
const b = { provider: 'codex', model: 'beta-2.5' }
const c = { provider: 'ollama', model: 'gamma' }
const d = { provider: 'claude', model: 'delta[1m]' }
const models = { a, b, c, d }
const ask = (prompt, selected, profiles = []) => autoPlan({ prompt, selected }, { models, profiles })
const learn = (profiles, model, sample, n = 5, prompt = 'calculate') => {
  for (let i = 0; i < n; i++) profiles = recordPerformance(profiles, model, prompt, { ok: true, ...sample })
  return profiles
}

test('cold start uses an explicit small size tag, not the route, version or context length', () => {
  for (const selected of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    const result = ask('calculate', selected)
    assert.deepEqual(result.selected, ['b'])
    assert.equal(result.maxCalls, 1)
    assert.equal(result.backup, undefined)
    assert.deepEqual(ask('Compare costs', selected).selected, ['a', 'b'])
    assert.equal(pickLead({ prompt: 'hi', selected }, { models }), 'b')
  }
  assert.deepEqual(ask('hi', ['c', 'b']).selected, ['c'])
  assert.deepEqual(ask('hi', ['d', 'b']).selected, ['d'])
  assert.deepEqual(ask('评估', ['d', 'b', 'c']).selected, ['d', 'b'])
  for (const model of ['foo-0.5B', 'foo-500M:Q4', 'foo:3B']) {
    const context = { models: { b, c: { provider: 'codex', model } } }
    assert.deepEqual(autoPlan({ prompt: 'Hi', selected: ['c', 'b'] }, context).selected, ['b'])
  }
})

test('ranking preserves selected recipients, their attachments and user-supplied roles', () => {
  const materials = [{ name: 'notes', text: 'only A', to: 'a' }]
  const draft = { prompt: 'hi', selected: ['b', 'd', 'a'], materials }
  const direct = autoPlan(draft, { models })
  assert.deepEqual(direct.selected, ['a'])
  assert.equal(direct.pinned, 1)
  assert.equal(direct.backup, undefined)
  const review = autoPlan({ ...draft, prompt: '比较' }, { models })
  assert.deepEqual(review.selected, ['a', 'b'])
  assert.equal(allocateMaterials(materials, review.selected).direct[0], '[notes]\nonly A')
  assert.equal(pickLead({ ...draft, lead: 'a' }, { models }), 'a')
  assert.equal(pickLead({ ...draft, lead: 'removed' }, { models }), 'b')
  assert.deepEqual(draft.selected, ['b', 'd', 'a'])
  assert.equal(pickLead({ prompt: '', selected: [] }, { models }), undefined)
  assert.deepEqual(ask('生产环境', ['a', 'b', 'c', 'd']).selected, ['b', 'c', 'd'])
})

test('backup is distinct, disclosed and never inherits attachments, prior turns or rehearsal', () => {
  const draft = { prompt: 'Return only JSON', selected: ['b', 'c'] }
  assert.equal(ask('Write an invitation', ['b', 'c']).backup, undefined)
  const plan = autoPlan(draft, { models })
  assert.equal(plan.backup, 'c')
  assert.equal(plan.base, 1)
  assert.equal(plan.maxCalls, 2)
  assert.match(
    autoDescription(plan, (_, en) => en),
    /1–2 calls/,
  )
  for (const custom of [
    { demo: true },
    { turns: [{}] },
    { materials: [{ to: '' }] },
    { materials: [{ to: '*' }] },
    { materials: [{ to: 'c' }] },
    { materials: [{ to: 'removed' }] },
  ]) {
    const direct = autoPlan({ ...draft, ...custom }, { models })
    assert.equal(direct.backup, undefined)
    assert.equal(direct.maxCalls, 1)
  }
  const manual = { provider: 'deepseekWeb', model: '' }
  for (const refs of [
    { b, c: manual },
    { b: manual, c },
    { b, c: { ...b, model: 'BETA-2.5' } },
  ])
    assert.equal(autoPlan(draft, { models: refs }).backup, undefined)
  assert.equal(ask('Review this', ['c', 'd']).backup, undefined)
  assert.equal(ask('calculate', ['c', 'd'], learn([], c, { passed: true })).backup, undefined)
  assert.equal(ask('calculate', ['c', 'd'], learn([], d, { ok: false })).backup, undefined)
})

test('categories are bilingual and learned capability is scoped to related tasks', () => {
  for (const [kind, zh, en] of [
    ['writing', '请翻译数据库迁移方案', 'Rewrite the architecture notes'],
    ['structured', '请输出一行 JSON', 'Extract these fields as CSV'],
    ['code', '排查错误', 'debug an async function'],
    ['math', '写出算式', 'calculate the amount'],
    ['analysis', '分析这些数据', 'Compare the data'],
    ['general', '你好', 'Hello'],
  ]) {
    assert.equal(taskKind(zh), kind)
    assert.equal(taskKind(en), kind)
  }
  const profiles = learn([], c, { passed: true }, 6)
  assert.deepEqual(ask('给出算式', ['b', 'c'], profiles).selected, ['c'])
  assert.deepEqual(ask('给出 JSON', ['b', 'c'], profiles).selected, ['b'])
  assert.deepEqual(ask('Review the equation', ['c', 'b'], profiles).selected, ['b', 'c'])
})

test('history separates actual check results, reliability and duration from model size', () => {
  const isolated = learn([], a, { passed: true, elapsedMs: 30 }, 1)
  assert.deepEqual(ask('calculate', ['a', 'b'], isolated).selected, ['b'])
  const reliable = learn(isolated, a, { passed: true }, 8)
  assert.deepEqual(ask('calculate', ['b', 'a'], reliable).selected, ['a'])
  const fast = learn(learn([], b, { elapsedMs: 60000 }), c, { elapsedMs: 1000 })
  assert.deepEqual(ask('calculate', ['b', 'c'], fast).selected, ['c'])
  const wrong = learn(learn([], c, { elapsedMs: 1, passed: false }), b, { elapsedMs: 60000 })
  assert.deepEqual(ask('calculate', ['c', 'b'], wrong).selected, ['b'])
  const errors = learn([], b, { ok: false, elapsedMs: 1, passed: true })
  assert.deepEqual(ask('calculate', ['b', 'c'], errors).selected, ['c'])
  assert.equal(errors[0].checks, 0)
  assert.equal(errors[0].timed, 0)
})

test('delegation success transfers across categories, without overriding manual lead', () => {
  const profiles = learn(learn([], c, { planned: false }), b, { planned: true })
  const draft = { prompt: 'debug a crash', selected: ['c', 'b'] }
  assert.equal(pickLead(draft, { models, profiles }), 'b')
  assert.equal(pickLead({ ...draft, lead: 'c' }, { models, profiles }), 'c')
  assert.deepEqual(autoPlan(draft, { models, profiles }).selected, ['c'])
  assert.equal(pickLead(draft), 'c')
})

test('projection drops arbitrary text, invalid counters, duplicates and malformed input', () => {
  const original = recordPerformance([], { ...b, instruction: 'SECRET' }, 'SECRET', {
    ok: true,
    elapsedMs: 150,
    passed: true,
    output: 'SECRET',
  })
  const [row] = original
  const dirty = [
    null,
    {},
    { ...row, timed: 2 },
    { ...row, totalMs: -1 },
    { ...row, kind: 'other' },
    { ...row, plans: 0, planned: 1 },
    { ...row, checks: 0 },
    { ...row, provider: '__proto__' },
    { ...row, model: 'text with spaces' },
    { ...row, attempts: Infinity },
    { ...row, prompt: 'SECRET' },
    { ...row, model: row.model.toUpperCase() },
  ]
  assert.deepEqual(cleanProfiles(dirty), original)
  assert.deepEqual(cleanProfiles('abc'), [])
  assert.equal(JSON.stringify(cleanProfiles(dirty)).includes('SECRET'), false)
  Object.freeze(row)
  Object.freeze(original)
  const newer = recordPerformance(original, b, 'hello', { ok: true })
  assert.equal(newer[0].attempts, 2)
  assert.equal(newer[0].checks, 1)
  assert.equal(original[0].attempts, 1)
})

test('history stays bounded per task and globally, with recent activity retained first', () => {
  let profiles = learn([], a, { elapsedMs: 2 ** 50, passed: true }, 1025)
  assert.deepEqual(cleanProfiles(profiles), profiles)
  assert.ok(profiles[0].attempts <= 1024)
  assert.equal(profiles[0].passed, profiles[0].checks)
  for (let i = 1; i <= 275; i++)
    profiles = recordPerformance(profiles, { ...c, model: 'm' + i }, 'hi', { ok: true })
  assert.equal(profiles.length, 256)
  assert.equal(profiles[0].model, 'm275')
  assert.deepEqual(cleanProfiles(profiles), profiles)
})
