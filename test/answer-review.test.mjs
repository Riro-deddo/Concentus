import assert from 'node:assert/strict'
import test from 'node:test'
import { autoPlan } from '../shared/auto-plan.mjs'
import { checkMessage } from '../shared/answer-checks.mjs'
import { correctionRequest, learnTask } from '../shared/answer-review.mjs'
import { continueThread, finalAnswer, reviewDecision } from '../shared/conversation.mjs'

test('a format-only pass cannot resolve an unverified review, including retries and older records', () => {
  const done = (output) => ({ status: 'done', output })
  for (const [prompt, wrong, incomplete] of [
    ['请计算 2+2。只用一行回答。', '2+2=5', '2+3=5'],
    ['Calculate 2+2. Return one line.', '5', '2+3=5'],
    ['Calculate 2+2. Return JSON.', '5', '{"answer":5}'],
  ]) {
    const source = { mode: 'single', prompt, automatic: true, results: [done(wrong), done(incomplete)] }
    for (const run of [
      source,
      { ...source, reviewInput: 'guided', correctionChecks: ['arithmetic'] },
      {
        ...source,
        automatic: false,
        reviewInput: 'original',
        correctionChecks: ['arithmetic'],
        results: [done(incomplete)],
      },
    ]) {
      assert.equal(reviewDecision(run), 'pending')
      assert.equal(finalAnswer(run), '')
      assert.equal(continueThread(run), undefined)
      assert.equal(reviewDecision({ ...run, acceptedReview: true }), 'accepted')
      assert.equal(finalAnswer({ ...run, acceptedReview: true }), incomplete)
      assert.equal(reviewDecision({ ...run, results: [...run.results.slice(0, -1), done('4')] }), 'passed')
    }
  }
})

test('the original failed check survives a standalone retry even without a direct math question', () => {
  const run = {
    mode: 'single',
    prompt: 'Return one line.',
    reviewInput: 'guided',
    correctionChecks: ['arithmetic'],
    results: [{ status: 'done', output: 'All done' }],
  }
  assert.equal(reviewDecision(run), 'pending')
})

const primary = { provider: 'codex', model: 'model-a', instruction: '' }
const reserve = { provider: 'ollama', model: 'model-b', instruction: '' }
const manual = { provider: 'deepseekWeb', model: '', instruction: '' }
const spec = {
  prompt: 'Return only valid JSON.',
  language: 'en',
  mode: 'single',
  demo: false,
  automatic: true,
  routing: 'direct',
  steps: [primary],
}
const valid = { attempted: true, status: 'done', elapsedMs: 450, output: '{"ok":true}' }
const invalid = { ...valid, output: 'PRIVATE FIRST ANSWER' }
const failure = { ...valid, status: 'error', output: undefined, error: 'PRIVATE PROVIDER ERROR' }

test('examples, translation, negation and format questions never spend an extra call or lower a grade', () => {
  for (const prompt of [
    '翻译成中文：Return JSON only.',
    '把下面的内容译成英文：\n仅输出 JSON。\n只用一行。',
    'Translate into English: 请只返回 JSON.',
    'Translate the following text:\nReturn JSON only.\nUse at most 2 words.',
    '请用中文解释 JSON 是什么，别输出 JSON。',
    '不要用 JSON。解释为什么接口会返回 JSON。',
    'Explain this example: return JSON only.',
    'How can I return JSON from a Flask endpoint?',
    'Can I return JSON only?',
    '如何让接口输出 JSON？',
    '请解释为什么用 JSON 格式返回。',
    "请解释这句话的意思：'Return JSON only.'",
    'You may return JSON or text.',
    'Return JSON or Markdown.',
    '可以用 JSON 或纯文字回复。',
    'The instructions say to write exactly 2 words.',
    'How do I output a single line?',
    '先返回一行摘要，再给出三个要点。',
    '摘要不超过10字。正文详细展开。',
    '摘要，10字以内。正文分两段。',
    '输出一行或两行均可。',
    '输出一行或者 2 行均可。',
    'Write a summary of at most 5 words. Explain the method below.',
    'Summary: up to 5 words. Include an explanation.',
    'First return a one line summary, then give three bullet points.',
    'What does “calculate” mean?',
  ]) {
    const plan = autoPlan({ prompt, selected: ['a', 'b'] }, { models: { a: primary, b: reserve } })
    assert.equal(plan.backup, undefined, prompt)
    const input = { ...spec, prompt }
    const row = { ...valid, output: '仅返回 JSON。\nHere is my explanation.' }
    assert.equal(correctionRequest(input, row, reserve), undefined, prompt)
    const [profile] = learnTask([], { ...input, results: [row] })
    assert.equal(profile.checks, 0, prompt)
    assert.equal(profile.successes, 1)
  }
  for (const prompt of [
    '请只返回 JSON',
    'Return JSON only.',
    '请以 JSON 格式返回',
    'Extract the fields and return valid JSON.',
    '提取字段并返回 JSON。',
  ]) {
    assert.ok(correctionRequest({ ...spec, prompt }, invalid, reserve), prompt)
    assert.equal(correctionRequest({ ...spec, prompt }, valid, reserve), undefined)
  }
})

