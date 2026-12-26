import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { execute, validate } from '../server/engine.mjs'
import { createApp } from '../server/http.mjs'
import { assignmentText, maxTeamBytes, teamCheckpoint, teamRemaining } from '../shared/team-checkpoint.mjs'
import { workflow } from '../shared/workflow.mjs'
import { prepareTaskBudget } from '../server/task-budget.mjs'
import { budgetSteps } from '../shared/budget-controls.mjs'

function spec(team = {}, count = 2) {
  return {
    mode: 'parallel',
    language: 'en',
    prompt: 'Prepare a safe itinerary',
    steps: Array.from({ length: count }, (_, i) => ({ provider: 'codex', model: 'private-' + i })),
    team: { lead: 1, reviewer: 0, ...team },
  }
}

function opening(input) {
  const tasks = input.steps.map((_, i) => 'task ' + i + '\ndetail ' + i)
  return { status: 'done', tasks, output: assignmentText(tasks) }
}

function interrupted(input, results) {
  const size = input.steps.length * (1 + (input.team.rounds ?? 0)) + 2
  return { ...input, results: Array.from({ length: size }, (_, i) => results[i] ?? { status: 'stopped' }) }
}
function packet(call) {
  return JSON.parse(call.prompt.split('\n').at(-1))
}
async function resume(input, results, generate = (i) => 'reply ' + i) {
  const resumeTeam = teamCheckpoint(interrupted(input, results))
  assert.ok(resumeTeam)
  const remaining = teamRemaining(input, resumeTeam)
  const rows = [],
    calls = [],
    events = []
  await workflow(validate(JSON.parse(JSON.stringify({ ...input, resumeTeam }))), {
    signal: new AbortController().signal,
    emit(event) {
      rows[event.index] = event
      events.push(event)
    },
    call(args) {
      calls.push(args)
      return generate(args.index)
    },
  })
  const charged = calls.map((c) => c.index)
  assert.ok(charged.every((i) => remaining.includes(i)))
  assert.ok(
    calls.length + resumeTeam.rows.length + (resumeTeam.quiet?.length ?? 0) <=
      (input.team.callBudget ?? Infinity),
  )
  assert.ok(Array.from(rows).every((r) => r && ['done', 'error', 'skipped'].includes(r.status)))
  return { rows, events, calls, charged, remaining, resumeTeam }
}

test('fixed independent early stop resumes at the reviewer with one call and one recipient', async () => {
  const input = spec({ independent: true, rounds: 2 })
  const rows = [
    opening(input),
    ...['Use A', 'Use B', '暂无补充', 'Nothing to add.'].map((output) => ({ status: 'done', output })),
    { status: 'skipped' },
    { status: 'skipped' },
    { status: 'error' },
  ]
  const resumeTeam = teamCheckpoint(interrupted(input, rows))
  const resumed = validate({ ...input, resumeTeam, limits: { calls: 1 } })
  assert.deepEqual(teamRemaining(resumed, resumeTeam), [7])
  assert.deepEqual(
    budgetSteps(resumed).map((step) => step.model),
    ['private-0'],
  )
  const charged = []
  const invoke = async ({ model }) => {
    charged.push(model)
    return 'Review'
  }
  const budget = prepareTaskBudget(resumed, { invoke })
  assert.equal(budget.preview.calls, 1)
  await execute(resumed, { signal: AbortSignal.timeout(3000), invoke, budget, emit() {} })
  assert.deepEqual(charged, ['private-0'])
  const incomplete = { ...resumeTeam, rows: resumeTeam.rows.slice(0, 4) }
  assert.deepEqual(teamRemaining(input, incomplete), [4, 5, 6, 7])
  const newer = { ...resumeTeam, rows: [...resumeTeam.rows, { index: 5, output: 'New information' }] }
  assert.deepEqual(teamRemaining(input, newer), [6, 7])
})

