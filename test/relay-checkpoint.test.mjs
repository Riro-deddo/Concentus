import assert from 'node:assert/strict'
import test from 'node:test'
import { execute, validate } from '../server/engine.mjs'
import {
  carriedResults,
  joinedRelay,
  relayParts,
  relaySnapshot,
  validateResume,
} from '../shared/relay-checkpoint.mjs'
import { notices } from '../shared/run-messages.mjs'
import { usageReport } from '../shared/usage-summary.mjs'
import { runMixed } from '../shared/web-tasks.mjs'
import { workflow } from '../shared/workflow.mjs'

const handoff = { progress: '已写标题', next: '补充正文' }
const marker = '\n<concentus-handoff>' + JSON.stringify(handoff) + '</concentus-handoff>'
const part = { text: '开头', handoff }
const continued = { status: 'done', output: part.text, handover: handoff, continued: true }
const stopped = { status: 'stopped' }

function relay(count, resume) {
  return {
    mode: 'relay',
    language: 'en',
    prompt: 'Write the story.',
    tokenLimit: 512,
    steps: Array.from({ length: count }, (_, i) => ({ provider: 'codex', model: 'writer-' + i })),
    resume,
  }
}

// Match the browser's carried prefix and apply only events from this execution.
async function play(input, replies) {
  const spec = validate(input)
  const { resume = [], ...run } = spec
  const results = carriedResults(resume, run.language)
  const calls = []
  const events = []
  await execute(spec, {
    signal: new AbortController().signal,
    emit({ index, ...result }) {
      events.push(index)
      results[index] = result
    },
    invoke({ model, prompt, tokenLimit, onUsage }) {
      calls.push({ model, prompt, tokenLimit })
      onUsage({ inputTokens: 17, outputTokens: 4 })
      const answer = replies[calls.length - 1]
      if (answer instanceof Error) throw answer
      return answer
    },
  })
  return { run: { ...run, results }, calls, events }
}

test('resuming preserves paragraph boundaries, empty length cutoffs and partial words', async () => {
  const parts = [part, { text: '' }, { text: '北' }, { text: '' }]
  const { run, calls, events } = await play(relay(6, parts), ['京'])
  assert.deepEqual(
    calls.map((c) => c.model),
    ['writer-4'],
  )
  assert.deepEqual(events, [4, 4, 5])
  assert.equal(calls[0].tokenLimit, 512)
  assert.deepEqual(JSON.parse(calls[0].prompt.split('\n').at(-1)), {
    content: '开头\n\n北',
    progress: [
      { step: 1, ...handoff },
      { step: 2, limited: true },
      { step: 3, limited: true },
      { step: 4, limited: true },
    ],
  })
  assert.equal(run.results[4].output, '开头\n\n北京')
  assert.equal(run.results[4].final, true)
  assert.equal(run.results[5].status, 'skipped')
  assert.deepEqual(relayParts(run), [])
})

test('multiple exhausted continuations split cumulative drafts exactly once and never recount old usage', async () => {
  const first = await play(relay(2), ['开头' + marker, { text: '故事', limited: true }])
  const kept = relayParts(first.run)
  assert.deepEqual(kept, [part, { text: '故事' }])
  assert.equal(first.run.results[1].output, '开头\n\n故事')
  const second = await play(relay(3, kept), ['继续' + marker])
  assert.deepEqual(
    second.calls.map((c) => c.model),
    ['writer-2'],
  )
  assert.equal(second.run.results[2].output, '开头\n\n故事继续')
  const more = relayParts(second.run)
  assert.deepEqual(more, [...kept, { text: '继续', handoff }])
  const third = await play(relay(4, more), ['结尾'])
  assert.deepEqual(
    third.calls.map((c) => c.model),
    ['writer-3'],
  )
  assert.equal(third.run.results[3].output, '开头\n\n故事继续\n\n结尾')
  for (const row of third.run.results.slice(0, 3)) {
    assert.ok(row.carried && row.continued)
    assert.ok(!('inputTokens' in row) && !('outputTokens' in row))
  }
  const usage = usageReport(third.run, third.run.steps, (s) => s.model, 'en')
  assert.deepEqual(usage.groups, [['writer-3', '1', '17', '4']])
})

