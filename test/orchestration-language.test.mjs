import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { execute, validate } from '../server/engine.mjs'
import { sampleTask, sampleAnswer } from '../shared/sample-task.mjs'
import { sampleDiscussion } from '../shared/sample-discussion.mjs'
import { workflow } from '../shared/workflow.mjs'
import { relayPrompt } from '../shared/relay.mjs'

const steps = Array.from({ length: 9 }, (_, i) => ({ provider: 'codex', model: 'model-' + i }))
const en = { mode: 'parallel', language: 'en', steps: steps.slice(0, 2), prompt: 'Plan a book club.' }
const team = { lead: 0, reviewer: 1 }
const live = { ...team, rounds: 2, live: true, callBudget: 8 }
const agree = '<concentus-agree/>'
const pass = '<concentus-pass/>'
const han = /\p{Script=Han}/u
const noChinese = (data) => assert.doesNotMatch(JSON.stringify(data), han)

async function run(spec, answer) {
  const calls = []
  const rows = []
  await workflow(validate(spec), {
    signal: new AbortController().signal,
    emit(event) {
      rows[event.index] = event
    },
    async call(args) {
      calls.push(args)
      await setImmediate()
      return answer(args)
    },
  })
  return { calls, rows }
}

test('request languages are optional, strictly validated and never inferred from a task or provider', () => {
  for (const language of ['en', 'zh']) assert.equal(validate({ ...en, language }).language, language)
  const { language, ...legacy } = en
  assert.ok(!Object.hasOwn(validate(legacy), 'language'))
  for (const language of ['EN', 'en-US', '', [], null, false, 1, {}])
    assert.throws(() => validate({ ...en, language }), /中文或英文/)
})

