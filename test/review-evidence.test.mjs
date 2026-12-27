import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewInstructions, reviewResult, verifiedTrace } from '../shared/review-trace.mjs'
import { evidenceReport } from '../shared/evidence.mjs'
import { focusDrafts } from '../shared/deliberation.mjs'
import { allocateMaterials } from '../shared/materials.mjs'
import { translator } from '../shared/language.mjs'
import { workflow } from '../shared/workflow.mjs'
import { assignmentText, teamCheckpoint } from '../shared/team-checkpoint.mjs'
import { execute, validate } from '../server/engine.mjs'

const before = 'Use the Saturday time slot.'
const basis = 'The hall is closed on Saturdays.'
const counter = 'Check the Sunday schedule.'
const after = 'Confirm Sunday availability first.'
const reason = 'The weekly closure rules out Saturday.'
const critique = { kind: 'dispute', quote: basis, counter: before, reason, basis, before, after }
const done = (output, meta = {}) => ({ status: 'done', output, ...meta })
const footer = (items) => '\n<concentus-review>' + JSON.stringify(items) + '</concentus-review>'
function record() {
  return {
    language: 'en',
    team: { lead: 0, reviewer: 1, rounds: 1, independent: true },
    steps: [
      { provider: 'codex', model: 'x' },
      { provider: 'gemini', model: 'y' },
    ],
    sharedMaterial: '[notice.txt]\n' + basis,
    results: [
      done('Plan', { tasks: ['One', 'Two'] }),
      done(before),
      done(before),
      done(counter),
      done(basis),
      done(after, { final: true, trace: [{ ...critique, index: 4 }] }),
    ],
  }
}

test('adoption with no opposing quote respects negation and numeric boundaries', () => {
  for (const [quote, opposite] of [
    ['建议周五发布新版。', '不建议周五发布新版。'],
    ['recommend a Friday launch.', 'do not recommend a Friday launch.'],
    ['12 orders', '112 orders'],
    ['12 orders', '-12 orders'],
  ]) {
    for (const [a, b] of [
      [quote, opposite],
      [opposite, quote],
    ]) {
      const run = record()
      run.results[1].output = a
      run.results[2].output = b
      run.results.at(-1).trace = verifiedTrace(
        [{ kind: 'adopt', quote, reason }],
        run.results,
        true,
        true,
        run,
      )
      const [item] = evidenceReport(run).items
      assert.deepEqual(item.origins, [a === quote ? 1 : 2], quote)
      assert.equal(item.index, item.origins[0])
      assert.equal(run.results.at(-1).trace[0].index, item.index)
      run.results.at(-1).trace[0].index = 1 // Legacy first substring anchor.
      assert.equal(evidenceReport(run).items[0].index, item.index)
      run.results[1].output = run.results[2].output = opposite
      assert.deepEqual(evidenceReport(run).items, [])
    }
  }
})

test('a clipped number cannot count as support for immediate review', () => {
  for (const [whole, clipped] of [
    ['第三周到货共112单，所有包裹已全部签收。', '12单，所有包裹已全部签收。'],
    ['Received 112 orders in the third week.', '12 orders in the third week.'],
    ['We recorded 8.12 units in total this week.', '12 units in total this week.'],
    ['We recorded −12 units in total this week.', '12 units in total this week.'],
    ['We recorded $12,500 in total this week.', '500 in total this week.'],
    ['The final total came to 12.5 percent.', 'The final total came to 12'],
    ['The daily improvement reached 12%.', 'The daily improvement reached 12'],
    ['昨日新增有效订单一共122单。', '昨日新增有效订单一共122'],
    ['昨天不建议周五发布新版，排期应推迟。', '建议周五发布新版，排期应推迟。'],
  ]) {
    const run = record()
    run.sharedMaterial = '[orders]\n' + whole
    const assess = (text) =>
      focusDrafts(
        [1, 2].map((id) => ({ id, report: 'Answer\nEvidence: “' + text + '”' })),
        run,
      )
    assert.equal(assess(clipped).target, 1, clipped)
    assert.equal(assess(whole).matchingCitations, true, whole)
    run.sharedMaterial += '\n' + clipped
    assert.equal(assess(clipped).matchingCitations, true, clipped)
  }
})

