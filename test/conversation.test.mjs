import assert from 'node:assert/strict'
import test from 'node:test'
import { validate } from '../server/engine.mjs'
import {
  continueThread,
  finalAnswer,
  maxPrompt,
  maxQuestion,
  question,
  threadPrompt,
} from '../shared/conversation.mjs'
import { searchHistory } from '../shared/history-search.mjs'

const t = (zh) => zh
const label = (s) => s.model
const steps = [{ model: 'a' }, { model: 'b' }]
const done = (output, more) => ({ status: 'done', output, ...more })
const read = ({ prompt }) => JSON.parse(prompt.slice(prompt.indexOf('{"history"'))).history

test('a follow-up uses the reviewed answer, or every independent answer', () => {
  const team = {
    mode: 'parallel',
    team: {},
    steps,
    prompt: 'q',
    results: [done('plan'), done('final', { final: true })],
  }
  assert.equal(finalAnswer(team, label), 'final')
  assert.equal(finalAnswer({ ...team, results: [done('plan'), { status: 'error' }] }, label), '')
  const compare = { mode: 'parallel', steps, prompt: 'q', results: [done('one'), done('two')] }
  assert.equal(finalAnswer(compare, label), '#1 a\none\n\n#2 b\ntwo')
  assert.equal(finalAnswer({ ...compare, results: [{ status: 'error' }, done('two')] }, label), '#2 b\ntwo')
  assert.equal(
    finalAnswer({ mode: 'single', steps: [steps[0]], prompt: 'q', results: [done('x')] }, label),
    'x',
  )
  assert.equal(continueThread({ ...team, results: [{ status: 'stopped' }] }, label, t), undefined)
})

test('turns accumulate in order and storage drops the oldest first', () => {
  const run = (thread, answer, prompt = 'wrapped') => ({
    mode: 'single',
    steps: [steps[0]],
    prompt,
    thread,
    results: [done(answer)],
  })
  const first = continueThread(run(undefined, 'A1', 'Q1'), label, t)
  const second = continueThread(run({ question: 'Q2', turns: first }, 'A2'), label, t)
  assert.deepEqual(second, [
    { question: 'Q1', answer: 'A1', round: 1 },
    { question: 'Q2', answer: 'A2', round: 2 },
  ])
  let turns
  for (let i = 0; i < 8; i++)
    turns = continueThread(run({ question: 'Q' + i, turns: turns ?? [] }, 'x'.repeat(9000)), label, t)
  assert.equal(turns.at(-1).question, 'Q7')
  assert.ok(JSON.stringify(turns).length < 34_000)
})

test('short history is sent in full, long history always fits the service limit', () => {
  const short = threadPrompt(' next? ', [{ question: 'Q1', answer: 'A1' }], t)
  assert.equal(short.shortened, false)
  assert.ok(short.prompt.startsWith('next?\n'))
  assert.deepEqual(read(short), [{ question: 'Q1', answer: 'A1' }])
  for (const char of ['x', '字', '"\n', '\\', '😀'])
    for (const size of [10, maxQuestion]) {
      const turns = Array.from({ length: 5 }, (_, i) => ({
        question: 'Q' + i,
        answer: i + char.repeat(9000),
      }))
      const long = threadPrompt('n'.repeat(size), turns, t)
      assert.equal(long.shortened, true)
      assert.ok(long.prompt.length <= maxPrompt, `${char} ${size} ${long.prompt.length}`)
      assert.equal(read(long).at(-1).question, 'Q4')
      const spec = { mode: 'single', prompt: long.prompt, steps: [{ provider: 'codex' }] }
      assert.equal(validate(spec).prompt, long.prompt)
    }
})

test('a short or excluded previous turn never costs a complete recent reply its middle', () => {
  const text = '甲'.repeat(2900) + '活动正式日期为五月二日。' + '乙'.repeat(6100)
  const latest = { round: 2, question: '项目资料如下。', answer: text }
  const input = '请根据第二轮的约定给出准确日期。'
  for (const translate of [t, (_, en) => en]) {
    for (const omitted of [true, false]) {
      const old = { round: 1, question: '第一轮', answer: omitted ? 'A'.repeat(9000) : 'A' }
      const result = threadPrompt(input, [old, latest], translate, undefined, {
        excludedRounds: omitted ? [1] : [],
      })
      assert.equal(result.shortened, false)
      assert.equal(result.prompt.length <= maxPrompt, true)
      assert.equal(read(result).length, omitted ? 1 : 2)
      assert.equal(read(result).at(-1).answer, text)
      assert.equal(result.filtered, omitted)
      const compare = comparison([text, 'additional'])
      const shared = threadPrompt(input, [old, ...compare], translate, [1], { excludedRounds: [1] })
      assert.equal(shared.answers[0].text, text)
      assert.equal(shared.shortened, false)
      const filtered = threadPrompt(input, [old, ...compare], translate, [1])
      assert.equal(filtered.answers[0].text, text)
      assert.equal(filtered.filtered, true)
      assert.equal(filtered.shortened, false)
    }
  }
})