test('concurrent English and Chinese tasks keep their own plans, reply controls and consensus notes', async () => {
  const answer = ({ index }) =>
    index === 0 ? 'bad plan' : index < 3 ? 'Proposal ' + index : index === 7 ? 'Complete' : agree
  const [english, chinese, legacy] = await Promise.all([
    run({ ...en, team: live }, answer),
    run({ ...en, team: live, language: 'zh' }, answer),
    run({ ...en, team: live, language: undefined }, answer),
  ])
  noChinese(english)
  assert.match(english.calls[0].prompt, /"id":1,"task":/)
  assert.match(english.rows[0].note, /default discussion/)
  assert.match(english.calls[3].prompt, /Reply to #2/)
  assert.ok(english.calls[3].prompt.includes(agree) && english.calls[3].prompt.includes(pass))
  assert.match(english.calls.at(-1).prompt, /"unanimous":true/)
  assert.match(english.rows.at(-1).note, /reached consensus.*6 of 8 discussion slots/)
  for (const other of [chinese, legacy]) {
    assert.match(other.calls[0].prompt, /主持讨论/)
    assert.match(other.calls[3].prompt, /回应 #2/)
    assert.match(other.rows.at(-1).note, /全体已达成共识/)
  }
})

test('English reply headers, repeated points and simple assent do not create votes', async () => {
  const { rows, calls } = await run(
    { ...en, team: live },
    ({ index }) =>
      [
        'bad plan',
        'Use a map.',
        'Pick a street.',
        'Reply to #2, Use a map!',
        'Reply to #1 — I agree.',
        null,
        null,
        'Reviewed',
      ][index],
  )
  noChinese({ rows, calls })
  assert.match(rows[3].note, /repeated/)
  assert.match(rows[4].note, /Nothing to add/)
  assert.match(calls.at(-1).prompt, /"unanimous":false/)
  assert.match(rows[7].note, /No new points/)
})

test('large English round-based and assigned tasks keep JSON structure, fallback directions and truncation notices', async () => {
  for (const rounds of [0, 2]) {
    const result = await run({ ...en, steps, team: { ...team, rounds } }, ({ index }) =>
      index === 0
        ? 'bad plan'
        : index === 1
          ? 'First ' + 'x'.repeat(80000) + ' end'
          : index === 3
            ? null
            : 'Answer ' + index,
    )
    noChinese(result)
    const { rows, calls } = result
    assert.equal(rows.at(-1).final, true)
    assert.match(rows.at(-1).note, /No response from #3/)
    assert.match(rows[9].assignment, /distinct example/)
    assert.match(calls.at(-1).prompt, /middle omitted/)
    if (rounds) assert.match(calls[10].prompt, /round 1 of 2/)
  }
})

test('English relay preserves the exact handoff protocol and original user language', async () => {
  const spec = { ...en, mode: 'relay', tokenLimit: 1024, steps: steps.slice(0, 3) }
  const { calls, rows } = await run(spec, ({ index }) =>
    index
      ? 'Pick a landmark.'
      : 'Take a walk.\n<concentus-handoff>{"progress":"Opening","next":"Location"}</concentus-handoff>',
  )
  noChinese({ calls, rows })
  assert.equal(calls.length, 2)
  assert.match(calls[0].prompt, /870 tokens/)
  assert.match(calls[0].prompt, /<concentus-handoff>\{"progress":/)
  assert.match(calls[1].prompt, /Take a walk\./)
  assert.match(rows[0].note, /Progress · Opening\nNext · Location/)
  assert.equal(rows[1].output, 'Take a walk.\n\nPick a landmark.')
  assert.match(rows[2].note, /complete/)
  const original = '请用德语作答'
  const mixed = await run({ ...spec, prompt: original }, () => original)
  assert.match(mixed.calls[0].prompt, /language requested by the user/)
  assert.match(mixed.calls[0].prompt, /请用德语作答/)
  assert.equal(mixed.rows[0].output, original)
  const legacy = relayPrompt(spec, 1, 'First draft')
  noChinese(legacy)
  assert.match(legacy, /First draft/)
})

test('English rehearsal samples cover individual answers, group reports, relay and all discussion rounds', async () => {
  const spec = { ...en, steps, demo: true }
  const examples = []
  for (const rounds of [0, 3]) {
    for (const live of [false, true]) {
      const group = { ...spec, team: { ...team, rounds, live } }
      for (let i = 0; i <= steps.length * (rounds + 1) + 1; i++) {
        const speaker = (i % steps.length) + 1
        examples.push(rounds ? sampleDiscussion(group, i, speaker) : sampleTask(group, i))
      }
    }
  }
  examples.push(
    sampleAnswer({ ...spec, mode: 'relay' }, 1, 'first'),
    sampleTask(spec, 0),
    sampleTask(spec, 1),
  )
  noChinese(examples)
  assert.ok(examples.every((text) => text && !text.includes('undefined')))
  const events = []
  await execute(validate({ ...en, demo: true }), {
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    invoke: () => assert.fail('Offline demo must not invoke a provider'),
  })
  noChinese(events)
  assert.equal(events.filter((row) => row.output?.includes('Offline demo')).length, 2)
})

test('engine passes language to English CLI tasks only, without changing direct user prompts', async () => {
  for (const language of ['en', 'zh', undefined]) {
    for (const group of [undefined, team]) {
      const spec = validate({ ...en, language, team: group })
      const calls = []
      await execute(spec, {
        signal: new AbortController().signal,
        emit: () => {},
        invoke: async (args) => {
          calls.push(args)
          return 'Done'
        },
      })
      assert.equal(calls.length, group ? 4 : 2)
      for (const args of calls) {
        if (language === 'en') assert.equal(args.language, 'en')
        else assert.ok(!Object.hasOwn(args, 'language'))
        if (!group) assert.equal(args.prompt, en.prompt)
      }
    }
  }
})

test('English notes distinguish budget, abstention, empty output, and exhaustion of the relay', async () => {
  const budget = await run({ ...en, team: { ...live, callBudget: 4 } }, ({ index }) => 'Answer ' + index)
  assert.match(budget.rows.at(-1).note, /Call budget reached/)
  const silent = await run({ ...en, team: live }, ({ index }) =>
    index === 0 ? 'bad plan' : index === 1 ? '' : 'Other ' + index,
  )
  assert.match(silent.rows[1].error, /returned no text/)
  const none = await run({ ...en, team: live }, ({ index }) => (index === 0 ? 'bad plan' : pass))
  assert.match(none.rows.at(-1).note, /No valid proposals/)
  const next = await run({ ...en, mode: 'relay', tokenLimit: 512 }, () => ({ text: 'abc', limited: true }))
  assert.match(next.rows[1].error, /unfinished/)
  noChinese([budget, silent, none, next])
})
