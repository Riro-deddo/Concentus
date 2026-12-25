import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { workflow } from '../shared/workflow.mjs'
import {
  assignmentText,
  teamCheckpoint,
  teamRemaining,
  validateTeamCheckpoint,
} from '../shared/team-checkpoint.mjs'
import { runMessage } from '../shared/run-messages.mjs'

const agree = '<concentus-agree/>'
const pass = '<concentus-pass/>'
const excerpt = 'The city closes the west gate at noon.'
const leadText = 'LEAD_ONLY_AFTER_ALL_DRAFTS'
const packet = ({ prompt }) => JSON.parse(prompt.split('\n').at(-1))

function spec(n = 2, team = {}) {
  return {
    mode: 'parallel',
    prompt: 'Which gate should we use?',
    language: 'en',
    steps: Array.from({ length: n }, (_, i) => ({ provider: 'codex', model: 'model-' + i })),
    team: { lead: 0, reviewer: n - 1, independent: true, rounds: 2, ...team },
  }
}

function auto(n = 2, extra = 3) {
  return spec(n, { live: true, auto: true, callBudget: n + 2 + extra })
}

async function run(input, respond, signal = new AbortController().signal) {
  const calls = [],
    results = []
  const n = input.steps.length
  const final = n * (1 + input.team.rounds) + 1
  await workflow(input, {
    signal,
    emit(row) {
      results[row.index] = row
    },
    call(args) {
      calls.push(args)
      if (!args.index) {
        assert.equal(!!input.team.auto, false)
        return input.team.blind
          ? leadText
          : JSON.stringify({
              tasks: input.steps.map((_, i) => ({ id: i + 1, task: leadText + i })),
            })
      }
      if (args.index === final) return 'Final answer'
      return respond(args)
    },
  })
  assert.equal(results.length, final + 1)
  assert.ok(Array.from(results).every((r) => r && ['done', 'error', 'skipped'].includes(r.status)))
  assert.equal(calls.at(-1).index, final)
  if (input.team.live) {
    const slots = results.filter((r) => r.attempted)
    const budget = input.team.callBudget - (input.team.auto ? 1 : 0)
    assert.ok(slots.length <= budget)
    assert.equal(slots.filter((r) => !r.carried).length, calls.length)
    assert.ok(
      results.at(-1).note.includes(slots.length + (input.language === 'en' ? ' of ' : ' / ') + budget),
    )
  }
  return { calls, results, review: packet(calls.at(-1)) }
}