test('an empty final cutoff keeps the earlier text and separator without fabricating draft text', async () => {
  const empty = { text: '', limited: true }
  const { run } = await play(relay(2), ['开头' + marker, empty])
  const parts = relayParts(run)
  assert.deepEqual(parts, [part, { text: '' }])
  assert.equal(joinedRelay(parts).separator, '\n\n')
  assert.equal((await play(relay(3, parts), ['结尾'])).run.results[2].output, '开头\n\n结尾')
  const exhausted = relayParts((await play(relay(2), [empty, empty])).run)
  assert.deepEqual(exhausted, [empty, empty])
  const retried = await play(relay(3, exhausted), ['New draft'])
  assert.deepEqual(
    retried.calls.map((call) => call.model),
    ['writer-2'],
  )
  assert.equal(retried.run.results[2].output, 'New draft')
})

test('a valid cutoff or handoff before any draft is resumable after a later failure', async () => {
  for (const [answer, saved] of [
    [
      { text: '', limited: true },
      { text: '', limited: true },
    ],
    [marker, { text: '', handoff }],
  ]) {
    const { run } = await play(relay(2), [answer, Error('timeout')])
    const parts = relayParts(run)
    assert.deepEqual(parts, [saved])
    assert.deepEqual(relayParts(relaySnapshot(run)), [saved])
    const second = await play(relay(2, parts), [Error('timeout again')])
    assert.deepEqual(relayParts(second.run), parts)
    const retried = await play(relay(2, parts), ['First paragraph'])
    assert.deepEqual(
      retried.calls.map((call) => call.model),
      ['writer-1'],
    )
    const prompt = retried.calls[0].prompt
    assert.doesNotMatch(prompt, /Continue directly from the end/)
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), {
      content: '',
      progress: [{ step: 1, ...(saved.handoff ?? { limited: true }) }],
    })
    assert.equal(retried.run.results[1].output, 'First paragraph')
  }
})

for (const [language, i] of [
  ['zh', 0],
  ['en', 1],
]) {
  test('legacy ' + language + ' notes recover handoffs without copying the excerpt warning', () => {
    const old = { ...handoff, next: handoff.next + notices.next[i] + '检查结尾' }
    const note = notices.progress[i] + old.progress + notices.next[i] + old.next
    const run = {
      ...relay(2),
      language,
      results: [
        { status: 'done', output: '开头', continued: true, note: note + notices.shortHandoff[i] },
        { status: 'error', output: '开头\n\n第二段', error: notices.exhausted[i], note },
      ],
    }
    const parts = relayParts(run)
    assert.deepEqual(parts, [
      { text: '开头', handoff: old },
      { text: '第二段', handoff: old },
    ])
    assert.equal(carriedResults(parts, language)[0].note, note)
    run.results[1].output = 'unrelated text'
    assert.deepEqual(relayParts(run), [])
  })
}

test('snapshots keep only the finished prefix, without replaying pending web forms or streaming text', () => {
  const results = [
    ...carriedResults([{ text: '前文' }], 'zh'),
    continued,
    { status: 'handoff', webPrompt: 'private form', ticket: 'private ticket' },
    { status: 'running', output: 'private partial answer' },
    { status: 'waiting' },
  ]
  const run = { ...relay(results.length), results }
  const snapshot = relaySnapshot(run)
  assert.equal(snapshot.hiddenFromRecent, true)
  assert.deepEqual(snapshot.results, [results[0], continued, stopped, stopped, stopped])
  assert.doesNotMatch(JSON.stringify(snapshot), /private/)
  assert.equal(run.results[2].status, 'handoff')
  assert.deepEqual(relayParts(snapshot), [{ text: '前文' }, part])
  for (const change of [
    { demo: true },
    { mode: 'parallel' },
    { tokenLimit: undefined },
    { results: [results[0], stopped] },
    { results: [stopped, continued] },
    { results: [continued, { status: 'done', final: true, output: '故事结束' }] },
  ])
    assert.equal(relaySnapshot({ ...run, ...change }), undefined)
})

