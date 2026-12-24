import assert from 'node:assert/strict'
import test from 'node:test'
import { workflow } from '../shared/workflow.mjs'

const suffix = (items) => '\n<concentus-review>' + JSON.stringify(items) + '</concentus-review>'
const a = 'Use one transaction per save.'
const b = 'Wait for an explicit acknowledgement.'
const final = '{"ok":true}'
const decision = { kind: 'adopt', reason: '避免部分提交。', quote: a }
const items = [decision, { kind: 'dispute', reason: '还要考虑失败时序。', quote: b }]
const rows = [{}, { status: 'done', output: a }, { status: 'done', output: b }, {}]

test('an envelope cannot replace an answer, erase later paragraphs or point to ambiguous text', async () => {
  const extra = suffix([decision])
  const literal = 'An example follows.' + extra + '\nAfter the example.'
  assert.equal((await conduct({}, literal)).result.output, literal)
  const only = await conduct({}, extra.trim())
  assert.equal(only.result.status, 'error')
  assert.equal(only.result.final, undefined)
  const live = await conduct({ rounds: 1, live: true, callBudget: 4 }, final + '\r\n   ' + extra.trim())
  assert.equal(live.result.output, final)
  assert.equal(live.stream, final)
  assert.equal(live.result.trace[0].index, 1)
  const repeated = await conduct({}, final + extra, ['Original: ' + a + '\nRevised: ' + a, b])
  assert.equal(repeated.result.trace, undefined)
})

async function conduct(team, answer, drafts = [a, b], prompt = 'Return only JSON') {
  const results = [],
    calls = [],
    stream = []
  const steps = ['codex', 'gemini'].map((provider) => ({ provider, model: '' }))
  const last = 2 * (1 + (team.rounds ?? 0)) + 1
  await workflow(
    { steps, prompt, language: 'en', mode: 'parallel', team: { lead: 0, reviewer: 1, ...team } },
    {
      signal: new AbortController().signal,
      emit(event) {
        results[event.index] = event
        if (event.index === last && event.delta) stream.push(event.delta)
      },
      call({ index, prompt, onDelta }) {
        calls.push({ index, prompt })
        if (index === last) {
          for (const char of answer) onDelta?.(char)
          return answer
        }
        if (index === 0)
          return team.blind ? 'criteria' : '{"tasks":[{"id":1,"task":"A"},{"id":2,"task":"B"}]}'
        return drafts[index - 1] ?? 'Reply number ' + index
      },
    },
  )
  return { result: results[last], calls, stream: stream.join('') }
}

for (const team of [
  {},
  { rounds: 1 },
  { rounds: 1, blind: true },
  { rounds: 1, live: true, callBudget: 4 },
]) {
  test(
    'review keeps strict answer, same call budget and original source rows ' + JSON.stringify(team),
    async () => {
      const { result, calls, stream } = await conduct(team, final + suffix(items))
      assert.equal(result.output, final)
      assert.equal(calls.length, team.callBudget ?? (team.rounds ? 6 : 4))
      assert.match(calls.at(-1).prompt, /<concentus-review>/)
      assert.ok(calls.slice(0, -1).every((c) => !c.prompt.includes('<concentus-review>')))
      if (team.live) assert.equal(stream, final)
      assert.deepEqual(
        result.trace,
        items.map((entry, i) => ({ ...entry, index: i + 1 })),
      )
    },
  )
}
test('quotes must be unique, sent to the reviewer, and grounded again on replay', async () => {
  const { result } = await conduct({}, final + suffix(items), [a + ' ' + b, b])
  assert.equal(result.output, final)
  assert.deepEqual(result.trace, [{ ...decision, index: 1 }])
  const { verifiedTrace } = await import('../shared/review-trace.mjs')
  assert.deepEqual(verifiedTrace(JSON.parse(JSON.stringify(result.trace)), rows), result.trace)
  for (const entry of [
    { ...decision, index: 2 },
    { ...decision, index: 0 },
    { ...decision, index: 3 },
    { ...decision, index: '1' },
    null,
    {},
    { ...decision, kind: 'tested', index: 1 },
  ]) {
    assert.deepEqual(verifiedTrace([entry], rows), [])
  }
  const long = 'x'.repeat(40000) + a + 'y'.repeat(40000)
  assert.equal((await conduct({}, final + suffix(items.slice(0, 1)), [long, b])).result.trace, undefined)
})
test('invalid or absent annotations never convert a model statement to a verified test', async () => {
  for (const extra of [
    '',
    suffix([{ ...decision, kind: 'tested' }]),
    suffix([null]),
    suffix([{ ...decision, quote: 'no real source' }]),
    suffix([{ ...decision, reason: 'x'.repeat(2000) }]),
    '\n<concentus-review>[broken',
  ]) {
    const { result } = await conduct({}, final + extra)
    assert.equal(result.output, final)
    assert.equal(result.trace, undefined)
  }
  const literal = final + suffix(items)
  assert.equal(
    (await conduct({}, literal, undefined, 'Print this literal ' + literal)).result.output,
    literal,
  )
})
