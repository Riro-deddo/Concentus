import assert from 'node:assert/strict'
import test from 'node:test'
import { validate } from '../server/engine.mjs'
import { continueThread, finalAnswer, maxPrompt, maxQuestion, question, threadPrompt } from '../shared/conversation.mjs'
import { searchHistory } from '../shared/history-search.mjs'

const t = (zh) => zh
const label = (s) => s.model
const steps = [{ model: 'a' }, { model: 'b' }]
const done = (output, more) => ({ status: 'done', output, ...more })
const read = ({ prompt }) => JSON.parse(prompt.slice(prompt.indexOf('{"history"'))).history

test('a follow-up uses the reviewed answer, or every independent answer', () => {
  const team = { mode: 'parallel', team: {}, steps, prompt: 'q', results: [done('plan'), done('final', { final: true })] }
  assert.equal(finalAnswer(team, label), 'final')
  assert.equal(finalAnswer({ ...team, results: [done('plan'), { status: 'error' }] }, label), '')
  const compare = { mode: 'parallel', steps, prompt: 'q', results: [done('one'), done('two')] }
  assert.equal(finalAnswer(compare, label), '#1 a\none\n\n#2 b\ntwo')
  assert.equal(finalAnswer({ ...compare, results: [{ status: 'error' }, done('two')] }, label), '#2 b\ntwo')
  assert.equal(finalAnswer({ mode: 'single', steps: [steps[0]], prompt: 'q', results: [done('x')] }, label), 'x')
  assert.equal(continueThread({ ...team, results: [{ status: 'stopped' }] }, label, t), undefined)
})

test('turns accumulate in order and storage drops the oldest first', () => {
  const run = (thread, answer, prompt = 'wrapped') => ({ mode: 'single', steps: [steps[0]], prompt, thread, results: [done(answer)] })
  const first = continueThread(run(undefined, 'A1', 'Q1'), label, t)
  const second = continueThread(run({ question: 'Q2', turns: first }, 'A2'), label, t)
  assert.deepEqual(second, [{ question: 'Q1', answer: 'A1' }, { question: 'Q2', answer: 'A2' }])
  let turns
  for (let i = 0; i < 8; i++) turns = continueThread(run({ question: 'Q' + i, turns: turns ?? [] }, 'x'.repeat(9000)), label, t)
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
      const turns = Array.from({ length: 5 }, (_, i) => ({ question: 'Q' + i, answer: i + char.repeat(9000) }))
      const long = threadPrompt('n'.repeat(size), turns, t)
      assert.equal(long.shortened, true)
      assert.ok(long.prompt.length <= maxPrompt, `${char} ${size} ${long.prompt.length}`)
      assert.equal(read(long).at(-1).question, 'Q4')
      const spec = { mode: 'single', prompt: long.prompt, steps: [{ provider: 'codex' }] }
      assert.equal(validate(spec).prompt, long.prompt)
    }
})

test('history shows and searches the follow-up question, not the quoted context', () => {
  const run = { prompt: 'Q2\n\nquoted secret', thread: { question: 'Q2', turns: [] }, steps: [], results: [] }
  assert.equal(question(run), 'Q2')
  assert.equal(question({ prompt: 'plain' }), 'plain')
  assert.equal(searchHistory([run], 'secret', () => []).matches.length, 0)
  assert.equal(searchHistory([run], 'q2', () => []).matches.length, 1)
})