test('a disputed quote nested inside the opposite position cannot steal its attribution', () => {
  for (const [positive, negative] of [
    ['建议周五发布新版。', '不建议周五发布新版。'],
    ['recommend a Friday launch.', 'do not recommend a Friday launch.'],
    ['12 orders', '112 orders'],
  ]) {
    for (const [a, b] of [
      [positive, negative],
      [negative, positive],
    ]) {
      for (const [quote, counter] of [
        [a, b],
        [b, a],
      ]) {
        const run = record()
        run.results[1].output = a
        run.results[2].output = b
        const trace = verifiedTrace(
          [{ kind: 'dispute', quote, counter, reason }],
          run.results,
          true,
          true,
          run,
        )
        run.results.at(-1).trace = trace
        const [item] = evidenceReport(run).items
        assert.deepEqual(item.origins, [quote === a ? 1 : 2])
        assert.equal(item.index, item.origins[0])
        assert.deepEqual(item.counterOrigins, [quote === a ? 2 : 1])
        assert.equal(item.counter, counter)
      }
    }
  }
})

test('a single source discussing both positions keeps the text but cannot establish two authors', () => {
  const run = record()
  run.results[1].output = before + '\n' + counter
  run.results[2].output = after
  run.results[3].output = after
  run.results.at(-1).trace = [{ kind: 'dispute', quote: before, counter, index: 1, reason }]
  const [item] = evidenceReport(run).items
  assert.equal(item.counter, counter)
  assert.deepEqual(item.counterOrigins, [])
  assert.equal(item.uncertainAttribution, true)
})

test('empty issue annotations are not presented as open disputes', () => {
  const run = record()
  run.results[1].output =
    'Yes\n未决：无。\nOpen issue: n/a\n未决 ：暂无\nOpen issue: No unresolved questions.'
  run.results[2].output = 'Yes\nOpen issue: None.\n未决：时间未知'
  assert.deepEqual(
    evidenceReport(run).stages.flatMap((stage) => stage.notes.map((item) => item.text)),
    ['时间未知'],
  )
})

