import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { workflow } from '../shared/workflow.mjs'
import { execute, validate } from '../server/engine.mjs'

const prompt = '为社区活动设计一张海报'
const steps = Array.from({ length: 6 }, (_, i) => ({
  provider: 'private_client_' + i,
  model: 'private_model_' + i,
  instruction: 'private_old_instruction_' + i,
}))
const parallel = (n = 2, lead = 0, reviewer = lead) => ({
  prompt,
  mode: 'parallel',
  steps: steps.slice(0, n),
  team: { lead, reviewer },
})
const relay = (n = 2) => ({ prompt, mode: 'relay', steps: steps.slice(0, n), tokenLimit: 1000 })
const plan = JSON.stringify({
  tasks: [
    { id: 2, task: '设计配色' },
    { id: 1, task: '撰写标语' },
  ],
})
const transfer = '<concentus-handoff>{"progress":"已写主标题","next":"补充地点"}</concentus-handoff>'

async function run(spec, respond) {
  const calls = []
  const events = []
  const rows = []
  await workflow(spec, {
    signal: new AbortController().signal,
    call(args) {
      calls.push(args)
      return respond(args)
    },
    emit(event) {
      events.push(event)
      rows[event.index] = event
    },
  })
  return { events, rows, calls, states: rows.map((r) => r.status) }
}

test('the chosen lead delegates by id to all participants in parallel, then a separate reviewer checks the reports', async () => {
  let active = 0
  let peak = 0
  const { calls, rows, events } = await run(parallel(2, 1, 0), async ({ index }) => {
    if (index === 0) return '```json\n' + plan + '\n```'
    if (index === 3) return '核对后的海报'
    peak = Math.max(++active, peak)
    await setImmediate()
    active--
    return index === 1 ? '春天来了！' : '明绿配鹅黄'
  })
  assert.equal(peak, 2)
  assert.deepEqual(
    calls.map((c) => c.stepIndex),
    [1, 0, 1, 0],
  )
  assert.deepEqual(
    events.map((e) => [e.index, e.status]),
    [
      [0, 'running'],
      [0, 'done'],
      [1, 'running'],
      [2, 'running'],
      [1, 'done'],
      [2, 'done'],
      [3, 'running'],
      [3, 'done'],
    ],
  )
  for (const call of calls) {
    assert.ok(call.prompt.includes(prompt))
    assert.doesNotMatch(call.prompt, /private_/)
    assert.equal(call.tokenLimit, undefined)
  }
  assert.equal(rows[0].output, '1. 撰写标语\n2. 设计配色')
  assert.equal(rows[0].note, undefined)
  assert.match(calls[1].prompt, /撰写标语/)
  assert.doesNotMatch(calls[1].prompt, /设计配色/)
  assert.match(calls[2].prompt, /设计配色/)
  assert.doesNotMatch(calls[2].prompt, /撰写标语/)
  for (const e of events.filter((e) => e.index === 1 || e.index === 2))
    assert.equal(e.assignment, e.index === 1 ? '撰写标语' : '设计配色')
  for (const item of ['撰写标语', '设计配色', '春天来了！', '明绿配鹅黄'])
    assert.ok(calls[3].prompt.includes(item))
  assert.deepEqual(rows[3], { index: 3, status: 'done', output: '核对后的海报', final: true })
})

test('malformed plans are clearly replaced locally and never choose extra recipients', async () => {
  const item = { id: 1, task: 'invalid_assignment' }
  for (const invalid of [
    'invalid_assignment',
    [item],
    [item, item],
    [item, { ...item, id: 3 }],
    [item, { id: 2, task: 'x'.repeat(1001) }],
    [item, null],
  ]) {
    const { calls, rows } = await run(parallel(), ({ index }) =>
      index ? 'ok' : JSON.stringify({ tasks: invalid, reviewer: 27 }),
    )
    assert.deepEqual(
      calls.map((c) => c.stepIndex),
      [0, 0, 1, 0],
    )
    assert.match(rows[0].note, /默认分工/)
    assert.doesNotMatch(JSON.stringify({ calls, rows }), /invalid_assignment/)
    assert.notEqual(rows[1].assignment, rows[2].assignment)
  }
})

