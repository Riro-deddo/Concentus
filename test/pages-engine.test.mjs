import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect, runTask, sites } from '../pages/engine.mjs'

const ids = ['moonshotWeb', 'deepseekWeb', 'doubaoWeb']
const base = { ids, prompt: 'Plan a small book club.', lang: 'en' }
const single = { ...base, mode: 'single', ids: ids.slice(0, 1) }
const relay = { ...base, mode: 'relay' }
const start = (spec, step) => runTask(spec, new AbortController().signal, step)
const handoff =
  'Part one\n<concentus-handoff>{"progress":"Opening complete","next":"Set a date"}</concentus-handoff>'
const secret = 'api_key=synthetic_123456789'

test('Pages allows only the three official sites and uses the shared text checks', () => {
  assert.deepEqual(sites, [
    { id: 'deepseekWeb', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
    { id: 'doubaoWeb', name: 'Doubao', url: 'https://www.doubao.com/chat/' },
    { id: 'moonshotWeb', name: 'Kimi', url: 'https://www.kimi.com/' },
  ])
  assert.equal(inspect('Ordinary task'), '')
  for (const value of ['/Users/Reader/Documents', '127.0.0.1', 'UTC+08:00']) {
    assert.equal(inspect(value), 'private')
    assert.equal(inspect(value + ' ' + secret), 'secret')
  }
})

test('unsupported routes, malformed tasks and credentials are rejected before the first step', async () => {
  const started = []
  for (const changes of [
    { mode: 'other' },
    { lang: 'other' },
    { ids: [] },
    { ids: ['codex'] },
    { ids: ['museManual'] },
    { ids: ['deepseek'] },
    { ids: ['__proto__'] },
    { ids: new Array(1) },
    { ids },
    { mode: 'compare' },
    { mode: 'team', ids: [ids[0], ids[0]] },
    { mode: 'relay' },
    { ...relay, limit: 255 },
    { ...relay, limit: 32769 },
    { ...relay, limit: 256.5 },
    { prompt: ' ' },
    { prompt: 'x'.repeat(12001) },
    { prompt: secret },
  ]) {
    await assert.rejects(start({ ...single, ...changes }, (step) => started.push(step)))
  }
  assert.deepEqual(started, [])
})

test('single accepts exact length limits and preserves the text, including private warnings', async () => {
  const prompt = 'UTC+08:00'.padEnd(12000, 'x')
  const answer = 'A'.repeat(64000)
  const result = await start({ ...single, prompt }, async (step) => {
    assert.deepEqual(step, { index: 0, id: ids[0], stage: 'answer', prompt })
    return answer
  })
  assert.equal(result, answer)
  for (const bad of ['', '  ', 'x'.repeat(64001), null, 42, secret]) {
    await assert.rejects(start(single, async () => bad))
  }
})

test('comparison starts all sites together, keeps original selection order and makes no requests', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'))
  const selected = [...ids]
  const gates = ids.map(() => Promise.withResolvers())
  const started = []
  const task = start({ ...base, mode: 'compare', ids: selected }, (step) => {
    started.push(step)
    return gates[step.index].promise
  })
  selected.reverse()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    started,
    ids.map((id, index) => ({ id, index, stage: 'answer', prompt: base.prompt })),
  )
  for (const i of [2, 0, 1]) gates[i].resolve('Reply ' + i)
  assert.equal(await task, undefined)
  assert.equal(network.mock.callCount(), 0)
})

test('the relay follows explicit handoffs and ends immediately on a complete answer', async () => {
  const steps = []
  const result = await start(relay, async (step) => {
    steps.push(step)
    return step.index ? 'Saturday.' : handoff
  })
  assert.equal(result, 'Part one\n\nSaturday.')
  assert.deepEqual(
    steps.map(({ id, index, stage }) => [id, index, stage]),
    [
      [ids[0], 0, 'relay'],
      [ids[1], 1, 'relay'],
    ],
  )
  assert.match(steps[0].prompt, /4096 tokens/)
  assert.match(steps[1].prompt, /Set a date/)
  assert.match(steps[1].prompt, /Part one/)
  assert.equal(
    await start({ ...relay, lang: 'zh', limit: 256 }, (step) => {
      assert.equal(step.index, 0)
      assert.match(step.prompt, /256 Token/)
      return '已完成。'
    }),
    '已完成。',
  )
  await assert.rejects(start(relay, (step) => handoff.replace('Set a date', 'Continue ' + step.index)))
})

test('teams isolate first drafts, then share one snapshot for cross-review and finish with the lead', async () => {
  const steps = []
  const gate = Promise.withResolvers()
  const task = start({ ...base, mode: 'team' }, async (step) => {
    steps.push(step)
    if (step.stage === 'lead') {
      return JSON.stringify({ tasks: ids.map((_, i) => ({ id: i + 1, task: 'ANGLE-' + i })) })
    }
    if (step.stage === 'review') return 'Final report\n<concentus-review>[]</concentus-review>'
    if (step.index === 2) await gate.promise
    return 'OPINION-' + step.index
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(steps.length, 4)
  assert.match(steps[0].prompt, /JSON object with a tasks array/)
  for (const draft of steps.slice(1)) assert.doesNotMatch(draft.prompt, /OPINION-|ANGLE-/)
  gate.resolve()
  assert.equal(await task, 'Final report')
  assert.deepEqual(
    steps.map((s) => s.index),
    [0, 1, 2, 3, 4, 5, 6, 7],
  )
  assert.deepEqual(
    steps.map((s) => s.id),
    [ids[0], ...ids, ...ids, ids[0]],
  )
  assert.deepEqual(
    steps.map((s) => s.stage),
    ['lead', ...Array(6).fill('member'), 'review'],
  )
  for (const review of steps.slice(4, 7)) {
    assert.match(review.prompt, /ANGLE-1/)
    for (const i of [1, 2, 3]) assert.ok(review.prompt.includes('OPINION-' + i))
    assert.doesNotMatch(review.prompt, /OPINION-[456]/)
  }
  for (const i of [1, 2, 3, 4, 5, 6]) assert.ok(steps[7].prompt.includes('OPINION-' + i))
})

test('stop releases waiting steps without waiting for user input or accepting a late handoff', async () => {
  for (const mode of ['single', 'compare', 'team', 'relay']) {
    const ac = new AbortController()
    const spec = mode === 'single' ? single : { ...base, mode }
    const gate = Promise.withResolvers()
    let calls = 0
    const task = runTask(spec, ac.signal, () => {
      calls++
      return gate.promise
    })
    await new Promise((resolve) => setImmediate(resolve))
    ac.abort()
    await assert.rejects(task, { name: 'AbortError' })
    gate.resolve(handoff)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, mode === 'compare' ? ids.length : 1)
    await assert.rejects(runTask(spec, ac.signal, assert.fail), { name: 'AbortError' })
  }
})

test('a failed or sensitive reply cannot be forwarded to another site or produce a partial success', async () => {
  for (const mode of ['relay', 'compare', 'team']) {
    const seen = []
    await assert.rejects(
      start({ ...base, mode }, async (step) => {
        seen.push(step)
        if (step.stage === 'lead') return 'Use default checks'
        if (step.id === ids[0]) return secret
        return new Promise(() => {})
      }),
      /credentials/,
    )
    assert.ok(seen.every((s) => !s.prompt.includes(secret)))
    assert.ok(seen.every((s) => s.stage !== 'review'))
  }
})
