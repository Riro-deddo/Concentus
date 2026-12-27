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
import { evidenceReport } from '../shared/evidence.mjs'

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

test('clipped quantities send matching drafts through a counterexample check in both languages', async () => {
  for (const [language, quote, label] of [
    ['zh', '112单，所有包裹已全部签收。', '依据：'],
    ['en', '112 orders in the third week.', 'Evidence: '],
  ]) {
    const input = { ...auto(), language, sharedMaterial: '[notes]\n' + quote }
    for (const text of [quote, quote.slice(1)]) {
      const draft = 'Order count\n' + label + '“' + text + '”'
      const { calls, results } = await run(input, ({ index }) => (index <= 2 ? draft : pass))
      const verified = text === quote
      assert.equal(calls.length, verified ? 3 : 4)
      assert.equal(evidenceReport({ ...input, results }).sources, verified ? 1 : 0)
    }
  }
})

test('empty issue variants agree across drafts while substantive concerns keep a review slot', async () => {
  const input = { ...auto(), sharedMaterial: excerpt }
  const draft = 'Use the east gate.\nEvidence: “' + excerpt + '”'
  for (const line of [
    '未决：暂无',
    '**未决**：无',
    '- 未决：无',
    '- Open issues: None.',
    '未决事项：暂无',
    '1. **Open issue:** none',
    '未决 ：无。',
    '无未决问题。',
    '未决：无未决问题。',
    'Open issue: No unresolved questions.',
    'I have no open issues.',
  ]) {
    const { calls } = await run(input, ({ index }) =>
      index === 1 ? draft : index === 2 ? draft + '\n' + line : pass,
    )
    assert.equal(calls.length, 3, line)
  }
  for (const line of ['未决：暂无依据证明交付', 'Open issue: None of these statements are verified.']) {
    const { calls } = await run(input, ({ index }) => (index <= 2 ? draft + '\n' + line : pass))
    assert.equal(calls.length, 4, line)
  }
})

test('a file label, URL or example is not a grounded citation for early review', async () => {
  const name = '2026年度西区货物验收计划汇总表.md'
  const url = 'https://example.org/orders/2026'
  const input = { ...auto(), sharedMaterial: '[' + name + ']\n' + excerpt + '\n' + url }
  for (const line of [
    'Evidence: “' + name + '”',
    '依据：“' + url + '”',
    '~~~\nEvidence: “' + excerpt + '”\n~~~',
  ]) {
    const { calls } = await run(input, ({ index }) => (index <= 2 ? 'East gate.\n' + line : pass))
    assert.equal(calls.length, 4, line)
  }
  const { calls } = await run(input, () => 'East gate.\nEvidence: “' + excerpt + '”')
  assert.equal(calls.length, 3)
})

test('Auto and the timeline distinguish a task echo from explicit passages and attachments', async () => {
  const question = '请比较两种方案，核对本周签收情况。'
  const body = '第三周到货记录共有十二单，全部签收。'
  for (const [prompt, quote, sharedMaterial, expected, promptIds] of [
    [question, question, undefined, 4, []],
    [question + body, body, undefined, 4, []],
    [question + '\n资料：' + body, question, undefined, 4, []],
    [question + '\n资料：' + body, body, undefined, 3, [1]],
    [question + '\nMaterial: ' + excerpt, excerpt, undefined, 3, [1]],
    [question, body, '[orders]\n' + body, 3, []],
  ]) {
    const input = { ...auto(), prompt, sharedMaterial }
    const { results, calls } = await run(input, ({ index }) =>
      index <= 2 ? '同意签收。\n依据：“' + quote + '”' : pass,
    )
    const report = evidenceReport({ ...input, results })
    assert.equal(calls.length, expected, prompt)
    assert.equal(report.sources, expected === 3 ? 1 : 0, prompt)
    assert.deepEqual(report.promptIds ?? [], promptIds)
  }
})