test('a partial review identifies missing reports and never passes provider errors on as evidence', async () => {
  const { calls, states, rows } = await run(parallel(), ({ index }) => {
    if (index === 1) throw Error('private_error')
    return [plan, '', '报告二', '部分核验结果'][index]
  })
  assert.deepEqual(states, ['done', 'error', 'done', 'done'])
  assert.equal(rows[1].error, 'private_error')
  assert.equal(rows[1].assignment, '撰写标语')
  assert.doesNotMatch(calls[3].prompt, /private_error/)
  assert.match(calls[3].prompt, /报告二/)
  assert.match(rows[3].note, /缺少第 1/)
  assert.equal(rows[3].final, true)
})

test('a missing plan or all missing reports stop dependent calls; a failed review has no final answer', async () => {
  for (const [replies, expected] of [
    [[null], ['skipped', 'skipped', 'skipped', 'skipped']],
    [[''], ['error', 'skipped', 'skipped', 'skipped']],
    [
      [plan, null, ''],
      ['done', 'skipped', 'error', 'skipped'],
    ],
    [
      [plan, 'a', 'b', { text: 'short', limited: true }],
      ['done', 'done', 'done', 'error'],
    ],
  ]) {
    const { calls, rows, states } = await run(parallel(), ({ index }) => replies[index])
    assert.deepEqual(states, expected)
    assert.equal(calls.length, replies.length)
    assert.ok(!rows.some((r) => r.final))
  }
})

test('a completed response, even near the budget, does not spend another call', async () => {
  for (const text of [
    '全文',
    transfer + '\n以上是示例',
    '内联 ' + transfer,
    '<concentus-handoff>{}</concentus-handoff>',
    '\n' + transfer.slice(0, -1),
  ]) {
    const { calls, rows, states } = await run(relay(3), () => ({
      text,
      outputTokens: 999,
      limitApplied: true,
      limited: false,
    }))
    assert.equal(calls.length, 1)
    assert.deepEqual(states, ['done', 'skipped', 'skipped'])
    assert.equal(rows[0].final, true)
    assert.equal(rows[0].output, text)
    assert.equal(rows[0].outputTokens, 999)
    assert.equal(rows[0].limitApplied, true)
  }
  const echo = await run({ ...relay(), prompt: '原样输出下面的示例\n' + transfer }, () => transfer)
  assert.equal(echo.calls.length, 1)
  assert.equal(echo.rows[0].output, transfer)
})

test('checkpoints, a provider cutoff and an empty context-limit response all preserve accumulated work', async () => {
  const replies = [
    { text: '春日市集\r\n' + transfer + '\n', limitApplied: false },
    { text: '地点在南', limited: true, outputTokens: 1000, limitApplied: true },
    { text: '', limited: true, outputTokens: 0 },
    '湖公园。',
  ]
  const { calls, rows, states } = await run(relay(5), ({ index }) => replies[index])
  assert.deepEqual(states, ['done', 'done', 'done', 'done', 'skipped'])
  assert.deepEqual(
    calls.map((c) => c.stepIndex),
    [0, 1, 2, 3],
  )
  for (const call of calls) {
    assert.equal(call.tokenLimit, 1000)
    assert.ok(call.prompt.includes(prompt))
    assert.match(call.prompt, /850 Token/)
    assert.doesNotMatch(call.prompt, /private_/)
    if (call.index) {
      assert.match(call.prompt, /春日市集/)
      assert.match(call.prompt, /补充地点/)
    }
    if (call.index >= 2) assert.match(call.prompt, /地点在南/)
  }
  assert.equal(rows[0].limitApplied, false)
  assert.equal(rows[0].output, '春日市集')
  assert.match(rows[0].note, /已写主标题/)
  assert.match(rows[0].note, /补充地点/)
  assert.equal(rows[2].outputTokens, 0)
  for (const r of rows.slice(0, 3)) assert.equal(r.continued, true)
  assert.equal(rows[3].output, '春日市集\n\n地点在南湖公园。')
  assert.equal(rows[3].final, true)
})

test('exhausted relays expose the unfinished draft without stray handoff data or a false success', async () => {
  const { rows, states } = await run(relay(), ({ index }) =>
    index ? { text: '末段\n<concentus-handoff>{"progress":', limited: true } : '开头\n' + transfer,
  )
  assert.deepEqual(states, ['done', 'error'])
  assert.equal(rows[1].output, '开头\n\n末段')
  assert.match(rows[1].error, /尚未完成/)
  assert.ok(!rows.some((r) => r.final))
  const interrupted = await run(relay(), ({ index }) =>
    index ? '续文' : { text: '正文\n<concentus-han', limited: true },
  )
  assert.equal(interrupted.rows[1].output, '正文续文')
})

