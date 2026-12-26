import test from 'node:test'
import assert from 'node:assert/strict'
import { continueThread, threadPrompt } from '../shared/conversation.mjs'
import { separateAnswers } from '../shared/comparison-context.mjs'
import { validMaterials, materialPrompt } from '../shared/materials.mjs'

const t = (_, en) => en
const a = { provider: 'deepseek', model: 'alpha', instruction: '' }
const b = { ...a, model: 'beta' }
const c = { ...b, provider: 'moonshot' }
function next(steps, outputs, turns = []) {
  return continueThread(
    {
      mode: 'parallel',
      prompt: 'question',
      steps,
      thread: { question: 'question', turns },
      results: outputs.map((output) => ({ status: 'done', output })),
    },
    (s) => s.model,
    t,
  )
}
test('separate comparison follow-ups bind each excerpt across turns by resolved provider and model', () => {
  const turns = next([a, b, c], ['ONE', 'TWO', 'THREE'])
  const p = separateAnswers(turns, [1, 3], [c, b, { ...a, material: 'FILE' }], 'SHARED', t)
  assert.equal(p.steps[1].material, undefined)
  assert.equal(p.sizes[2], 4)
  assert.doesNotMatch(JSON.stringify(p.history), /TWO/)
  assert.match(materialPrompt(p, 2, 'again'), /FILE.*ONE/s)
  const after = next([c, b, a], ['THIRD', 'SECOND', 'FIRST'], p.history)
  const last = separateAnswers(after, undefined, [a, b, c], undefined, t)
  assert.match(last.steps[0].material, /ONE.*FIRST/s)
  assert.doesNotMatch(last.steps[0].material, /THIRD|THREE|SECOND|TWO/)
  assert.match(last.steps[2].material, /THREE.*THIRD/s)
  assert.doesNotMatch(last.steps[2].material, /FIRST|ONE|SECOND|TWO/)
  assert.doesNotMatch(last.steps[1].material, /TWO|ONE|THREE/)
  assert.doesNotMatch(threadPrompt('again', after, t).prompt, /answerOptions|TWO/)
  const one = threadPrompt('again', after, t, [3])
  assert.match(one.prompt, /ONE/)
  assert.match(one.prompt, /FIRST/)
  assert.doesNotMatch(one.prompt, /THREE|THIRD|SECOND/)
  assert.ok(one.shortened)
})
test('untraceable, stale, or ambiguous assignments cannot be redirected in separate mode', () => {
  const turns = next([a, b], ['A', 'B'])
  for (const steps of [
    [a, c],
    [a, b, a],
  ])
    assert.throws(() => separateAnswers(turns, undefined, steps, '', t))
  for (const ids of [[], [3]]) assert.throws(() => separateAnswers(turns, ids, [a, b], '', t))
  const earlier = [{ question: 'old', answer: 'NO_SOURCE' }, ...turns]
  const scoped = separateAnswers(earlier, undefined, [a, b], undefined, t)
  assert.equal(scoped.shortened, true)
  assert.doesNotMatch(JSON.stringify(scoped), /NO_SOURCE/)
  assert.throws(() => separateAnswers(next([b, b], ['A', 'B']), undefined, [a, b], '', t))
})
test('excerpts and user attachments share the exact downstream material cap', () => {
  const turns = next([a, b], ['A'.repeat(30000), 'B'.repeat(30000)])
  const sharedMaterial = 'S'.repeat(1200)
  const plan = separateAnswers(turns, undefined, [a, b], sharedMaterial, t)
  assert.ok(plan.shortened)
  assert.ok(validMaterials({ ...plan, sharedMaterial }))
  assert.throws(() => separateAnswers(turns, undefined, [a, b], 'S'.repeat(11990), t))
})
