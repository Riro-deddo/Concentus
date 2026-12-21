import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { validate, execute } from '../server/engine.mjs'

const step = (provider, model = '', instruction = '') => ({ provider, model, instruction })
const task = (mode, ...steps) => ({ mode, prompt: '给出两种备选方案', steps })

async function run(spec, invoke, options = {}) {
  const events = []
  await execute(validate(spec), {
    invoke,
    signal: new AbortController().signal,
    emit: (event) => events.push({ ...event }),
    timeoutMs: 2000,
    ...options,
  })
  return events
}

test('validate trims the prompt and accepts the inclusive length limits', () => {
  const spec = task('relay', step('agy', '', '写'.repeat(1000)), step('ollama', 'qwen3:8b'))
  for (const length of [1, 12000]) {
    const prompt = '字'.repeat(length)
    assert.equal(validate({ ...spec, prompt: ' \n' + prompt + '\t ' }).prompt, prompt)
  }
  for (const prompt of ['  \n ', '字'.repeat(12001), null, 42]) {
    assert.throws(() => validate({ ...spec, prompt }))
  }
  assert.throws(() => validate(task('relay', step('agy', '', '写'.repeat(1001)), step('codex'))))
})

test('validate enforces provider names and requires a local model for Ollama', () => {
  for (const provider of ['codex', 'gemini', 'claude', 'agy', 'qwencli']) {
    assert.equal(validate(task('single', step(provider))).steps[0].provider, provider)
  }
  for (const invalid of [null, step('unknown'), step('constructor'), step('ollama', '  ')]) {
    assert.throws(() => validate(task('single', invalid)))
  }
  assert.throws(() => validate(task('other', step('codex'))))
  assert.throws(() => validate({ mode: 'single', prompt: 'x', steps: {} }))
})

test('validate enforces one model for single and two to six steps otherwise', () => {
  const steps = [
    step('codex'),
    step('gemini'),
    step('agy'),
    step('claude'),
    step('ollama', 'qwen3:8b'),
    step('ollama', 'gemma3:4b'),
  ]
  assert.throws(() => validate(task('single')))
  assert.throws(() => validate(task('single', ...steps.slice(0, 2))))
  for (const mode of ['parallel', 'relay']) {
    assert.throws(() => validate(task(mode, steps[0])))
    assert.equal(validate(task(mode, ...steps)).steps.length, 6)
    assert.throws(() => validate(task(mode, ...steps, step('ollama', 'llama3:8b'))))
  }
})

test('single forwards only the task to the chosen model and reports its output', async () => {
  const spec = task('single', step('ollama', 'qwen3:8b', '仅用于接力'))
  const calls = []
  const events = await run(spec, async ({ provider, model, prompt }) => {
    calls.push({ provider, model, prompt })
    return '结果'
  })
  assert.deepEqual(calls, [{ provider: 'ollama', model: 'qwen3:8b', prompt: spec.prompt }])
  assert.deepEqual(
    events.map((e) => [e.index, e.status]),
    [
      [0, 'running'],
      [0, 'done'],
    ],
  )
  assert.equal(events[1].output, '结果')
})

test('parallel overlaps calls and keeps a failed model isolated', async () => {
  const spec = task('parallel', step('codex'), step('gemini', '', '仅用于接力'), step('agy'))
  const prompts = []
  let active = 0
  let peak = 0
  const events = await run(spec, async ({ provider, prompt }) => {
    prompts.push(prompt)
    peak = Math.max(peak, ++active)
    await setImmediate()
    active--
    if (provider === 'gemini') throw new Error('测试错误')
    return provider
  })
  assert.equal(peak, 3)
  assert.deepEqual(prompts, Array(3).fill(spec.prompt))
  const byIndex = spec.steps.map((_, i) => events.filter((e) => e.index === i))
  assert.deepEqual(
    byIndex.map((list) => list.map((e) => e.status)),
    [
      ['running', 'done'],
      ['running', 'error'],
      ['running', 'done'],
    ],
  )
  assert.equal(byIndex[0][1].output, 'codex')
  assert.ok(byIndex[1][1].error)
  assert.equal(byIndex[2][1].output, 'agy')
})

test('relay includes the task, current instruction and only the preceding output', async () => {
  const spec = task(
    'relay',
    step('codex', '', '列出大纲'),
    step('gemini', '', '审查假设'),
    step('agy', '', '整理定稿'),
  )
  const answers = ['draft_A', 'review_B', 'final_C']
  const calls = []
  const events = await run(spec, async ({ provider, prompt }) => {
    calls.push({ provider, prompt })
    await setImmediate()
    return answers[calls.length - 1]
  })
  assert.deepEqual(
    events.map((e) => [e.index, e.status]),
    [
      [0, 'running'],
      [0, 'done'],
      [1, 'running'],
      [1, 'done'],
      [2, 'running'],
      [2, 'done'],
    ],
  )
  assert.deepEqual(
    calls.map((c) => c.provider),
    spec.steps.map((s) => s.provider),
  )
  for (const [i, { prompt }] of calls.entries()) {
    assert.ok(prompt.includes(spec.prompt))
    assert.ok(prompt.includes(spec.steps[i].instruction))
    if (i > 0) assert.ok(prompt.includes(answers[i - 1]))
  }
  assert.ok(!calls[2].prompt.includes(answers[0]))
  assert.equal(events.at(-1).output, answers[2])
})

test('a failed relay step skips every remaining step', async () => {
  const spec = task('relay', step('agy'), step('codex'), step('gemini'), step('claude'))
  const calls = []
  const events = await run(spec, async ({ provider }) => {
    calls.push(provider)
    if (provider === 'codex') throw new Error('额度不足')
    return '已完成'
  })
  assert.deepEqual(calls, ['agy', 'codex'])
  assert.deepEqual(
    events.map((e) => [e.index, e.status]),
    [
      [0, 'running'],
      [0, 'done'],
      [1, 'running'],
      [1, 'error'],
      [2, 'skipped'],
      [3, 'skipped'],
    ],
  )
})

test('a timed-out call is aborted and reported as a step error', async () => {
  let received
  const events = await run(
    task('single', step('codex')),
    async ({ signal }) => {
      received = signal
      return setTimeout(2000, 'late', { signal })
    },
    { timeoutMs: 20 },
  )
  assert.equal(received.aborted, true)
  assert.deepEqual(
    events.map((e) => e.status),
    ['running', 'error'],
  )
  assert.ok(events.at(-1).error)
})

test('cancelling an active relay rejects execution and prevents the next call', async () => {
  const controller = new AbortController()
  const calls = []
  const spec = task('relay', step('codex'), step('gemini'))
  const pending = run(
    spec,
    async ({ signal }) => {
      calls.push(signal)
      queueMicrotask(() => controller.abort())
      return setTimeout(2000, 'late', { signal })
    },
    { signal: controller.signal },
  )
  await assert.rejects(pending)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].aborted, true)
})