test('arithmetic credit for direct questions requires a result tied to the requested expression', () => {
  const problem = { ...spec, prompt: '请计算 2 + 2' }
  const sample = (output) => learnTask([], { ...problem, results: [{ ...valid, output }] })[0]
  for (const answer of ['2 + 3 = 5', '1 + 1 = 2\n3 + 4 = 7', 'The intermediate step is 8 + 1 = 9'])
    assert.equal(sample(answer).passed, 0, answer)
  for (const answer of ['4', '(2 + 2) = 4', '答案：2＋2＝4。', 'Result: 2 + 2 = 4.'])
    assert.equal(sample(answer).passed, 1, answer)
  assert.equal(sample('答案：2×2＝4。').checks, 0)
  const [ambiguous] = learnTask([], {
    ...problem,
    prompt: 'Help with 2+2? Use one line.',
    results: [{ ...valid, output: '3+4=7' }],
  })
  assert.equal(ambiguous.checks, 0)
  assert.equal(sample('1 + 1 = 2\n3 + 4 = 7').checks, 0)
  for (const output of ['5', '2+2=5']) assert.ok(correctionRequest(problem, { ...valid, output }, reserve))
})

test('politeness cannot award credit for unrelated equations or a matching presentation alone', () => {
  for (const prompt of [
    '请帮忙计算 2+2。只用一行回答。',
    '帮我计算一下 2+2。只写结果。',
    '请问 ２＋２ 等于多少？用一行回答。',
    'Please calculate 2+2.',
    'Could you please calculate 2+2? Return only one line.',
  ]) {
    const sample = (output) => learnTask([], { ...spec, prompt, results: [{ ...valid, output }] })[0]
    for (const answer of ['2+3=5', '2×2=4', '1+3=4']) assert.equal(sample(answer).checks, 0, prompt)
    assert.equal(sample('4').passed, 1, prompt)
    assert.equal(sample('5').passed, 0, prompt)
    assert.equal(sample('5').checks, 1, prompt)
  }
})

test('optional formats across clauses never spend a conditional review on valid alternatives', () => {
  for (const prompt of [
    '请输出 JSON，也可以用 Markdown。',
    '请输出 JSON；也可以用 Markdown。',
    '请输出 JSON。Markdown 也可以。',
    '只输出 JSON，其他格式均可。',
    'Return JSON. Markdown is also fine.',
    'Return JSON. You may also use plain text.',
    'Return valid JSON if you can.',
  ]) {
    const input = { ...spec, prompt }
    const plan = autoPlan({ prompt, selected: ['a', 'b'] }, { models: { a: primary, b: reserve } })
    assert.equal(plan.backup, undefined, prompt)
    assert.equal(correctionRequest(input, invalid, reserve), undefined, prompt)
    assert.equal(learnTask([], { ...input, results: [invalid] })[0].checks, 0, prompt)
  }
})

test('a failed deterministic check can request exactly one new, independent answer', () => {
  const draft = { prompt: spec.prompt, selected: ['a', 'b'] }
  const route = autoPlan(draft, { models: { a: primary, b: reserve }, profiles: [] })
  assert.deepEqual(route.selected, ['a'])
  assert.equal(route.backup, 'b')
  assert.equal(route.maxCalls, 2)
  const review = correctionRequest(
    { ...spec, source: 'PRIVATE SOURCE', steps: [{ ...primary, instruction: 'PRIVATE INSTRUCTION' }] },
    { ...invalid, error: failure.error, note: 'PRIVATE NOTE' },
    { ...reserve, instruction: 'PRIVATE MODEL INSTRUCTION', id: 'PRIVATE SLOT' },
  )
  assert.deepEqual(review, {
    language: 'en',
    mode: 'single',
    demo: false,
    prompt: spec.prompt + '\n\n' + checkMessage(['json'], 'en'),
    steps: [reserve],
  })
  assert.doesNotMatch(JSON.stringify(review), /PRIVATE/)
  assert.equal(correctionRequest(review, invalid, primary), undefined)
  assert.equal(correctionRequest(spec, invalid, undefined), undefined)
  assert.equal(correctionRequest(spec, valid, reserve), undefined)
  assert.equal(correctionRequest({ ...spec, prompt: 'Write a story.' }, invalid, reserve), undefined)
})