test('interrupted dispatch keeps only complete assignments and successful independent results', async () => {
  const input = spec()
  const results = [
    opening(input),
    { status: 'running', delta: 'private-stream', output: 'private-partial' },
    {
      status: 'done',
      output: 'north road',
      assignment: 'private-assignment',
      ticket: 'private-ticket',
      inputTokens: 120,
    },
    { status: 'error', error: 'private-upstream' },
  ]
  const { rows, calls, charged, resumeTeam } = await resume(input, results)
  assert.deepEqual(charged, [1, 3])
  assert.deepEqual(packet(calls[0]), { task: 'task 0\ndetail 0' })
  assert.deepEqual(
    packet(calls[1]).map((r) => r.report),
    ['reply 1', 'north road'],
  )
  assert.doesNotMatch(JSON.stringify({ calls, resumeTeam }), /private-/)
  assert.deepEqual(
    rows.map((r) => !!r.carried),
    [true, false, true, false],
  )
  assert.equal(rows[2].inputTokens, undefined)
  assert.equal(rows[2].assignment, 'task 1\ndetail 1')
  assert.equal(rows[3].final, true)
  assert.equal(teamCheckpoint({ ...input, results: rows }), undefined)
  assert.equal(teamCheckpoint(interrupted(input, [{ status: 'running', output: 'not a plan' }])), undefined)
  const legacy = { status: 'done', output: '1. task 0\n2. task 1' }
  assert.deepEqual(teamCheckpoint(interrupted(input, [legacy])).tasks, ['task 0', 'task 1'])
})