test('history shows and searches the follow-up question, not the quoted context', () => {
  const run = { prompt: 'Q2\n\nquoted secret', thread: { question: 'Q2', turns: [] }, steps: [], results: [] }
  assert.equal(question(run), 'Q2')
  assert.equal(question({ prompt: 'plain' }), 'plain')
  assert.equal(searchHistory([run], 'secret', () => []).matches.length, 0)
  assert.equal(searchHistory([run], 'q2', () => []).matches.length, 1)
})

function comparison(outputs) {
  return continueThread(
    {
      mode: 'parallel',
      prompt: 'the original question',
      steps: outputs.map((_, i) => ({ model: 'model-' + (i + 1) })),
      results: outputs.map((text) => (text ? done(text) : { status: 'error' })),
    },
    label,
    t,
  )
}
test('long independent answers each keep a labeled excerpt within the escaped prompt limit', () => {
  const turns = comparison(['first', 'second', 'third', 'fourth'].map((name) => name.repeat(3000)))
  for (const query of ['What about the second?', '字'.repeat(maxQuestion)]) {
    const context = threadPrompt(query, turns, t)
    assert.equal(context.shortened, true)
    assert.ok(context.prompt.length <= maxPrompt)
    const answer = read(context)[0].answer
    for (const name of ['first', 'second', 'third', 'fourth']) assert.ok(answer.includes(name), name)
    assert.deepEqual(context.history, read(context))
    assert.equal(context.answers.map((a) => '#' + a.id + ' ' + a.label + '\n' + a.text).join('\n\n'), answer)
  }
})

test('selection uses original answer numbers and excludes deselected text from later turns', () => {
  const turns = comparison(['private first', null, 'third', 'fourth'])
  const pick = threadPrompt('ask', turns, t, [3, 4])
  assert.equal(read(pick)[0].answer, '#3 model-3\nthird\n\n#4 model-4\nfourth')
  assert.equal(read(threadPrompt('ask', turns, t, [3]))[0].answer, '#3 model-3\nthird')
  assert.doesNotMatch(JSON.stringify(pick), /private first/)
  const more = continueThread(
    { mode: 'single', thread: { turns: pick.history, question: 'ask' }, results: [done('response')] },
    label,
    t,
  )
  assert.doesNotMatch(threadPrompt('again', more, t).prompt, /private first/)
  for (const ids of [[], [2], [1, 2]]) assert.ok(threadPrompt('ask', turns, t, ids).error)
})

test('short answers stay intact, large escaped selections fit, impossible selections are explicit', () => {
  const turns = comparison(['short', '😀"\n'.repeat(9000), 'other'])
  const pick = threadPrompt('x'.repeat(maxQuestion), turns, t)
  assert.ok(pick.prompt.length <= maxPrompt)
  assert.equal(pick.answers[0].text, 'short')
  assert.equal(pick.answers[2].text, 'other')
  assert.ok(pick.answers[1].text.length > 1000)
  const many = comparison(Array(200).fill('hello'.repeat(100)))
  assert.ok(threadPrompt('x'.repeat(maxQuestion), many, t).error)
  assert.equal(threadPrompt('q', many, t, [115]).answers[0].id, 115)
})

test('context sent on later turns excludes every omitted answer and does not duplicate draft metadata', () => {
  const original = 'question '.repeat(500)
  const input = comparison(['discard-A', 'keep-B'])
  input[0].answerOptions.forEach((a) => {
    a.provider = 'codex'
  })
  input[0].question = original
  const first = threadPrompt('again', input, t, [2])
  assert.equal(first.history[0].question, original)
  let history = first.history.map((turn, i) => ({ ...turn, ...first.local[i] }))
  for (let n = 0; n < 3; n++) {
    const next = {
      mode: 'parallel',
      steps: input[0].answerOptions.map(({ provider, model }) => ({ provider, model })),
      thread: { question: 'turn ' + n, turns: JSON.parse(JSON.stringify(history)) },
      results: [done('discard-' + n), done('keep-' + n)],
    }
    const context = threadPrompt('what changed?', continueThread(next, label, t), t, [2])
    assert.deepEqual(read(context), context.history)
    assert.doesNotMatch(JSON.stringify(context), /discard-|answerOptions/)
    assert.ok(context.prompt.includes('keep-B'))
    history = context.history.map((turn, i) => ({ ...turn, ...context.local[i] }))
  }
})
test('failed automatic reviews stay out of answer exports and new context until adopted', () => {
  const rejected = {
    mode: 'single',
    automatic: true,
    reviewInput: 'guided',
    prompt: 'Return only JSON.',
    results: [
      { status: 'done', output: 'first' },
      { status: 'done', output: 'second' },
    ],
  }
  for (const run of [rejected, { ...rejected, automatic: false, results: rejected.results.slice(1) }]) {
    assert.equal(finalAnswer(run, label), '')
    assert.equal(continueThread(run, label, t), undefined)
    assert.equal(finalAnswer({ ...run, acceptedReview: true }, label), 'second')
  }
})