test('use the task language and never truncate original instructions to add a hint', () => {
  const zh = { ...spec, prompt: '请用一行作答', language: 'zh' }
  const multiline = { ...valid, output: 'first\nsecond' }
  const request = correctionRequest(zh, multiline, reserve)
  assert.equal(request.prompt, zh.prompt + '\n\n' + checkMessage(['line'], 'zh'))
  const prompt = 'Return JSON only. '.padEnd(12_000, 'a')
  assert.equal(correctionRequest({ ...spec, prompt }, invalid, reserve).prompt, prompt)
})

test('never expand recipients for private context, a budgeted run, manual handoff, or recovery', () => {
  const patches = [
    { automatic: false },
    { routing: 'review' },
    { mode: 'parallel' },
    { steps: [primary, reserve] },
    { demo: true },
    { team: { lead: 0, reviewer: 0 } },
    { limits: { calls: 1 } },
    { limits: { usd: 1 } },
    { limits: { outputTokens: 500 } },
    { tokenLimit: 1024 },
    { handoff: true },
    { resume: [{ output: 'previous answer' }] },
    { resumeTeam: { rows: [] } },
    { prompt: 'Return JSON only. Prior turns included.', thread: { question: spec.prompt, turns: [] } },
    { sharedMaterial: 'confidential shared attachment' },
    { steps: [{ ...primary, material: 'private assignment' }] },
    { steps: [manual] },
  ]
  for (const patch of patches)
    assert.equal(correctionRequest({ ...spec, ...patch }, invalid, reserve), undefined, JSON.stringify(patch))
  for (const backup of [
    primary,
    { ...primary, model: 'MODEL-A' },
    manual,
    { ...reserve, material: 'secret' },
  ])
    assert.equal(correctionRequest(spec, invalid, backup), undefined)
})

test('carried, partial, failed and empty results cannot authorize a correction', () => {
  for (const patch of [
    { attempted: false },
    { attempted: undefined },
    { budget: { calls: 1, reservedUsd: 0.5 } },
    { carried: true },
    { output: '' },
    { status: 'waiting' },
    { status: 'running' },
    { status: 'stopped' },
    { status: 'handoff' },
    { status: 'skipped', duplicateOf: 1 },
    { status: 'error', error: 'local failure' },
  ])
    assert.equal(correctionRequest(spec, { ...invalid, ...patch }, reserve), undefined, JSON.stringify(patch))
})

test('learn only aggregated attempted results and separate successful transport from valid output', () => {
  const prior = learnTask([], { ...spec, results: [invalid] })
  assert.deepEqual(prior, [
    {
      provider: primary.provider,
      model: primary.model,
      kind: 'structured',
      attempts: 1,
      successes: 1,
      timed: 1,
      totalMs: 450,
      checks: 1,
      passed: 0,
      plans: 0,
      planned: 0,
    },
  ])
  const next = learnTask(prior, { ...spec, results: [valid] })
  const final = learnTask(next, { ...spec, results: [failure] })
  assert.deepEqual(final, [
    { ...prior[0], attempts: 3, successes: 2, timed: 2, totalMs: 900, checks: 2, passed: 1 },
  ])
  assert.equal(prior[0].attempts, 1)
  assert.doesNotMatch(JSON.stringify(final), /PRIVATE|Return only|output|prompt/)
  for (const patch of [
    { attempted: undefined },
    { attempted: false },
    { carried: true },
    { status: 'running' },
    { status: 'stopped' },
    { status: 'skipped', duplicateOf: 1 },
    { status: 'waiting' },
  ])
    assert.deepEqual(learnTask(final, { ...spec, results: [{ ...valid, ...patch }] }), final)
  for (const patch of [{ demo: true }, { handoff: true }, { steps: [manual] }])
    assert.deepEqual(learnTask(final, { ...spec, ...patch, results: [valid] }), final)
})

