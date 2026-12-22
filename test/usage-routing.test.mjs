import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { execute, validate } from '../server/engine.mjs'
import { usageReport } from '../shared/usage-summary.mjs'

const steps = [
  { provider: 'codex', model: 'one' },
  { provider: 'agy', model: 'two' },
]
const base = { mode: 'parallel', prompt: 'test', steps }

async function run(spec, invoke) {
  const events = []
  await execute(validate(spec), {
    invoke,
    signal: new AbortController().signal,
    emit: (r) => events.push(r),
    resources: () => ({ cores: 8, freeBytes: 4 * 1024 ** 3 }),
  })
  return events.filter((r) => r.status === 'done').sort((a, b) => a.index - b.index)
}

test('overlapping calls isolate counters across rows, including real zero and invalid counts', async () => {
  const results = await run(base, async ({ model, onUsage }) => {
    if (model === 'one') {
      onUsage({ inputTokens: 324, outputTokens: 12 })
      await setImmediate()
      onUsage({ inputTokens: -2, outputTokens: 16, private: 'never forward' })
    } else onUsage({ inputTokens: Infinity, outputTokens: 0 })
    return model + ' reply'
  })
  assert.deepEqual(results, [
    { index: 0, status: 'done', output: 'one reply', inputTokens: 324, outputTokens: 16 },
    { index: 1, status: 'done', output: 'two reply', outputTokens: 0 },
  ])
})

test('blind review counts every call under its model, but never forwards usage to peers', async () => {
  let n = 0
  const spec = { ...base, team: { lead: 0, reviewer: 1, blind: true, rounds: 1 } }
  const results = await run(spec, async ({ model, prompt, onUsage }) => {
    assert.doesNotMatch(prompt, /inputTokens|outputTokens|90000/)
    onUsage({ inputTokens: 90000, outputTokens: model === 'one' ? 3 : 7 })
    n++
    return 'visible response'
  })
  assert.equal(n, 6)
  const report = usageReport(
    { ...spec, results },
    [steps[0], ...steps, ...steps, steps[1]],
    (s) => s.model,
    'en',
  )
  assert.deepEqual(report.total, ['Total', '6', '540,000', '30'])
  assert.deepEqual(report.groups, [
    ['one', '3', '270,000', '9'],
    ['two', '3', '270,000', '21'],
  ])
})

test('a finished relay with both result usage and a callback counts the step once', async () => {
  const results = await run({ ...base, mode: 'relay', tokenLimit: 500 }, async ({ onUsage }) => {
    onUsage({ inputTokens: 75, outputTokens: 18 })
    return { text: 'done', outputTokens: 18, limited: false, limitApplied: true }
  })
  assert.equal(results.length, 1)
  assert.equal(results[0].outputTokens, 18)
  assert.equal(results[0].inputTokens, 75)
  assert.equal(results[0].final, true)
})