test('a resumed call does not request an earlier web handoff, schedule a paid step or recount its usage', async () => {
  const input = spec()
  input.steps[1] = { provider: 'deepseekWeb' }
  const results = [opening(input), { status: 'done', output: 'first' }, { status: 'done', output: 'second' }]
  const resumeTeam = teamCheckpoint(interrupted(input, results))
  const calls = [],
    events = []
  await execute(validate({ ...input, resumeTeam }), {
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    manual: () => assert.fail('No old web forms should be requested'),
    invoke({ provider, model, prompt, onUsage }) {
      calls.push({ provider, model, prompt })
      onUsage({ inputTokens: 5 })
      return 'final answer'
    },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'private-0')
  assert.deepEqual(
    events.filter((e) => e.inputTokens !== undefined).map((e) => e.index),
    [3],
  )
  assert.deepEqual(
    events.filter((e) => e.status === 'running').map((e) => e.index),
    [3],
  )
  assert.equal(events.at(-1).output, 'final answer')
})

test('review-only recovery fits large multilingual teams into the original review context', async () => {
  for (const [n, char] of [
    [8, '中'],
    [32, 'x'],
  ]) {
    const input = spec({}, n)
    const results = [
      opening(input),
      ...input.steps.map((_, i) => ({
        status: 'done',
        output: i + ' start ' + char.repeat(90_000) + ' end ' + i,
      })),
    ]
    const { resumeTeam, calls, charged } = await resume(input, results)
    assert.ok(Buffer.byteLength(JSON.stringify(resumeTeam)) < maxTeamBytes)
    assert.deepEqual(charged, [n + 1])
    for (const [i, r] of packet(calls[0]).entries()) {
      assert.ok(r.shortened)
      assert.ok(r.report.startsWith(i + ' start '))
      assert.ok(r.report.endsWith(' end ' + i))
      assert.ok(r.report.includes('middle omitted'))
    }
    assert.equal(results[1].output.includes(char.repeat(90_000)), true)
  }
})

test('oversized blind and live continuations retain aliases, order and incomplete context markers', async () => {
  const large = '🧭'.repeat(145000)
  const blind = spec({ rounds: 1, blind: true })
  const anonymous = await resume(
    blind,
    ['criteria', 'north', 'south', 'review 1', 'review 2'].map((text, i) => ({
      status: 'done',
      output: text + large + ' end',
      ...(i > 0 && i <= 2 && { alias: i === 1 ? 'B' : 'A' }),
    })),
  )
  assert.deepEqual(anonymous.charged, [5])
  assert.ok(anonymous.resumeTeam.rows.every((row) => row.shortened && row.output.isWellFormed()))
  const material = packet(anonymous.calls[0])
  assert.match(material.criteria, /^criteria.*?$/s)
  assert.match(material.answers.find((a) => a.alias === 'A').text, /^south/)
  assert.match(anonymous.rows[5].note, /beginning and end/)
  const live = spec({ rounds: 1, live: true, callBudget: 6 })
  const restored = await resume(live, [
    opening(live),
    { status: 'done', sequence: 2, output: 'second' + large },
    { status: 'done', sequence: 1, output: 'first' + large },
    { status: 'done', sequence: 3, seenThrough: 2, replyTo: 2, output: 'reply' + large },
    { status: 'done', sequence: 4, seenThrough: 3, replyTo: 1, output: 'last' + large },
  ])
  assert.deepEqual(restored.charged, [5])
  const review = packet(restored.calls[0])
  assert.equal(review.unanimous, false)
  assert.deepEqual(
    review.messages.map((row) => row.id),
    [2, 1, 1, 2],
  )
  assert.ok(review.messages.every((row) => row.shortened && row.report.includes('middle omitted')))
  assert.throws(
    () =>
      validate({
        ...live,
        resumeTeam: {
          ...restored.resumeTeam,
          rows: restored.resumeTeam.rows.map((row) => ({ ...row, shortened: true })),
        },
      }),
    /checkpoint/,
  )
})

test('rounds reuse completed peer responses only when their entire input round is intact', async () => {
  const input = spec({ rounds: 2 })
  const prior = [
    opening(input),
    ...['one', 'two', 'first critique', 'second critique', 'new one'].map((output) => ({
      status: 'done',
      output,
    })),
  ]
  const done = await resume(input, prior)
  assert.deepEqual(done.charged, [6, 7])
  assert.deepEqual(
    packet(done.calls[0]).exchanges[0].replies.map((r) => r.report),
    ['first critique', 'second critique'],
  )
  prior[2] = { status: 'error', output: 'not valid' }
  const failed = await resume(input, prior)
  assert.deepEqual(failed.charged, [2, 3, 4, 5, 6, 7])
  assert.doesNotMatch(JSON.stringify(failed.calls), /not valid|critique|new one/)
})

test('blind review preserves letter aliases and excludes the same author after multiple interruptions', async () => {
  const input = spec({ rounds: 1, blind: true }, 3)
  const partial = [
    { status: 'done', output: 'criteria' },
    { status: 'done', output: 'draft 1', alias: 'C' },
    { status: 'handoff', webPrompt: 'never forward' },
    { status: 'done', output: 'draft 3', alias: 'B' },
  ]
  const next = await resume(input, partial)
  assert.deepEqual(next.charged, [2, 4, 5, 6, 7])
  assert.deepEqual(
    next.rows.slice(1, 4).map((r) => r.alias),
    ['C', 'A', 'B'],
  )
  assert.deepEqual(
    packet(next.calls[1])
      .answers.map((r) => r.alias)
      .sort(),
    ['A', 'B'],
  )
  const saved = next.rows.slice(0, -1)
  saved[5] = { status: 'error' }
  const again = await resume(input, saved)
  assert.deepEqual(again.charged, [5, 7])
  assert.deepEqual(
    packet(again.calls[0])
      .answers.map((r) => r.alias)
      .sort(),
    ['B', 'C'],
  )
  assert.deepEqual(packet(again.calls[1]).reviews.sort(), ['reply 4', 'reply 5', 'reply 6'])
  assert.doesNotMatch(JSON.stringify(again.calls), /private-|never forward/)
})

test('live recovery reconstructs completion order, context boundaries and quiet turns without inventing consensus', async () => {
  const input = spec({ rounds: 3, live: true, callBudget: 7 })
  const partial = [
    opening(input),
    { status: 'done', sequence: 2, output: 'published second' },
    { status: 'done', sequence: 1, output: 'published first' },
    { status: 'skipped', attempted: true, seenThrough: 2, note: 'Confirmed the current plan.' },
    { status: 'done', sequence: 3, output: 'a distinct idea', seenThrough: 2, replyTo: 1 },
  ]
  const live = await resume(input, partial, () => 'published second')
  assert.deepEqual(live.charged, [5, 9])
  assert.deepEqual(
    live.events.filter((e) => e.sequence).map((e) => e.index),
    [2, 1, 4],
  )
  assert.equal(live.rows[5].status, 'skipped')
  assert.equal(live.rows[3].carried, true)
  assert.equal(live.rows[5].seenThrough, 3)
  const review = packet(live.calls.at(-1))
  assert.deepEqual(
    review.messages.map((m) => m.report),
    ['published first', 'published second', 'a distinct idea'],
  )
  assert.equal(review.messages[2].seenThrough, 2)
  assert.equal(review.messages[2].replyTo, 1)
  assert.equal(review.unanimous, false)
  assert.match(review.stop, /7 of 7/)
  const again = await resume(input, live.rows.slice(0, -1))
  assert.deepEqual(again.charged, [9])
  assert.deepEqual(again.remaining, [9])
  assert.deepEqual(packet(again.calls[0]).messages, review.messages)
})

test('a completely silent opening can retry proposals after explicit approval', async () => {
  const input = spec({ rounds: 1, live: true, callBudget: 4 })
  const silent = { status: 'skipped', attempted: true }
  const next = await resume(input, [opening(input), silent, silent])
  assert.deepEqual(next.charged, [1, 2, 5])
  assert.equal(next.rows[5].final, true)
})

test('an interrupted duplicate proposal can still reply and confirm, without restoring votes', async () => {
  const input = spec({ rounds: 2, live: true, callBudget: 8 })
  const controller = new AbortController()
  const prior = []
  const pending = workflow(input, {
    signal: controller.signal,
    emit(event) {
      prior[event.index] = event
    },
    call({ index }) {
      if (!index) return 'fallback'
      if (index > 2) return new Promise(() => {})
      return 'same proposal'
    },
  })
  await setImmediate()
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const restored = await resume(input, prior, () => '<concentus-agree/>')
  assert.deepEqual(restored.charged, [4, 3, 7])
  assert.equal(prior[2].duplicateOf, 1)
  assert.equal(restored.rows[2].duplicateOf, 1)
  assert.equal(restored.rows[2].carried, true)
  assert.equal(restored.rows[2].output, undefined)
  const review = packet(restored.calls.at(-1))
  assert.deepEqual(review.missing, [])
  assert.equal(review.messages.length, 1)
  assert.equal(review.unanimous, true)
  const again = await resume(input, restored.rows.slice(0, -1))
  assert.deepEqual(again.charged, [7])
  assert.equal(packet(again.calls[0]).unanimous, false)
  assert.deepEqual(packet(again.calls[0]).missing, [])
  for (const note of ['已略过重复观点。', 'Skipped a repeated point.']) {
    const legacy = prior.slice(0, 3)
    legacy[2] = { status: 'skipped', attempted: true, note }
    const restoredLegacy = await resume(input, legacy, () => '<concentus-pass/>')
    assert.deepEqual(restoredLegacy.charged, [4, 7])
    assert.equal(restoredLegacy.rows[2].duplicateOf, 1)
    assert.equal(packet(restoredLegacy.calls.at(-1)).unanimous, false)
  }
  for (const duplicateOf of [0, -1, '1', 2, 1.5]) {
    const invalid = { ...restored.resumeTeam, quiet: [{ index: 2, seenThrough: 0, duplicateOf }] }
    assert.throws(() => validate({ ...input, resumeTeam: invalid }), /checkpoint/)
  }
})

test('legacy repeated proposals remain eligible even when the source message is ambiguous', async () => {
  const input = spec({ rounds: 1, live: true, callBudget: 8 }, 3)
  const previous = [
    opening(input),
    { status: 'done', output: 'first', sequence: 1 },
    { status: 'done', output: 'second', sequence: 2 },
    { status: 'skipped', attempted: true, note: 'Skipped a repeated point.' },
  ]
  const restored = await resume(input, previous, () => '<concentus-pass/>')
  assert.deepEqual(restored.charged, [4, 5, 6, 7])
  assert.equal(restored.rows[3].duplicateOf, undefined)
  const review = packet(restored.calls.at(-1))
  assert.deepEqual(review.missing, [])
  assert.equal(review.unanimous, false)
  assert.equal(review.messages.length, 2)
})

test('a real abort during live discussion resumes the unfinished proposal and continues the transcript', async () => {
  const input = spec({ rounds: 1, live: true, callBudget: 6 })
  const controller = new AbortController()
  const prior = []
  const pending = workflow(input, {
    signal: controller.signal,
    emit(e) {
      prior[e.index] = e
    },
    call({ index, onDelta }) {
      if (!index) return 'fallback'
      if (index === 1) {
        onDelta('discard this')
        return new Promise(() => {})
      }
      return 'second'
    },
  })
  await setImmediate()
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(prior[1].status, 'running')
  const { charged, calls, rows } = await resume(input, prior)
  assert.deepEqual(charged, [1, 3, 4, 5])
  assert.doesNotMatch(JSON.stringify(calls), /discard this/)
  assert.deepEqual(
    packet(calls[3]).messages.map((m) => m.sequence),
    [1, 2, 3, 4],
  )
  assert.equal(rows[2].carried, true)
  assert.match(rows[0].note, /default/)
})

test('invalid or oversized checkpoints fail before any model is scheduled', async () => {
  const input = spec()
  const original = teamCheckpoint(interrupted(input, [opening(input), { status: 'done', output: 'safe' }]))
  const withRow = (r) => ({ ...original, rows: [original.rows[0], r] })
  for (const checkpoint of [
    null,
    {},
    { ...original, prompt: 'hidden' },
    { ...original, tasks: ['hidden', 'b'] },
    withRow({ index: 1, output: 'ok', provider: 'external' }),
    withRow({ index: 1, output: 'ok', inputTokens: 99 }),
    withRow({ index: 1, output: 'ok', status: 'running' }),
    withRow({ index: 1, output: 'x'.repeat(maxTeamBytes) }),
    withRow({ index: 0, output: 'duplicate' }),
    withRow({ index: 3, output: 'forged final' }),
    withRow({ index: 1, output: '  ' }),
  ]) {
    const spec = { ...input, resumeTeam: checkpoint }
    assert.throws(() => validate(spec), /checkpoint/)
    await assert.rejects(
      workflow(spec, {
        signal: new AbortController().signal,
        schedule: () => assert.fail('must not call'),
        emit: () => assert.fail('must not emit'),
      }),
      /checkpoint/,
    )
  }
  const live = spec({ rounds: 1, live: true, callBudget: 4 })
  const one = { index: 1, output: 'one', sequence: 1 }
  const two = { index: 2, output: 'two', sequence: 2 }
  for (const data of [
    { rows: [original.rows[0], two] },
    { rows: [original.rows[0], one], reviewOnly: true },
    { rows: [original.rows[0], one, { ...two, sequence: 1 }] },
    { rows: [original.rows[0], one, two, { index: 3, output: 'reply', sequence: 3, seenThrough: 2 }] },
    { rows: [original.rows[0], one, two], quiet: [{ index: 3, seenThrough: 1 }] },
    { rows: [original.rows[0], one, { ...two, output: '<concentus-agree/>' }] },
  ]) {
    assert.throws(() => validate({ ...live, resumeTeam: { tasks: original.tasks, ...data } }), /checkpoint/)
  }
  assert.throws(() => validate({ ...input, team: undefined, resumeTeam: original }), /checkpoint/)
})

test('HTTP requires an explicit team-resume route and allows large checkpoints only there', async (t) => {
  const calls = []
  const app = createApp({
    discover: async () => [],
    invoke: async ({ model }) => {
      calls.push(model)
      return 'conclusion'
    },
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.close()
    app.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const headers = { origin, 'X-Local-Client': '1', 'Content-Type': 'application/json' }
  const post = async (route, spec) =>
    fetch(origin + '/api/' + route, { headers, method: 'POST', body: JSON.stringify(spec) })
  const capabilities = await (await fetch(origin + '/api/clients', { headers })).json()
  assert.equal(capabilities.resumeTeam, true)
  const input = spec({ rounds: 1, blind: true })
  const results = ['criteria', 'A', 'B', 'critique-1', 'critique-2'].map((output, i) => ({
    status: 'done',
    output,
    ...(i === 1 || i === 2 ? { alias: output } : {}),
  }))
  const resumeTeam = teamCheckpoint(interrupted(input, results))
  const body = { ...input, resumeTeam }
  for (const path of ['run', 'workflow', 'blind-review', 'resume-relay']) {
    assert.equal((await post(path, body)).status, 400)
  }
  assert.equal((await post('resume-team', input)).status, 400)
  assert.equal((await post('resume-team', { ...body, extra: 'x'.repeat(140000) })).status, 400)
  assert.equal(calls.length, 0)
  resumeTeam.rows[1].output = 'x'.repeat(155000)
  const res = await post('resume-team', body)
  assert.equal(res.status, 200)
  assert.match(await res.text(), /"final":true/)
  assert.deepEqual(calls, ['private-0'])
})
