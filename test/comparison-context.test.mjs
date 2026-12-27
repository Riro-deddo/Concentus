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
  assert.ok(one.filtered)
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
  assert.equal(scoped.filtered, true)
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

function shared(turns, ids, scope) {
  const result = threadPrompt('more', turns, t, ids, scope)
  assert.ifError(result.error)
  assert.deepEqual(
    JSON.parse(result.prompt.slice(result.prompt.indexOf('{"history"'))).history,
    result.history,
  )
  assert.doesNotMatch(result.prompt, /origins|provider|baseline|answerOptions|references/)
  return result.history.map((pair, i) => ({ ...pair, ...result.local[i] }))
}

test('selection narrows even a previously shared round by author, never by answer number or quoted prose', () => {
  const first = next([a, b], ['ALPHA #2 beta\nquoted', 'BETA hidden'])
  const pair = next(
    [a, b],
    ['ALPHA second', 'BETA second'],
    separateAnswers(first, undefined, [a, b], '', t).history,
  )
  const sharedHistory = JSON.parse(JSON.stringify(shared(pair)))
  const third = next([b, a], ['BETA third', 'ALPHA third'], sharedHistory)
  const chosen = shared(third, [2])
  assert.deepEqual(
    chosen.map((x) => x.round),
    [1, 2, 3],
  )
  assert.deepEqual(
    chosen.map((x) => x.references),
    [[1], [1], [2]],
  )
  assert.match(chosen[0].answer, /ALPHA #2 beta\nquoted/)
  assert.doesNotMatch(JSON.stringify(chosen), /BETA/)
  const includeOld = shared(third, [2], { keepShared: true, excludedRounds: [2] })
  assert.deepEqual(
    includeOld.map((x) => x.round),
    [1, 3],
  )
  assert.match(includeOld[0].answer, /BETA hidden/)
  assert.doesNotMatch(JSON.stringify(includeOld), /BETA second|BETA third/)
  const own = separateAnswers(third, [2], [a, b], '', t, [1])
  assert.deepEqual(
    own.history.map((x) => x.round),
    [2, 3],
  )
  assert.match(own.steps[0].material, /ALPHA second.*ALPHA third/s)
  assert.doesNotMatch(own.steps[0].material, /BETA|quoted/)
  assert.equal(own.steps[1].material, undefined)
  assert.doesNotMatch(JSON.stringify(shared(pair, [1], { keepShared: true })), /BETA/)
})

test('after asking one original author, preserve only that author’s prior excerpts on the next follow-ups', () => {
  const first = next([a, b], ['ALPHA', 'BETA'])
  const pair = next(
    [a, b],
    ['second', 'BETA second'],
    separateAnswers(first, undefined, [a, b], '', t).history,
  )
  const onlyA = separateAnswers(pair, [1], [a], '', t)
  function single(history, output) {
    return continueThread(
      {
        mode: 'single',
        steps: [a],
        thread: { question: 'ask', turns: history },
        results: [{ status: 'done', output }],
      },
      (s) => s.model,
      t,
    )
  }
  const third = single(onlyA.history, 'third')
  const fourth = shared(third, undefined, { recipients: [a] })
  const fifth = shared(single(fourth, 'fourth'), undefined, { recipients: [a] })
  assert.deepEqual(
    fifth.map((x) => x.round),
    [1, 2, 3, 4],
  )
  assert.match(JSON.stringify(fifth), /ALPHA.*second.*third.*fourth/)
  assert.doesNotMatch(JSON.stringify(fifth), /BETA/)
  assert.doesNotMatch(JSON.stringify(shared(third, undefined, { recipients: [b] })), /ALPHA|second/)
  assert.doesNotMatch(
    JSON.stringify(shared(single(fourth, 'fourth'), undefined, { recipients: [b] })),
    /ALPHA|second/,
  )
  const back = separateAnswers(
    next([b, a], ['another beta', 'another alpha'], fifth),
    undefined,
    [a, b],
    '',
    t,
  )
  assert.match(back.steps[0].material, /ALPHA.*second.*third.*fourth.*another alpha/s)
  assert.doesNotMatch(back.steps[1].material, /ALPHA|second|third|fourth/)
})

test('unknown shared origins cannot be split and never enter an author-only scope', () => {
  const old = { question: 'legacy', answer: '#1 alpha\nfirst\n\n#2 beta\nother', references: [1, 2] }
  const turns = next([a, b], ['latest', 'latestB'], [old])
  assert.equal(turns.at(-1).round, undefined)
  assert.doesNotMatch(JSON.stringify(shared(turns)), /legacy/)
  assert.doesNotMatch(JSON.stringify(shared(turns, [1])), /legacy/)
  assert.equal(shared(turns, [1], { keepShared: true })[0].answer, old.answer)
  const context = threadPrompt('ask', turns, t, [1], { keepShared: true })
  assert.equal(context.unknownTurns, 1)
  assert.equal(context.local[0].round, undefined)
  assert.doesNotMatch(
    JSON.stringify(shared(turns, [1], { keepShared: true, excludedRounds: [-1] })),
    /legacy/,
  )
  assert.doesNotMatch(JSON.stringify(separateAnswers(turns, [1], [a], '', t)), /legacy/)
  const [broken] = shared(next([a, b], ['first', 'other']))
  broken.answer += 'unattributed'
  assert.doesNotMatch(
    JSON.stringify(shared(next([a, b], ['latest', 'latestB'], [broken]), [1])),
    /first|other|unattributed/,
  )
})

test('0.33.14 isolated records keep known authors and omit missing participants by default on restore', () => {
  const old = {
    question: 'older',
    answer: '#1 alpha\nold first\n\n#2 beta\nold second',
    answerOptions: [
      { ...a, label: 'alpha', text: 'old first', id: 1 },
      { ...b, label: 'beta', text: 'old second', id: 2 },
    ],
  }
  const turns = next([a, b], ['latest', 'latestB'], [old])
  const restored = separateAnswers(turns, [1], [a], '', t)
  assert.match(restored.steps[0].material, /old first.*latest/s)
  assert.doesNotMatch(JSON.stringify(restored), /old second/)
  assert.equal(restored.history[0].round, undefined)
  const singleReply = next([a], ['again'], shared(turns))
  assert.doesNotMatch(JSON.stringify(shared(singleReply)), /old second|latestB/)
  assert.equal(threadPrompt('question', singleReply, t, undefined, { keepShared: true }).otherExcerpts, 2)
  assert.deepEqual(
    shared(singleReply, undefined, { excludedRounds: [-2] }).map((x) => x.question),
    ['older', 'question'],
  )
})