test('material boundaries come from assignment, not bracketed headings inside the source', () => {
  const monthly = '[Orders]\n' + basis + '\n\n[Delivery]\n' + counter
  for (const to of ['*', 'a']) {
    const report = (texts, legacy = false, corrupt = false) => {
      const run = record()
      const allocation = allocateMaterials(
        texts.map((text) => ({ text, name: 'report.md', to })),
        ['a', 'b'],
      )
      run.sharedMaterial = allocation.sharedMaterial
      run.steps[0].material = allocation.direct[0]
      if (!legacy) run.materialEnds = corrupt ? [[2], [3], []] : allocation.materialEnds
      run.results[1].output = 'Evidence: ' + basis + '\nEvidence: ' + counter
      delete run.results.at(-1).trace
      return evidenceReport(JSON.parse(JSON.stringify(run)))
    }
    const one = report([monthly])
    assert.equal(one.sources, 1)
    assert.equal(one.passages, 2)
    assert.deepEqual(
      one.stages[0].excerpts.map((ref) => ref.id),
      [1, 1],
    )
    assert.equal(report([basis, counter]).sources, 2)
    assert.equal(report([monthly, monthly]).sources, 1)
    assert.equal(report([monthly], true).unknownSources, true)
    assert.equal(report([monthly], false, true).unknownSources, true)
    assert.equal(report([monthly], false, true).sources, 0)
    assert.equal(report([basis], true).sources, 1)
  }
})
for (const mode of ['initial', 'auto', 'resume', 'quiet', 'compact']) {
  test(mode + ' live evidence uses actual clipping after call limits and restored steps', async () => {
    const auto = mode === 'auto',
      quiet = mode === 'quiet',
      compact = mode === 'compact'
    const resume = quiet || compact || mode === 'resume'
    const run = {
      ...record(),
      mode: 'parallel',
      prompt: 'Review the booking terms.',
      limits: { calls: resume ? 1 : auto ? 3 : 4 },
    }
    run.team = { ...run.team, live: true, callBudget: 6, ...(auto && { auto: true, rounds: 2 }) }
    const hidden = 'Outside the received draft.'
    // Requested six slots allow a ~4k head. Four or five effective slots
    // preserve ~8k or ~5.3k. The checkpoint itself may be capped at ~4k.
    const draft =
      before +
      'a'.repeat(4600) +
      basis +
      'b'.repeat(quiet ? 1400 : 4800) +
      hidden +
      'x'.repeat(compact ? 2200000 : 58000)
    const tasks = ['One', 'Two']
    const saved = [
      done(assignmentText(tasks), { tasks }),
      done(draft, { sequence: 1 }),
      done(counter, { sequence: 2 }),
      quiet ? { status: 'skipped', attempted: true, seenThrough: 2 } : { status: 'waiting' },
      { status: 'waiting' },
      { status: 'stopped' },
    ]
    const resumeTeam = resume ? teamCheckpoint({ ...run, results: saved }) : undefined
    if (resume) assert.ok(resumeTeam)
    run.steps[0].material = '[private.txt]\n' + basis + '\nRecipient-only content'
    run.sharedMaterial = '[common.txt]\nPublic booking instructions'
    run.results = []
    const spec = validate({ ...run, resumeTeam })
    assert.equal(spec.team.callBudget, quiet ? 5 : 4)
    const prompts = []
    await execute(spec, {
      signal: new AbortController().signal,
      emit({ index, ...event }) {
        // The UI restores the full text of carried local results.
        run.results[index] =
          event.carried && event.status === 'done' ? { ...event, output: saved[index].output } : event
      },
      async invoke({ prompt, model }) {
        prompts.push({ prompt, model })
        if (prompt.includes('<concentus-review>'))
          return after + footer([{ kind: 'adopt', reason, quote: compact ? before : basis, basis }])
        if (prompt.includes('"tasks"')) return '{"tasks":[{"id":1,"task":"One"},{"id":2,"task":"Two"}]}'
        return model === 'x' ? draft : counter
      },
    })
    assert.equal(prompts.length, run.limits.calls)
    assert.ok(prompts.every((p) => p.prompt.includes('Public booking instructions')))
    assert.ok(prompts.every((p) => p.prompt.includes('Recipient-only content') === (p.model === 'x')))
    assert.equal(prompts.at(-1).prompt.includes(basis), !compact)
    assert.ok(!prompts.at(-1).prompt.includes(hidden))
    const report = evidenceReport(run)
    assert.equal(report.items[0]?.quote, compact ? before : basis)
    assert.equal(report.sources, compact ? 0 : 1)
    run.results.at(-1).trace = [{ kind: 'open', index: 1, reason, quote: compact ? basis : hidden }]
    assert.deepEqual(evidenceReport(run).items, [])
  })
}
test('independent mode binds a shared excerpt to all visible origins without granting them a vote', () => {
  const run = record()
  const seen = run.results.slice(1, -1).map((r) => r.output)
  const shared = {
    kind: 'adopt',
    quote: before,
    reason: 'The first proposals match.',
    index: 90,
    verified: true,
  }
  const text = after + footer([shared, critique])
  assert.equal(reviewResult(text, 'task', seen, true).output, after)
  const parsed = reviewResult(text, 'task', seen, true).trace
  assert.ok(parsed.every((item) => !('verified' in item) && !('index' in item)))
  const result = verifiedTrace(parsed, run.results, true, true, run)
  assert.deepEqual(
    result.map((i) => i.index),
    [1, 4],
  )
  run.results.at(-1).trace = result
  const report = evidenceReport(run)
  assert.deepEqual(report.items[0].origins, [1, 2])
  assert.equal(report.drafts, 2)
  assert.equal(report.sources, 1)
  assert.equal(report.items[1].counterOrigins.length, 1)
  assert.equal(report.stages.at(-1).changes[0].after, after)
  assert.ok(reviewInstructions('task', translator('en'), true).includes('counter'))
  assert.ok(reviewInstructions('task', translator('zh'), true).includes('before'))
})
test('re-opening history cannot supply verification, origin, counter-claims or a correction that was never made', () => {
  const run = record()
  const item = run.results.at(-1).trace[0]
  Object.assign(item, {
    origins: [89],
    verified: true,
    counter: 'Invented objection',
    after: 'Invented final answer',
    basis: 'Fabricated input document',
  })
  let report = evidenceReport(run)
  assert.deepEqual(report.items[0].origins, [4])
  assert.equal(report.items[0].counter, undefined)
  assert.equal(report.items[0].verified, undefined)
  assert.equal(report.sources, 0)
  assert.ok(report.stages.every((s) => s.changes.length === 0))
  item.index = 1
  assert.equal(evidenceReport(run).items.length, 0)
})
test('only a participant who received a matching source may supply a grounded citation, with duplicate text counted once', () => {
  const run = record()
  const original = run.sharedMaterial
  delete run.sharedMaterial
  run.steps[0].material = original
  assert.equal(evidenceReport(run).sources, 0)
  run.steps[1].material = '[other-name.txt]\n' + basis
  run.results[3].output = basis
  run.results.at(-1).trace[0].index = 3
  const report = evidenceReport(run)
  assert.equal(report.sources, 1)
  assert.equal(report.items[0].matches.length, 1)
  run.results[4].output = run.results[3].output = 'https://example.test/statement'
  run.results.at(-1).trace[0].quote = run.results[3].output
  assert.equal(evidenceReport(run).sources, 0)
})
test('live timeline uses sequence and seenThrough instead of array order and ignores unheard or invented revisions', () => {
  const run = record()
  run.team.live = true
  run.team.callBudget = 6
  run.results[1].sequence = 1
  run.results[2].sequence = 2
  run.results[3] = done('Revision: ' + before + ' → ' + after + ' · ' + reason, {
    sequence: 4,
    seenThrough: 2,
  })
  run.results[4] = done('Open issue: ' + basis, { sequence: 3, seenThrough: 2 })
  delete run.results.at(-1).trace
  const report = evidenceReport(run)
  assert.deepEqual(
    report.stages.map((s) => s.type),
    ['draft', 'live', 'live', 'review'],
  )
  assert.equal(report.stages[1].notes[0].text, basis)
  assert.equal(report.stages[2].seen, 2)
  assert.equal(report.stages[2].changes[0].before, before)
  run.results[3].output = 'Revision: ' + basis + ' → ' + after
  assert.equal(evidenceReport(run).stages[2].changes.length, 0)
  run.results[3].output = '修订：' + before + ' → ' + after + ' · ' + reason
  assert.equal(evidenceReport(run).stages[2].changes[0].after, after)
})
test('independent evidence never attributes a quote hidden from the reviewer by clipping', () => {
  const run = record()
  run.results[1].output = 'a'.repeat(32000) + before + 'b'.repeat(32000)
  run.results.at(-1).trace = [{ kind: 'open', quote: before, index: 2, reason }]
  assert.deepEqual(evidenceReport(run).items[0].origins, [2])
  run.results[2].output = 'No evidence'
  assert.deepEqual(evidenceReport(run).items, [])
})
test('shared output and simultaneous replies alone cannot establish a corrected claim', () => {
  const run = record()
  run.results.at(-1).trace = [
    { kind: 'adopt', quote: basis, index: 4, reason, before: counter, after: basis },
  ]
  assert.ok(evidenceReport(run).stages.every((s) => s.changes.length === 0))
  run.results.at(-1).trace[0].before = basis
  assert.ok(evidenceReport(run).stages.every((s) => s.changes.length === 0))
})