for (const [name, team] of Object.entries({
  live: { live: true, callBudget: 6 },
  fixed: { rounds: 1 },
  blind: { blind: true, rounds: 1 },
})) {
  test(name + ' withholds opening guidance and waits for the last independent draft', async () => {
    const gate = Promise.withResolvers()
    const observed = []
    const pending = run(spec(3, team), (args) => {
      observed.push(args)
      return args.index === 3 ? gate.promise : 'Draft ' + args.index
    })
    await setImmediate()
    assert.deepEqual(
      observed.map((a) => a.index),
      [1, 2, 3],
    )
    assert.equal(new Set(observed.map((a) => a.prompt)).size, 1)
    assert.match(observed[0].prompt, /Independent draft/)
    assert.doesNotMatch(observed[0].prompt, /LEAD_ONLY|Draft [12]|participant #|criteria/)
    gate.resolve('Open issue: The gate might close early.')
    const { calls, review } = await pending
    for (const { prompt } of calls) {
      assert.match(prompt, /Material 1/)
      assert.match(prompt, /Never disclose original filenames/)
      assert.match(prompt, /non-sensitive passages the user has authorized for sharing/)
    }
    const replies = calls.slice(4, -1)
    assert.ok(replies.some((a) => a.prompt.includes('Counterexample check')))
    for (const a of [...replies, calls.at(-1)]) assert.match(a.prompt, /LEAD_ONLY_AFTER_ALL_DRAFTS/)
    if (team.live) {
      assert.equal(replies.length, 1)
      assert.equal(replies[0].replyTo, 3)
      assert.equal(replies[0].seenThrough, 3)
      assert.equal(review.unanimous, false)
    }
    if (team.blind) {
      for (const a of replies) {
        const { answers } = packet(a)
        assert.equal(answers.length, 2)
        assert.ok(answers.every((ans) => !('id' in ans)))
      }
    }
  })
}

test('Auto preserves duplicate opening authors and checks unsupported agreement only once', async () => {
  const { calls, review, results } = await run(auto(), ({ index }) => (index <= 2 ? 'East gate' : pass))
  assert.equal(results[0].attempted, false)
  assert.equal(results[0].status, 'done')
  assert.equal(calls.length, 4)
  assert.match(calls[2].prompt, /Counterexample check/)
  assert.deepEqual(review.messages.map((m) => m.id).sort(), [1, 2])
  assert.equal(review.unanimous, false)
  assert.ok(results.slice(1, 3).every((m) => m.output === 'East gate'))
  assert.ok(!results.at(-1).note.includes('consensus'))
})

test('Auto skips peers only for matching quoted inputs, never declaring facts established', async () => {
  const input = { ...auto(), sharedMaterial: excerpt }
  const draft = 'Use the east gate.\nEvidence: “' + excerpt + '”'
  const { calls, review } = await run(input, () => draft)
  assert.deepEqual(
    calls.map((a) => a.index),
    [1, 2, 7],
  )
  assert.equal(review.unanimous, false)
  assert.match(review.stop, /does not establish accuracy/)
  for (const alternative of [
    draft.replace('noon', 'dusk'),
    draft.replace('east', 'west'),
    draft.replace('\n', '\nBut do not use the east gate after noon.\n'),
    draft + '\nOpen issue: Timing uncertain.',
  ]) {
    const result = await run(input, ({ index }) => (index === 1 ? draft : index === 2 ? alternative : pass))
    assert.equal(result.calls.length, 4)
  }
})

test('Auto protects a minority claim on one spare slot and always reserves the final call', async () => {
  for (const extra of [0, 1]) {
    const { calls, review } = await run(auto(4, extra), ({ index }) =>
      index === 3 ? 'West gate' : 'East gate',
    )
    assert.equal(calls.length, 5 + extra)
    assert.ok(review.stop.includes('Call budget reached'))
    if (extra) {
      assert.equal(calls[4].replyTo, 3)
      assert.notEqual(calls[4].stepIndex, 2)
      assert.match(calls[4].prompt, /Counterexample check/)
    }
  }
})

test('A further substantive concern gets a third distinct respondent, never a repeat poll', async () => {
  const input = { ...auto(3), language: 'zh' }
  const { calls, results, review } = await run(input, ({ index }) =>
    index <= 3 ? '走东门' : '未决：时间冲突 ' + index,
  )
  assert.equal(calls.length, 7)
  assert.equal(calls[4].replyTo, calls[3].stepIndex + 1)
  assert.equal(calls[5].replyTo, calls[4].stepIndex + 1)
  assert.equal(new Set(calls.slice(3, 6).map((a) => a.stepIndex)).size, 3)
  assert.match(calls[3].prompt, /反例审查/)
  assert.match(results.at(-1).note, /达到调用预算/)
  assert.match(runMessage(results.at(-1).note, 'en'), /No unanimous agreement recorded/)
  assert.equal(review.unanimous, false)
})

test('A quiet follow-up stops Auto before the third slot and preserves the outstanding concern', async () => {
  let check = 0
  const { calls, results } = await run(auto(3), ({ index }) =>
    index <= 3 ? 'East gate' : ++check === 1 ? 'Open issue: Holiday schedules unavailable.' : pass,
  )
  assert.equal(calls.length, 6)
  assert.equal(check, 2)
  assert.match(runMessage(results.at(-1).note, 'zh'), /未计作全体共识/)
})

test('Even explicit approvals cannot erase an open issue or turn a failed response into a vote', async () => {
  const input = spec(2, { live: true, callBudget: 8 })
  for (const objection of [
    'Open issue: weekend hours unknown.',
    'I disagree with the proposed time.',
    'I do not agree with the proposed time.',
    null,
  ]) {
    const { calls, review } = await run(input, ({ index }) =>
      index === 1 ? objection : index === 2 ? 'West gate' : agree,
    )
    assert.equal(review.unanimous, false)
    assert.doesNotMatch(review.stop, /consensus/)
    assert.equal(calls.length, objection ? 6 : 4)
  }
})

test('Independent rounds stop when echoes or explicit passes add no substance', async () => {
  const { calls, results, review } = await run(
    spec(),
    ({ index }) => ['', 'East gate', 'West gate', 'Nothing to add.', 'Reply to #1: East gate'][index],
  )
  assert.equal(calls.length, 6)
  assert.equal(review.exchanges.length, 1)
  assert.match(results[5].note, /no new points/)
  assert.match(results[7].note, /no new points/)
})

test('Manual live agreement needs every affirmative vote even when independent answers match', async () => {
  const input = spec(2, { live: true, callBudget: 8 })
  for (const vote of [agree, pass]) {
    const { review, results } = await run(input, ({ index }) =>
      index <= 2 ? 'East gate' : index === 3 ? vote : agree,
    )
    assert.equal(review.unanimous, vote === agree)
    assert.equal(review.messages.length, 2)
    assert.equal(results[1].sequence, 1)
    assert.equal(results[2].sequence, 2)
  }
})

test('Auto replay keeps local opening, exact positions and quiet turns without paying twice', async () => {
  const input = auto()
  const { results } = await run(input, ({ index }) => (index <= 2 ? 'Gate ' + index : pass))
  results[7] = { status: 'error' }
  const resumeTeam = teamCheckpoint({ ...input, results })
  assert.equal(resumeTeam.reviewOnly, true)
  const resumed = await run({ ...input, resumeTeam }, () => assert.fail('unnecessary replay'))
  assert.deepEqual(
    resumed.calls.map((c) => c.index),
    [7],
  )
  assert.equal(resumed.results[0].carried, true)
  assert.equal(resumed.results[0].attempted, false)
})

test('Auto does not start or publish an opening when pre-aborted or the budget is invalid', async () => {
  const input = auto()
  const deny = () => assert.fail('unexpected activity')
  await assert.rejects(workflow(input, { signal: AbortSignal.abort(), call: deny, emit: deny }), {
    name: 'AbortError',
  })
  input.team.callBudget = 3
  await assert.rejects(
    workflow(input, { signal: new AbortController().signal, call: deny, emit: deny }),
    /预算/,
  )
})

test('An independent checkpoint cannot move a draft behind a reply, while old live chronology still loads', () => {
  const input = spec(3, { live: true, callBudget: 8 })
  const tasks = ['a', 'b', 'c']
  const data = {
    tasks,
    rows: [
      { index: 0, output: assignmentText(tasks) },
      { index: 1, output: 'one', sequence: 1 },
      { index: 2, output: 'two', sequence: 2 },
      { index: 3, output: 'three', sequence: 4 },
      { index: 4, output: 'reply', seenThrough: 2, replyTo: 2, sequence: 3 },
    ],
  }
  assert.throws(() => validateTeamCheckpoint(data, input), /Invalid/)
  delete input.team.independent
  assert.equal(validateTeamCheckpoint(data, input), data)
})

test('Auto does not turn a failed opening into a late proposal or let the local scope be rewritten', async () => {
  const input = auto(3)
  const { results } = await run(input, ({ index }) => {
    if (index === 2) throw Error('unavailable')
    return index <= 3 ? 'East gate' : 'Check the clock'
  })
  results[10] = { status: 'error' }
  const resumeTeam = teamCheckpoint({ ...input, results })
  assert.equal(resumeTeam.reviewOnly, true)
  assert.deepEqual(resumeTeam.quiet, [{ index: 2, seenThrough: 0 }])
  const { calls, review } = await run({ ...input, resumeTeam }, () => assert.fail('unexpected retry'))
  assert.deepEqual(
    calls.map((a) => a.index),
    [10],
  )
  assert.deepEqual(review.missing, [2])
  resumeTeam.tasks[1] = 'Injected assignment'
  resumeTeam.rows[0].output = assignmentText(resumeTeam.tasks)
  assert.throws(() => validateTeamCheckpoint(resumeTeam, input), /Invalid/)
})

test('The preflight candidate pool excludes impossible repeat polls but reserves the real final index', () => {
  assert.deepEqual(teamRemaining(auto(2), { rows: [] }), [1, 2, 3, 4, 7])
  assert.deepEqual(teamRemaining({ ...auto(2), limits: { calls: 3 } }, { rows: [] }), [1, 2, 7])
})

test('Auto restores a published objection and uses the one remaining check and reserved review only', async () => {
  const input = auto(3, 2)
  const results = Array.from({ length: 11 }, () => ({ status: 'pending' }))
  const controller = new AbortController()
  const paid = []
  await assert.rejects(
    workflow(input, {
      signal: controller.signal,
      emit(row) {
        results[row.index] = row
        if (row.status === 'done' && row.index > 3) controller.abort()
      },
      call({ index }) {
        paid.push(index)
        return index <= 3 ? 'East gate' : 'Open issue: Morning access unavailable.'
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(paid.length, 4)
  const resumeTeam = teamCheckpoint({ ...input, results })
  assert.equal(resumeTeam.rows.length, 5)
  const { calls, review } = await run({ ...input, resumeTeam }, () => 'Open issue: Schedule is missing.')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].seenThrough, 4)
  assert.equal(calls[0].replyTo, paid.at(-1) - 3)
  assert.ok(!paid.includes(calls[0].index))
  assert.equal(calls[1].index, 10)
  assert.match(review.stop, /Occupied 6 of 6 discussion slots including reused steps/)
  assert.equal(review.unanimous, false)
})
