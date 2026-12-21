import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createScheduler } from '../shared/concurrency.mjs'

function fixture(providers, options = {}) {
  const controller = new AbortController()
  const steps = providers.map((provider) => ({ provider }))
  const schedule = createScheduler({
    steps,
    signal: controller.signal,
    resources: () => ({ cores: 10 }),
    ...options,
  })
  const started = []
  const gates = providers.map(() => Promise.withResolvers())
  const completed = Promise.allSettled(
    gates.map((gate, index) =>
      schedule(index, () => {
        started.push(index)
        return gate.promise
      }),
    ),
  )
  return { controller, started, gates, completed }
}

// Settle the active requests, let the scheduler publish their results, then admit queued work.
function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 })
  return async (ms = 1) => {
    await setImmediate()
    t.mock.timers.tick(ms)
    await setImmediate()
  }
}

test('the CPU and memory window adapts without interrupting work already in progress', async (t) => {
  const tick = clock(t)
  let freeBytes = Infinity
  const { started, gates, completed } = fixture(
    ['qwen', 'codex', 'deepseek', 'agy', 'openai', 'gemini', 'claude', 'pangu', 'doubao'],
    { resources: () => ({ cores: 2, freeBytes }) },
  )
  assert.deepEqual(started, [0, 1, 2, 3])
  freeBytes = 100
  gates.slice(0, 3).forEach((g) => g.resolve())
  await tick()
  assert.equal(started.length, 4)
  gates[3].resolve()
  await tick()
  assert.equal(started.length, 5)
  freeBytes = Infinity
  gates[4].resolve()
  await tick()
  assert.equal(started.length, 9)
  gates.slice(5).forEach((g) => g.resolve())
  assert.ok((await completed).every((r) => r.status === 'fulfilled'))
})

test('successes increase each provider window toward its own ceiling', async (t) => {
  const tick = clock(t)
  for (const [provider, ceiling] of [
    ['codex', 4],
    ['openrouter', 8],
  ]) {
    const { started, gates, completed } = fixture(Array(40).fill(provider))
    let done = 0
    let width = 3
    while (done < gates.length) {
      assert.equal(started.length - done, Math.min(width, gates.length - done))
      for (const index of started.slice(done)) gates[index].resolve()
      done = started.length
      width = Math.min(ceiling, width + 1)
      await tick()
    }
    assert.equal((await completed).length, gates.length)
  }
})

test('one congested provider pauses and recovers slowly without retrying or blocking others', async (t) => {
  const tick = clock(t)
  for (const error of [{ status: 429 }, { status: 503 }, { code: 'ETIMEDOUT' }, { code: 'ECLIEXIT' }]) {
    const { started, gates, completed } = fixture([...Array(7).fill('qwen'), ...Array(4).fill('codex')])
    assert.deepEqual(started, [0, 1, 2, 7, 8, 9])
    gates[0].reject(error)
    await tick()
    gates[1].resolve()
    gates[2].resolve()
    gates[7].resolve()
    await tick(998)
    assert.deepEqual(started.slice(6), [10])
    await tick(1)
    assert.deepEqual(started.slice(6), [10, 3])
    gates[3].resolve()
    await tick()
    assert.deepEqual(started.slice(6), [10, 3, 4])
    gates[4].resolve()
    await tick()
    assert.deepEqual(started.slice(6), [10, 3, 4, 5, 6])
    gates.forEach((g) => g.resolve())
    const results = await completed
    assert.equal(results[0].reason, error)
    assert.ok(results.slice(1).every((r) => r.status === 'fulfilled'))
  }
})

test('manual web handoffs bypass a serial legacy server and abort clears its pending queue', async (t) => {
  const tick = clock(t)
  const { started, gates, completed, controller } = fixture(
    ['codex', 'codex', 'moonshotWeb', 'agy', 'deepseekWeb'],
    { maxConcurrent: 1 },
  )
  assert.deepEqual(started, [0, 2, 4])
  controller.abort()
  gates.forEach((gate) => gate.resolve())
  await tick(10000)
  assert.deepEqual(started, [0, 2, 4])
  const results = await completed
  assert.equal(results[1].reason, controller.signal.reason)
  assert.equal(results[3].reason, controller.signal.reason)
})

test('abort during a provider cooldown never starts a queued call', async (t) => {
  const tick = clock(t)
  const { started, gates, completed, controller } = fixture(['qwen', 'qwen'], { maxConcurrent: 1 })
  gates[0].reject({ status: 429 })
  await tick()
  controller.abort()
  await tick(10000)
  assert.deepEqual(started, [0])
  assert.equal((await completed)[1].reason, controller.signal.reason)
})

test('many providers stay within the overall cap and Ollama never loads multiple models at once', async (t) => {
  const tick = clock(t)
  const { started, gates, completed } = fixture([
    'ollama',
    'ollama',
    ...Array.from({ length: 30 }, (_, i) => 'p' + i),
  ])
  assert.equal(started.length, 12)
  assert.ok(!started.includes(1))
  gates[0].resolve()
  await tick()
  assert.equal(started.at(-1), 1)
  gates.forEach((g) => g.resolve())
  await tick()
  await tick()
  assert.equal((await completed).length, 32)
})