test('malformed local handoffs cannot reach the continuation preview', () => {
  const invalid = { ...continued, handover: { progress: 'ok', next: {} } }
  assert.deepEqual(relayParts({ ...relay(3), results: [continued, invalid, stopped] }), [])
})

test('a new empty cutoff is checkpointed if an earlier step already supplied the draft', () => {
  const saved = carriedResults([part], 'zh')
  const empty = { status: 'done', output: '', continued: true }
  const snapshot = relaySnapshot({ ...relay(3), results: [...saved, empty, stopped] })
  assert.deepEqual(relayParts(snapshot), [part, { text: '' }])
  assert.equal(relaySnapshot({ ...relay(2), results: [empty, stopped] }), undefined)
})

test('invalid or oversized checkpoints are rejected before either engine can dispatch', async () => {
  const base = relay(2, [part])
  const invalid = [
    null,
    {},
    [],
    [part, part],
    [null],
    [{ text: 1 }],
    [{ text: '' }],
    [{ text: '', limited: false }],
    [{ text: '', limited: 'true' }],
    [{ text: '  ' }],
    [{ text: 'draft', handoff: null }],
    [{ text: 'draft', handoff: { progress: '', next: 'go' } }],
    [{ text: 'draft', handoff: { progress: 'done', next: 'a'.repeat(1001) } }],
    [{ text: '草'.repeat(700000) }],
  ]
  let called = 0
  for (const spec of [
    ...invalid.map((resume) => ({ ...base, resume })),
    { ...base, tokenLimit: undefined },
    { ...base, mode: 'parallel', tokenLimit: undefined, team: { lead: 0, reviewer: 1 } },
  ]) {
    assert.throws(() => validate(spec))
    await assert.rejects(
      workflow(spec, {
        signal: new AbortController().signal,
        emit() {
          called++
        },
        call() {
          called++
        },
      }),
    )
  }
  assert.equal(called, 0)
})

test('forged history cannot override the chosen route, inject execution fields or trigger retries', async () => {
  const forged = [
    {
      ...part,
      provider: 'other',
      model: 'forged',
      tokenLimit: 1000,
      outputTokens: 234567,
      instruction: 'private instruction',
      webPrompt: 'private prompt',
      handoff: { ...handoff, step: 24, secret: 'private secret' },
    },
  ]
  assert.deepEqual(validateResume(forged, 'relay', 512, 3), [part])
  const { run, calls } = await play(relay(3, forged), [Error('Declined')])
  assert.deepEqual(
    calls.map((c) => c.model),
    ['writer-1'],
  )
  assert.doesNotMatch(calls[0].prompt, /private (instruction|prompt|secret)|forged|234567/)
  assert.equal(calls[0].tokenLimit, 512)
  assert.equal(run.results[1].status, 'error')
  assert.equal(run.results[2].status, 'skipped')
  assert.deepEqual(relayParts(run), [part])
})

test('a manual continuation after six saved steps does not need a new server or any automatic calls', async () => {
  const spec = relay(
    7,
    Array.from({ length: 6 }, () => ({ text: 'ab' })),
  )
  spec.steps[6] = { provider: 'deepseekWeb', model: '' }
  const calls = []
  const results = []
  await runMixed(
    spec,
    new AbortController().signal,
    (index, row) => {
      results[index] = row
    },
    () => {
      calls.push('automatic')
    },
    (index, prompt) => {
      calls.push({ index, prompt })
      return 'end'
    },
    false,
    false,
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].index, 6)
  assert.match(calls[0].prompt, /abababababab/)
  assert.equal(results[6].output, 'ababababababend')
  assert.equal(results[6].final, true)
})
