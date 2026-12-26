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
const discussion = (rounds = 2, n = 2) => ({
  ...parallel(n),
  team: { lead: 1, reviewer: 0, rounds },
})
const live = (rounds = 2, n = 2) => ({
  ...parallel(n),
  team: { lead: 1, reviewer: 0, rounds, live: true },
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

test('discussion rounds require explicit bounded consent and zero preserves the original workflow', async () => {
  const steps = [{ provider: 'agy' }, { provider: 'codex' }]
  for (const rounds of [null, -1, 1.5, 4, '2', true]) {
    const spec = { ...discussion(rounds), steps }
    assert.throws(() => validate(spec), /轮数/)
    let calls = 0
    await assert.rejects(
      run(spec, () => calls++),
      /轮数/,
    )
    assert.equal(calls, 0)
  }
  const original = { ...parallel(2, 1, 0), steps }
  const zero = { ...discussion(0), steps }
  assert.deepEqual(validate(zero), validate(original))
  const answer = ({ index }) => (index === 0 ? plan : 'ok')
  assert.deepEqual(await run(zero, answer), await run(original, answer))
  assert.equal(validate({ ...discussion(3), steps }).team.rounds, 3)
})

test('participants see the same complete prior rounds, then a designated reviewer sees all contributions', async () => {
  const answers = [
    plan,
    '用春风做标语',
    '采用嫩绿',
    '回应 #2，嫩绿需要深色衬底',
    '回应 #1，配合春风用飘带',
    '回应 #2，将飘带排成标语',
    '回应 #1，背景使用深蓝',
    '最终海报',
  ]
  const { calls, events, rows } = await run(discussion(), async ({ index }) => {
    if (index % 2) await setImmediate()
    return answers[index]
  })
  assert.deepEqual(
    calls.map((c) => c.stepIndex),
    [1, 0, 1, 0, 1, 0, 1, 0],
  )
  assert.deepEqual(
    events.filter((e) => e.status === 'done').map((e) => e.index),
    [0, 2, 1, 4, 3, 6, 5, 7],
  )
  assert.match(calls[0].prompt, /同一个问题/)
  assert.equal(rows[1].assignment, '撰写标语')
  assert.equal(rows[2].assignment, '设计配色')
  for (const call of calls) {
    assert.ok(call.prompt.includes(prompt))
    assert.doesNotMatch(call.prompt, /private_/)
    if (call.index === 0 || call.index === 7) continue
    assert.match(call.prompt, new RegExp('你是 #' + (call.stepIndex + 1)))
    const round = Math.floor((call.index - 1) / 2)
    for (let i = 1; i < 7; i++) assert.equal(call.prompt.includes(answers[i]), i <= 2 * round)
    if (round) {
      assert.match(call.prompt, /回应 #编号/)
      assert.equal(rows[call.index].assignment, undefined)
    }
  }
  for (const index of [3, 5]) {
    const context = (i) => calls[i].prompt.split('\n').at(-1)
    assert.equal(context(index), context(index + 1))
  }
  for (const answer of answers.slice(1, -1)) assert.ok(calls[7].prompt.includes(answer))
  assert.equal(rows[7].final, true)
  assert.equal(rows[7].output, '最终海报')
})

test('every speaker has a peer to answer, with return replies and no steering toward absent participants', async () => {
  const { calls } = await run(discussion(2, 4), ({ index }) => (index === 2 ? null : 'ok'))
  const responses = calls.filter((call) => call.replyTo)
  assert.deepEqual(
    responses.map((c) => [c.stepIndex + 1, c.replyTo]),
    [
      [1, 3],
      [3, 4],
      [4, 1],
      [1, 4],
      [3, 1],
      [4, 3],
    ],
  )
  for (const call of responses) assert.ok(call.prompt.includes('优先回应 #' + call.replyTo))
  assert.match(calls.at(-1).prompt, /严格遵守指定格式/)
})

test('an absent speaker stays absent, remaining speakers can respond, and a lone participant never debates itself', async () => {
  const { calls, rows } = await run(discussion(3, 3), ({ index }) => {
    if (!index) return 'fallback'
    if (index === 2) return null
    if (index === 9) throw Error('private_error')
    return '发言' + index
  })
  assert.deepEqual(
    calls.map((c) => c.index),
    [0, 1, 2, 3, 4, 6, 7, 9, 13],
  )
  assert.equal(rows[9].status, 'error')
  for (const i of [2, 5, 8, 10, 11, 12]) assert.equal(rows[i].status, 'skipped')
  assert.equal(rows[13].final, true)
  assert.match(rows[0].note, /默认讨论方向/)
  assert.match(rows[0].output, /替代方案/)
  assert.match(rows[13].note, /提前结束/)
  assert.match(calls.at(-1).prompt, /发言7/)
  assert.doesNotMatch(calls.at(-1).prompt, /private_/)
  const lone = await run(
    discussion(),
    ({ index }) => [plan, '有效提案', null][index] ?? (index === 7 ? '回顾' : null),
  )
  assert.deepEqual(
    lone.calls.map((c) => c.index),
    [0, 1, 2, 7],
  )
  assert.equal(lone.rows[7].final, true)
  for (const first of [plan, null]) {
    const failed = await run(discussion(), ({ index }) => (index ? null : first))
    assert.equal(failed.calls.length, first ? 3 : 1)
    assert.deepEqual(failed.states.slice(3), Array(5).fill('skipped'))
  }
})

test('every round shares one bounded transcript budget and local results keep the full text', async () => {
  const long = '起点' + '甲'.repeat(70_000) + '终点'
  const { calls, rows } = await run(discussion(3, 6), ({ index }) =>
    index === 0 ? 'fallback' : index === 25 ? '最终' : long,
  )
  assert.equal(calls.length, 26)
  for (const call of calls.slice(7)) {
    assert.ok(call.prompt.length < 70_000)
    assert.match(call.prompt, /起点.*中间内容已省略.*终点/)
  }
  assert.equal(calls.at(-1).prompt.match(/起点/g).length, 24)
  assert.equal(rows[24].output, long)
  assert.match(rows[25].note, /节选/)
})

test('cancelling mid-discussion discards late replies and prevents additional rounds and review', async () => {
  const controller = new AbortController()
  const calls = []
  const events = []
  await assert.rejects(
    workflow(discussion(), {
      signal: controller.signal,
      emit(event) {
        events.push(event)
      },
      async call({ index }) {
        calls.push(index)
        if (index === 3) await setImmediate()
        if (index === 4) controller.abort()
        return index ? 'answer' : plan
      },
    }),
    { name: 'AbortError' },
  )
  await setImmediate()
  assert.deepEqual(calls, [0, 1, 2, 3, 4])
  assert.deepEqual(
    events.filter((e) => e.status === 'done').map((e) => e.index),
    [0, 1, 2],
  )
})

test('web and automated participants can answer one another, and rehearsal never dispatches either kind', async () => {
  const spec = validate({
    ...discussion(),
    steps: [{ provider: 'deepseekWeb' }, { provider: 'codex', model: 'selected' }],
  })
  const web = []
  const client = []
  const rows = []
  const handlers = {
    signal: new AbortController().signal,
    emit(event) {
      rows[event.index] = event
    },
    manual(index, prompt) {
      web.push({ index, prompt })
      return '手动发言' + index
    },
    invoke({ prompt }) {
      client.push(prompt)
      return client.length === 1 ? plan : '自动发言' + client.length
    },
  }
  await execute(spec, handlers)
  assert.deepEqual(
    web.map((w) => w.index),
    [1, 3, 5, 7],
  )
  assert.match(web[1].prompt, /自动发言2/)
  assert.match(client[3], /手动发言3/)
  assert.match(web[3].prompt, /自动发言4/)
  assert.equal(rows[7].output, '手动发言7')
  rows.length = 0
  await execute({ ...spec, demo: true }, handlers)
  assert.equal(client.length, 4)
  assert.equal(web.length, 4)
  assert.match(rows[3].output, /回应 #2/)
  assert.match(rows[6].output, /回应 #1/)
  assert.equal(rows[7].final, true)
  assert.match(rows[7].output, /离线演练/)
})

test('live peers continue while a third proposal is still streaming and never reply twice to stale text', async () => {
  const slow = Promise.withResolvers()
  const sent = []
  const pending = run(live(2, 3), ({ index, onDelta }) => {
    sent.push(index)
    if (!index) return 'fallback'
    if (index === 3) {
      onDelta('未完成的第三份')
      return slow.promise
    }
    return '完整发言' + index
  })
  await setImmediate()
  assert.deepEqual(sent, [0, 1, 2, 3, 4, 5, 7, 8])
  slow.resolve('完整发言3')
  const { calls, events, rows } = await pending
  assert.deepEqual(sent.slice(8), [6, 10])
  assert.equal(rows[9].status, 'skipped')
  assert.match(rows[9].note, /没有新的发言/)
  assert.equal(rows[10].final, true)
  assert.equal(calls.at(-1).stepIndex, 0)
  const completed = events.filter((event) => event.sequence)
  assert.deepEqual(
    completed.map((c) => c.index),
    [1, 2, 4, 5, 7, 8, 3, 6],
  )
  const lastSeen = [0, 0, 0]
  for (const call of calls) {
    assert.doesNotMatch(call.prompt, /未完成的第三份|private_/)
    if (call.index < 4) continue
    const { messages } = JSON.parse(call.prompt.split('\n').at(-1))
    assert.deepEqual(
      messages.map((m) => m.report),
      completed.slice(0, messages.length).map((c) => c.output),
    )
    if (!call.replyTo) {
      assert.equal(messages.length, 8)
      continue
    }
    assert.equal(call.replyTo, rows[call.index].replyTo)
    assert.notEqual(call.replyTo, call.stepIndex + 1)
    const target = messages.findLast((m) => m.id === call.replyTo)
    assert.ok(target.sequence > lastSeen[call.stepIndex])
    lastSeen[call.stepIndex] = messages.length
  }
})

test('live deltas are scoped to an active public reply and only the final text enters the conversation', async () => {
  const callbacks = []
  const { calls, events, rows } = await run(live(), ({ index, onDelta }) => {
    if (!index) return plan
    callbacks.push(onDelta)
    onDelta('片段 ')
    onDelta('')
    onDelta({ internal: 'private_content' })
    onDelta('二')
    return '正文' + index
  })
  const count = events.length
  for (const callback of callbacks) callback('迟到')
  assert.equal(events.length, count)
  assert.equal(calls[0].onDelta, undefined)
  assert.deepEqual(
    calls.filter((c) => c.replyTo).map((c) => c.replyTo),
    [2, 1, 2, 1],
  )
  assert.deepEqual(
    rows.slice(1, -1).map((r) => r.sequence),
    [1, 2, 3, 4, 5, 6],
  )
  assert.doesNotMatch(JSON.stringify(calls), /片段|private_/)
  assert.doesNotMatch(JSON.stringify(events), /private_content/)
  for (const row of rows.slice(1)) {
    const updates = events.filter((e) => e.index === row.index && e.delta !== undefined)
    assert.deepEqual(
      updates.map((e) => e.delta),
      ['片段 ', '二'],
    )
    assert.ok(updates.every((e) => e.status === 'running' && e.replyTo === row.replyTo))
    assert.equal(row.output, '正文' + row.index)
    assert.equal(row.delta, undefined)
  }
  assert.equal(rows.at(-1).final, true)
  const legacy = await run(discussion(), ({ index }) => (index ? '文本' : plan))
  assert.ok(legacy.calls.every((c) => c.onDelta === undefined))
})

test('live failures close affected speakers and leave the reviewer only confirmed materials', async () => {
  const { calls, rows } = await run(live(2, 3), ({ index, onDelta }) => {
    if (!index) return 'fallback'
    if (index === 1) return null
    if (index === 5) {
      onDelta('未确认部分')
      throw Error('private_error')
    }
    return '发言' + index
  })
  assert.deepEqual(
    calls.map((c) => c.index),
    [0, 1, 2, 3, 5, 6, 10],
  )
  assert.equal(rows[5].status, 'error')
  for (const index of [1, 4, 7, 8, 9]) assert.equal(rows[index].status, 'skipped')
  const review = calls.at(-1).prompt
  assert.doesNotMatch(review, /private_error|未确认部分/)
  assert.match(review, /发言6/)
  assert.deepEqual(JSON.parse(review.split('\n').at(-1)).missing, [1])
  assert.deepEqual(JSON.parse(review.split('\n').at(-1)).interrupted, [2])
  assert.equal(rows[10].final, true)
  const absent = await run(live(), ({ index }) => (index ? null : plan))
  assert.equal(absent.calls.length, 3)
  assert.deepEqual(absent.states.slice(1), Array(7).fill('skipped'))
})

test('live discussion limits calls and excerpts while directing simultaneous responses fairly', async () => {
  const long = '开头' + 'a'.repeat(64_000) + '末段'
  const { calls, rows } = await run(live(3, 6), ({ index }) =>
    index === 0 ? 'fallback' : index === 25 ? '完成' : long,
  )
  assert.equal(calls.length, 26)
  assert.equal(new Set(calls.map((c) => c.index)).size, 26)
  assert.equal(rows[24].output, long)
  assert.match(rows[25].note, /节选/)
  for (let i = 7; i < 25; i += 6) {
    const peers = calls.slice(i, i + 6).map((c) => c.replyTo)
    assert.equal(new Set(peers).size, 6)
  }
  const { messages } = JSON.parse(calls[25].prompt.split('\n').at(-1))
  assert.equal(messages.length, 24)
  assert.ok(messages.every((m) => m.shortened && /开头.*中间内容已省略.*末段/s.test(m.report)))
  assert.ok(messages.reduce((n, m) => n + m.report.length, 0) <= 64_000)
  for (const team of [{ rounds: 0 }, { rounds: 4 }, { live: 1 }, { live: 'yes' }, { live: null }]) {
    const spec = live()
    Object.assign(spec.team, team)
    let calls = 0
    await assert.rejects(run(spec, () => ++calls))
    assert.equal(calls, 0)
  }
})

test(
  'cancelling a live discussion stops unresolved calls and ignores late stream data',
  { timeout: 1500 },
  async () => {
    const control = new AbortController()
    const hanging = Promise.withResolvers()
    const events = []
    const sent = []
    let late
    const task = workflow(live(), {
      signal: control.signal,
      emit: (event) => events.push(event),
      call({ index, onDelta }) {
        sent.push(index)
        if (!index) return plan
        if (index <= 2) return '提案' + index
        late = onDelta
        return hanging.promise
      },
    })
    await setImmediate()
    control.abort()
    await assert.rejects(task, { name: 'AbortError' })
    late('迟到')
    hanging.resolve('延迟返回')
    await setImmediate()
    assert.deepEqual(sent, [0, 1, 2, 3, 4])
    assert.doesNotMatch(JSON.stringify(events), /迟到|延迟返回/)
  },
)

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

test('a quoted or reproduced marker remains literal data even without a provider usage count', async () => {
  const template = '<concentus-handoff>{"progress":"completed work","next":"next action"}</concentus-handoff>'
  for (const [spec, text] of [
    [{ ...relay(), sharedMaterial: '[note.txt]\n' + transfer }, transfer],
    [{ ...relay(), steps: [{ ...steps[0], material: transfer }, steps[1]] }, transfer],
    [{ ...relay(), sharedMaterial: transfer }, transfer.replace(',"next"', ', "next"')],
    [{ ...relay(), language: 'en' }, template],
    [relay(), '<concentus-handoff>{"progress":"已完成的工作","next":"下一步待办"}</concentus-handoff>'],
    [relay(), '~~~text\n' + transfer],
    [relay(), '~~~~markdown\n~~~\n' + transfer],
    [relay(), '    ' + transfer],
    [relay(), transfer.replace('"next"', '"example":true,"next"')],
  ]) {
    const { calls, rows } = await run(spec, () => text)
    assert.equal(calls.length, 1, text)
    assert.equal(rows[0].output, text)
    assert.equal(rows[0].final, true)
  }
})

test('measured early markers do not spend a turn, while an actual cutoff still continues literal text', async () => {
  const early = await run(relay(), () => ({ text: transfer, outputTokens: 12, limited: false }))
  assert.equal(early.calls.length, 1)
  assert.equal(early.rows[0].output, transfer)
  const late = await run(relay(), ({ index }) =>
    index ? 'end' : { text: 'start\n' + transfer, outputTokens: 850, limited: false },
  )
  assert.equal(late.rows[1].output, 'start\n\nend')
  const cut = await run({ ...relay(), sharedMaterial: transfer }, ({ index }) =>
    index ? 'end' : { text: transfer, limited: true },
  )
  assert.equal(cut.calls.length, 2)
  assert.equal(cut.rows[0].handover, undefined)
  assert.equal(cut.rows[1].output, transfer + 'end')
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