test('distinct directed material counts, repeated text and number of draft model routes stay separate', () => {
  const run = record()
  delete run.sharedMaterial
  run.steps[0].material = '[booking.txt]\n' + basis
  run.steps[1] = { ...run.steps[0], material: '[plan.txt]\n' + counter }
  run.results[1].output = before + '\nEvidence: ' + basis
  run.results[2].output = before + '\nEvidence: ' + counter
  run.results.at(-1).trace = [{ kind: 'adopt', quote: before, index: 1, reason }]
  const report = evidenceReport(run)
  assert.equal(report.drafts, 2)
  assert.equal(report.routes, 1)
  assert.equal(report.sources, 2)
  assert.deepEqual(report.items[0].matches, [1, 2])
  assert.deepEqual(
    report.items[0].references.map((ref) => ref.indices),
    [[1], [2]],
  )
})
test('multiple visible origins survive revision attribution and a repeated quote does not hide an earlier dissent', () => {
  const run = record()
  assert.deepEqual(evidenceReport(run).stages.at(-1).changes[0].beforeOrigins, [1, 2])
  run.results[2].output = basis
  run.results[3].output = before + ' ' + basis
  run.results.at(-1).trace[0].index = 2
  assert.deepEqual(evidenceReport(run).items[0].counterOrigins, [1, 3])
})
test('corrupt live sequence metadata cannot manufacture chronology or evidence', () => {
  const run = record()
  Object.assign(run.team, { live: true, callBudget: 6 })
  for (const sequence of [
    [1, 1, 3, 4],
    [1, 2, 3, 5],
    [1, 3, 2, 4],
  ]) {
    sequence.forEach((n, i) => Object.assign(run.results[i + 1], { sequence: n }))
    const report = evidenceReport(run)
    assert.equal(report.items.length, 0)
    assert.equal(report.drafts, 0)
    assert.ok(report.stages.every((s) => !s.changes.length))
  }
})
test('pretty-printed review metadata is detached without deleting inline examples or later paragraphs', () => {
  const seen = [before, basis]
  const text =
    after + '\n<concentus-review>\n' + JSON.stringify([critique], null, 2) + '\n</concentus-review>'
  const result = reviewResult(text, 'task', seen, true)
  assert.equal(result.output, after)
  assert.equal(result.trace[0].before, before)
  for (const literal of [text.replace('\n<', ' <'), text + '\nNext paragraph']) {
    assert.equal(reviewResult(literal, 'task', seen, true).output, literal)
  }
})
test('credited passages require non-link text, a single attributable body, and a genuine line outside examples', () => {
  const run = record()
  delete run.results.at(-1).trace
  for (const quoted of ['“' + basis + '”', '"' + basis + '"', '「' + basis + '」', basis]) {
    run.results[1].output = 'Evidence: ' + quoted
    run.results[2].output = '依据：' + quoted
    const report = evidenceReport(run)
    assert.equal(report.sources, 1)
    assert.equal(report.stages[0].excerpts.length, 2)
  }
  run.sharedMaterial += '\n\n[second.txt]\nThe same claim: ' + basis
  assert.equal(evidenceReport(run).sources, 0)
  run.sharedMaterial = '[notice.txt]\n' + basis
  run.results[1].output = '~~~\nEvidence: ' + basis + '\n~~~'
  run.results[2].output = '> Evidence: ' + basis
  assert.equal(evidenceReport(run).sources, 0)
  const link = 'https://example.test/statement'
  run.results[1].output = 'Evidence: ' + link
  run.sharedMaterial = '[links]\n' + link
  assert.equal(evidenceReport(run).sources, 0)
})
test('anonymous peers do not cite their own unseen draft and skipped rounds cannot imply revision', () => {
  const run = record()
  run.team.blind = true
  run.results[2].output = counter
  run.results[3].output = '修订：' + before + ' → ' + after + ' · ' + reason
  delete run.results.at(-1).trace
  assert.equal(evidenceReport(run).stages[1].changes.length, 0)
  run.results[3].output = '修订：' + counter + ' → ' + after + ' · ' + reason
  assert.equal(evidenceReport(run).stages[1].changes.length, 1)
  run.team.blind = false
  run.team.rounds = 2
  run.results.splice(5, 0, { status: 'skipped' }, { status: 'skipped' })
  const report = evidenceReport(run)
  assert.deepEqual(
    report.stages.map((s) => s.type),
    ['draft', 'round', 'round', 'review'],
  )
  assert.equal(report.stages[2].count, 0)
  assert.equal(report.stages[2].changes.length, 0)
})

