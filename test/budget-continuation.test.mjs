import assert from 'node:assert/strict'
import test from 'node:test'
import { comparisonRequest, taskSnapshot } from '../shared/task-checkpoint.mjs'
import { runMixed } from '../shared/web-tasks.mjs'

test('a comparison retry retains its approved limits and never reuses the previous bill', () => {
  const limits = { calls: 1, usd: 0 }
  const spec = {
    mode: 'parallel',
    steps: [
      { provider: 'ollama', model: 'one' },
      { provider: 'ollama', model: 'two' },
    ],
    demo: false,
    limits,
  }
  const previous = taskSnapshot({
    ...spec,
    budget: { calls: 1 },
    results: [{ status: 'done', output: 'done' }, { status: 'waiting' }],
  })
  const request = comparisonRequest(previous, [1])
  assert.deepEqual(request.limits, limits)
  assert.equal(request.budget, undefined)
  assert.deepEqual(request.steps, [spec.steps[1]])
})
test('a capped run is never split into multiple requests on the legacy client path', async () => {
  const spec = {
    mode: 'parallel',
    steps: Array.from({ length: 9 }, (_, i) => ({ provider: 'ollama', model: String(i) })),
    demo: false,
    limits: { calls: 2 },
  }
  const sent = []
  await runMixed(
    spec,
    new AbortController().signal,
    () => {},
    async (request) => sent.push(request),
    undefined,
    false,
    false,
  )
  assert.deepEqual(sent, [spec])
})