test('Markdown presentation changes neither source matching nor the decision to investigate', async () => {
  const input = { ...auto(), sharedMaterial: excerpt }
  for (const label of ['**依据**：', '- 依据：', '1. **Evidence:** ', '* __Evidence__ : ']) {
    const { results, calls } = await run(input, ({ index }) =>
      index <= 2
        ? 'Gate A\n' + (index === 1 ? '依据：' : label) + '“' + excerpt + '”\n~~~\n未决：示例\n~~~'
        : pass,
    )
    assert.equal(calls.length, 3, label)
    const stage = evidenceReport({ ...input, results }).stages[0]
    assert.equal(stage.excerpts.length, 2)
    assert.equal(stage.notes.length, 0)
  }
  const { calls } = await run(input, ({ index }) =>
    index <= 2 ? 'Gate A\nEvidence: ' + excerpt + '\n~~~\nreturn ' + index + '\n~~~' : pass,
  )
  assert.equal(calls.length, 4)
})

test('manual budget larger than available turns also states the executable cap in both languages', async () => {
  const input = spec(2, { live: true, rounds: 1, callBudget: 12 })
  const { review } = await run(input, ({ index }) => 'Reply ' + index)
  assert.match(review.stop, /Occupied 6 of 12 discussion slots.*Effective limit 6/)
  const zh = runMessage(review.stop, 'zh')
  assert.match(zh, /已占用 6 \/ 12 个讨论步骤。.*可执行上限 6/)
  assert.equal(runMessage(zh, 'en'), review.stop)
})