for (const [mode, settings] of Object.entries({
  fixed: {},
  blind: { blind: true },
  live: { live: true, callBudget: 4 },
  auto: { live: true, auto: true, rounds: 2, callBudget: 4 },
})) {
  test(
    mode + ' preserves shared evidence through the actual reviewer, public stream and history',
    async () => {
      const run = {
        ...record(),
        mode: 'parallel',
        prompt: 'Deliver only the corrected sentence.',
        results: [],
      }
      Object.assign(run.team, settings)
      const last = 2 * (1 + run.team.rounds) + 1
      const streamed = []
      let calls = 0
      await workflow(run, {
        signal: new AbortController().signal,
        emit(event) {
          run.results[event.index] = event
          if (event.index === last && event.delta) streamed.push(event.delta)
        },
        call({ index, onDelta, prompt }) {
          calls++
          if (index === 0)
            return run.team.blind ? 'Criteria' : '{"tasks":[{"id":1,"task":"A"},{"id":2,"task":"B"}]}'
          if (index === last) {
            assert.ok(prompt.includes('"counter"'))
            const text = after + footer([{ kind: 'adopt', reason, quote: before, before, after, basis }])
            for (const c of text) onDelta?.(c)
            return text
          }
          if (index <= 2) return before + '\nEvidence: “' + basis + '”'
          return counter
        },
      })
      assert.equal(calls, run.team.auto ? 3 : run.team.live ? 4 : 6)
      if (run.team.live) assert.equal(streamed.join(''), after)
      assert.equal(run.results.at(-1).output, after)
      const report = evidenceReport(JSON.parse(JSON.stringify(run)))
      assert.deepEqual(report.items[0].origins, [1, 2])
      assert.deepEqual(report.items[0].matches, [1])
      assert.deepEqual(report.items[0].basisOrigins, [1, 2])
      assert.equal(report.sources, 1)
      assert.equal(report.stages.at(-1).changes[0].before, before)
    },
  )
}