test('a refusal, billing error, empty result or explicit skip never triggers a token handoff', async () => {
  for (const reply of [null, undefined, '', { text: '', limited: false }, Error('额度不足')]) {
    const { calls, states } = await run(relay(), () => {
      if (reply instanceof Error) throw reply
      return reply
    })
    assert.equal(calls.length, 1)
    assert.deepEqual(states, [reply === null ? 'skipped' : 'error', 'skipped'])
  }
})

test('long text is bounded in onward calls but retained in local results', async () => {
  const long = '首段' + 'a'.repeat(70_000) + '尾段'
  for (const spec of [parallel(6), relay()]) {
    const { calls, rows } = await run(spec, ({ index }) => {
      if (spec.team) return index === 0 ? 'fallback' : index === 7 ? 'review' : long
      return index ? 'end' : { text: long, limited: true }
    })
    const last = calls.at(-1).prompt
    assert.ok(last.length < 70_000)
    assert.match(last, /首段.*中间内容已省略.*尾段/)
    assert.equal(rows[spec.team ? 1 : 0].output, long)
    assert.match(rows[spec.team ? 7 : 0].note, /节选/)
    if (!spec.team) assert.equal(rows[1].output, long + 'end')
  }
})

test('cancelling a running request discards even a valid late result and stops downstream work', async () => {
  for (const spec of [parallel(), relay()]) {
    const controller = new AbortController()
    const events = []
    const calls = []
    await assert.rejects(
      workflow(spec, {
        signal: controller.signal,
        emit: (event) => events.push(event),
        call({ index }) {
          calls.push(index)
          controller.abort()
          return spec.team ? plan : '开头\n' + transfer
        },
      }),
      { name: 'AbortError' },
    )
    assert.deepEqual(calls, [0])
    assert.deepEqual(events, [{ index: 0, status: 'running' }])
  }
})

test('invalid routes and limits are rejected before any model is called', async () => {
  for (const spec of [
    parallel(2, -1, 1),
    parallel(2, 0, 2),
    parallel(2, '1', 0),
    relay(1),
    ...[0, 255, 32769, 300.5, '1000'].map((tokenLimit) => ({ ...relay(), tokenLimit })),
  ]) {
    await assert.rejects(run(spec, () => 'ok'))
  }
})

test('the engine routes a manual lead and its assignment to the web only, then sends both reports for automatic review', async () => {
  const web = []
  const client = []
  const rows = []
  const spec = validate({
    ...parallel(2, 0, 1),
    steps: [{ provider: 'deepseekWeb' }, { provider: 'codex', model: 'selected' }],
  })
  await execute(spec, {
    signal: new AbortController().signal,
    emit(event) {
      rows[event.index] = event
    },
    manual(index, prompt) {
      web.push({ index, prompt })
      return index ? '手动回填的标语' : plan
    },
    invoke(args) {
      client.push(args)
      return client.length === 1 ? '自动生成的配色' : '最终海报'
    },
  })
  assert.deepEqual(
    web.map((w) => w.index),
    [0, 1],
  )
  assert.match(web[1].prompt, /撰写标语/)
  assert.deepEqual(
    client.map((c) => [c.provider, c.model]),
    [
      ['codex', 'selected'],
      ['codex', 'selected'],
    ],
  )
  assert.match(client[0].prompt, /设计配色/)
  assert.match(client[1].prompt, /手动回填的标语/)
  assert.match(client[1].prompt, /自动生成的配色/)
  assert.equal(rows[3].output, '最终海报')
  assert.equal(rows[3].final, true)
})

test('the engine forwards the hard limit; a timeout is not a token-limit handoff', async () => {
  const calls = []
  const rows = []
  const spec = validate({ ...relay(), steps: [{ provider: 'codex' }, { provider: 'agy' }] })
  await execute(spec, {
    signal: new AbortController().signal,
    timeoutMs: 15,
    emit(event) {
      rows[event.index] = event
    },
    async invoke(args) {
      calls.push(args)
      return setTimeout(1000, 'late', { signal: args.signal })
    },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tokenLimit, 1000)
  assert.match(rows[0].error, /超时/)
  assert.equal(rows[1].status, 'skipped')
})