test('a valid format cannot earn credit for unverifiable or incorrect arithmetic', () => {
  for (const [prompt, output, checks, passed] of [
    ['请计算 2+2。只用一行作答。', '2+3=5', 0, 0],
    ['请计算 2+2，输出一行 JSON。', '5', 1, 0],
    ['请计算 2+2，输出一行 JSON。', '4', 1, 1],
  ]) {
    const [row] = learnTask([], { ...spec, prompt, results: [{ ...valid, output }] })
    assert.equal(row.checks, checks)
    assert.equal(row.passed, passed)
  }
})

test('local history is never learned as a current instruction or retained in a profile', () => {
  const [sample] = learnTask([], {
    ...spec,
    prompt: 'Private past turn. Return JSON only.',
    thread: { question: 'Write a poem.', turns: [{ question: 'Private past turn' }] },
    results: [invalid],
  })
  assert.equal(sample.kind, 'writing')
  assert.equal(sample.successes, 1)
  assert.equal(sample.checks, 0)
  assert.doesNotMatch(JSON.stringify(sample), /Private|poem|JSON/)
})

test('only the lead and reviewer own their respective outcomes, skipping drafts and quiet turns', () => {
  const opening = { ...invalid, tasks: ['angle A', 'angle B'], elapsedMs: 10 }
  const teamRun = {
    ...spec,
    mode: 'parallel',
    steps: [primary, reserve],
    team: { lead: 1, reviewer: 0, rounds: 1 },
    results: [
      opening,
      failure,
      invalid,
      { ...invalid, status: 'skipped' },
      invalid,
      { ...valid, final: true },
    ],
  }
  const rows = learnTask([], teamRun)
  assert.equal(rows.length, 2)
  const [lead, reviewer] = [reserve, primary].map((step) => rows.find((r) => r.model === step.model))
  assert.equal(lead.plans, 1)
  assert.equal(lead.planned, 1)
  assert.equal(lead.attempts, 1)
  assert.equal(lead.totalMs, 10)
  assert.equal(lead.checks, 0)
  assert.equal(reviewer.attempts, 1)
  assert.equal(reviewer.totalMs, 450)
  assert.equal(reviewer.passed, 1)
  assert.equal(reviewer.plans, 0)
  for (const patch of [{ auto: true }, { blind: true }])
    assert.deepEqual(learnTask([], { ...teamRun, team: { ...teamRun.team, ...patch } }), [reviewer])
  for (const opener of [
    { ...opening, note: 'default assignments' },
    { ...opening, tasks: undefined },
    failure,
  ]) {
    const learned = learnTask([], { ...teamRun, results: [opener, valid, valid, failure] })
    const host = learned.find((r) => r.model === reserve.model)
    assert.equal(host.plans, 1)
    assert.equal(host.planned, 0)
    assert.equal(learned.find((r) => r.model === primary.model).successes, 0)
  }
})

test('relay fragments cannot earn answer credit and a carried final cannot count twice', () => {
  const relay = { ...spec, mode: 'relay', steps: [primary, reserve] }
  const [summary] = learnTask([], {
    ...relay,
    results: [
      { ...invalid, continued: true },
      { ...valid, final: true },
    ],
  })
  assert.equal(summary.model, reserve.model)
  assert.equal(summary.passed, 1)
  assert.deepEqual(
    learnTask([], {
      ...relay,
      results: [
        { ...invalid, continued: true },
        { ...valid, final: true, carried: true },
      ],
    }),
    [],
  )
})

test('a failed, stopped or pending conditional review cannot reuse the rejected draft or occupy a checkpoint', async () => {
  const { finalAnswer } = await import('../shared/conversation.mjs')
  const { taskSnapshot } = await import('../shared/task-checkpoint.mjs')
  const review = { ...spec, steps: [primary, reserve] }
  for (const status of ['error', 'running', 'waiting', 'stopped']) {
    const saved = taskSnapshot({ ...review, results: [invalid, { ...failure, status }] })
    assert.equal(saved.interrupted, undefined)
    assert.equal(saved.results.length, 2)
    assert.equal(saved.results[0].output, invalid.output)
    assert.equal(finalAnswer(saved), '')
  }
  const fixed = taskSnapshot({ ...review, results: [invalid, valid] })
  assert.equal(finalAnswer(fixed), valid.output)
  assert.equal(taskSnapshot({ ...spec, results: [failure] }).interrupted, true)
})