test('different quotations under a common heading reserve a focused check when possible', async () => {
  for (const [a, b] of [
    ['本周六预约观众上午九点开始入场。', '本周六预约观众下午两点开始入场。'],
    ['The venue admits 45 guests.', 'The venue admits 54 guests.'],
    ['Access to the garden is permitted.', 'Access to the garden is not permitted.'],
  ])
    for (const extra of [0, 1]) {
      const input = { ...auto(2, extra), sharedMaterial: a + '\n' + b }
      const { calls, results } = await run(input, ({ index }) =>
        index > 2 ? pass : 'Opening information\nEvidence: “' + (index === 1 ? a : b) + '”',
      )
      assert.equal(calls.length, 3 + extra)
      if (extra) assert.match(calls[2].prompt, /Counterexample check/)
      else assert.match(results.at(-1).note, /quotations differ/i)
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

test('Matching independent drafts pay for one challenge before a quiet handoff to review', async () => {
  for (const [language, reply] of [
    ['en', pass],
    ['en', 'Reply to #1:\r\nEast gate'],
    ['en', 'Reply to #1: Agreed. Nothing else to add.'],
    ['zh', '回应 #1：同意，暂无其他补充。'],
  ]) {
    const input = { ...spec(4, { live: true, callBudget: 14 }), language }
    const { calls, review, results } = await run(input, ({ index }) => (index <= 4 ? 'East gate' : reply))
    assert.deepEqual(
      calls.map((r) => r.index),
      [0, 1, 2, 3, 4, 6, 13],
    )
    assert.match(calls[5].prompt, /Counterexample check|反例审查/)
    assert.equal(results[6].status, 'skipped')
    assert.equal(results[6].attempted, true)
    assert.equal(results[5].attempted, undefined)
    assert.equal(review.messages.length, 4)
    assert.equal(review.unanimous, false)
    assert.match(runMessage(review.stop, 'en'), /no new points/i)
    assert.match(runMessage(review.stop, 'zh'), /没有新增观点/)
  }
})

test('A published objection reopens matching drafts, even after an agreement phrase', async () => {
  for (const concern of [
    'Agreed. Nothing else to add.\nOpen issue: Weekend times are uncertain.',
    '同意，暂无补充。不过我仍有保留，周末开放时间存疑。',
  ]) {
    const input = spec(3, { live: true, callBudget: 10 })
    const { calls, review } = await run(input, ({ index }) =>
      index <= 3 ? 'Gate A' : index === 5 ? concern : agree,
    )
    assert.equal(review.unanimous, false)
    assert.equal(review.messages[3].report, concern)
    const readers = calls.slice(5, -1)
    assert.deepEqual(
      readers.map((r) => r.index),
      [4, 6],
    )
    assert.ok(readers.every((r) => packet(r).messages.at(-1).report === concern))
  }
})

test('Never batch away distinct proposals, concerns, missing context or recipient-only materials', async () => {
  for (const [one, two, attachment] of [
    ['Gate A', 'Gate B'],
    ['Gate A?', 'Gate A?'],
    ['Open issue: hours', 'Open issue: hours'],
    ['apply()\n    next()', 'apply()\n  next()'],
    ['X'.repeat(65_000), 'X'.repeat(65_000)],
    ['Same', 'Same', 'Private source'],
  ]) {
    const input = spec(2, { live: true, callBudget: 8 })
    if (attachment) input.steps[0].material = attachment
    const { calls, review } = await run(input, ({ index }) => (index === 1 ? one : index === 2 ? two : pass))
    assert.equal(calls.length, 6)
    assert.equal(review.unanimous, false)
    assert.equal(review.messages.length, 2)
  }
})

test('Resume never pays again for a completed quiet probe or treats it as a vote', async () => {
  const input = spec(3, { live: true, callBudget: 11 })
  const { results } = await run(input, ({ index }) => (index <= 3 ? 'Gate A' : pass))
  // Interrupt after the probe settles but before the dispatcher skips unused slots.
  for (const [i, row] of results.entries()) {
    if (i > 3 && i !== 5) results[i] = { status: 'pending' }
  }
  const resumeTeam = teamCheckpoint({ ...input, results })
  assert.equal(resumeTeam.reviewOnly, undefined)
  assert.deepEqual(resumeTeam.quiet, [{ index: 5, seenThrough: 3 }])
  const restored = await run({ ...input, resumeTeam }, () => assert.fail('unnecessary replay'))
  assert.deepEqual(
    restored.calls.map((c) => c.index),
    [10],
  )
  assert.equal(restored.review.unanimous, false)
  assert.equal(restored.results[5].carried, true)
  assert.match(restored.review.stop, /Occupied 6 of 11 discussion slots including reused steps/)
})

test('Auto stops on a multiline echo of an existing concern without losing the concern', async () => {
  const issue = 'Open issue: Closing time is unverified.'
  const { calls, review, results } = await run(auto(3), ({ index }) =>
    index <= 3 ? (index === 1 ? issue : 'Use gate A') : 'Reply to #1:\n' + issue,
  )
  assert.equal(calls.length, 5)
  assert.equal(results[5].duplicateOf, 1)
  assert.equal(review.messages[0].report, issue)
  assert.equal(review.unanimous, false)
  assert.match(results.at(-1).note, /concerns for review/)
})

test('Fixed rounds stop when a second exchange cycles back to the independent drafts', async () => {
  const { calls, review } = await run(
    spec(2, { rounds: 3 }),
    ({ index }) => ['', 'Use A', 'Use B', 'Try C', 'Try D', 'Reply to #2:\nUse B', '暂无新观点。'][index],
  )
  assert.equal(calls.length, 8)
  assert.equal(review.exchanges.length, 2)
  assert.match(review.exchanges.at(-1).stop, /no new points/)
})

test('New early stops do not discard a later objection saved by a previous version', async () => {
  const input = spec()
  const tasks = ['a', 'b']
  const saved = [
    assignmentText(tasks),
    'Use gate A',
    'Use gate B',
    'No further comments.',
    'Nothing more to add.',
    'Open issue: gate A closes at noon.',
    'Check the Saturday schedule.',
  ]
  const resumeTeam = { tasks, rows: saved.map((output, index) => ({ index, output })) }
  const { calls, review } = await run({ ...input, resumeTeam }, () => assert.fail('unexpected retry'))
  assert.deepEqual(
    calls.map((r) => r.index),
    [7],
  )
  assert.equal(review.exchanges[1].replies[0].report, saved[5])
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
