import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { workflow } from '../shared/workflow.mjs'

const agree = '<concentus-agree/>'
const pass = '<concentus-pass/>'
function live(n = 2, rounds = 3, callBudget = n * (rounds + 1) + 2) {
  return {
    mode: 'parallel',
    prompt: '设计一张海报',
    steps: Array.from({ length: n }, (_, i) => ({ provider: 'codex', model: 'model-' + i })),
    team: { lead: 0, reviewer: n - 1, rounds, live: true, callBudget },
  }
}
const material = (args) => JSON.parse(args.prompt.split('\n').at(-1))

async function run(spec, reply, schedule) {
  const rows = []
  const calls = []
  const events = []
  const n = spec.steps.length
  const review = n * ((spec.team?.rounds || 0) + 1) + 1
  await workflow(spec, {
    signal: new AbortController().signal,
    schedule,
    emit(event) {
      rows[event.index] = event
      events.push(event)
    },
    call(args) {
      calls.push(args)
      if (args.index === 0) return 'fallback'
      if (args.index === review) return '最终交付'
      return reply(args)
    },
  })
  assert.equal(rows.length, review + 1)
  assert.ok(Array.from(rows).every((r) => r && ['done', 'error', 'skipped'].includes(r.status)))
  if (spec.team?.callBudget) {
    assert.ok(calls.length <= spec.team.callBudget)
    assert.equal(rows.filter((r) => r.attempted).length, calls.length)
    assert.match(
      rows.at(-1).note,
      new RegExp('已占用 ' + calls.length + ' / ' + spec.team.callBudget + ' 个讨论步骤'),
    )
  }
  return { calls, rows, events, review: material(calls.at(-1)) }
}

test('large teams receive a fallback assignment each, with all proposals and review reserved', async () => {
  for (const spec of [live(18, 3, 20), { ...live(18), team: { lead: 16, reviewer: 17 } }]) {
    const { calls, rows } = await run(spec, ({ index }) => '观点' + index)
    assert.equal(calls.length, 20)
    assert.deepEqual(
      calls.slice(1, -1).map((c) => c.stepIndex),
      Array.from({ length: 18 }, (_, i) => i),
    )
    assert.equal(calls.at(-1).stepIndex, 17)
    assert.equal(new Set(rows.slice(1, 19).map((r) => r.assignment)).size, 18)
    assert.doesNotMatch(JSON.stringify(calls), /undefined/)
    if (spec.team.live) assert.match(rows.at(-1).note, /达到调用预算/)
  }
})

test('invalid budgets cannot start a call', async () => {
  let paid = 0
  for (const budget of [null, 0, 9, 10.1, Infinity, Number.MAX_SAFE_INTEGER + 1, '10']) {
    await assert.rejects(
      workflow(live(8, 2, budget), {
        signal: new AbortController().signal,
        call() {
          paid++
        },
        emit() {},
      }),
      /预算/,
    )
  }
  assert.equal(paid, 0)
})

test('long complete assignments go to their intended participants; shared context stays bounded', async () => {
  const n = 30
  const tasks = Array.from({ length: n }, (_, i) => ({ id: i + 1, task: '题目' + i + '文'.repeat(990) }))
  const calls = []
  const rows = []
  await workflow(live(n, 2, n + 2), {
    signal: new AbortController().signal,
    emit(item) {
      rows[item.index] = item
    },
    call(args) {
      calls.push(args)
      return args.index === 0 ? JSON.stringify({ tasks }) : '提案' + args.index + '甲'.repeat(5000)
    },
  })
  assert.equal(rows[0].note, undefined)
  assert.equal(rows[n].assignment, tasks[n - 1].task)
  assert.ok(calls[n].prompt.includes(tasks[n - 1].task))
  assert.ok(calls.at(-1).prompt.length < 70_000)
  assert.match(rows.at(-1).note, /分工仅共享节选/)
})

test('explicit, unanimous votes on one revision stop the conversation; split control lines stay private', async () => {
  const { calls, rows, events, review } = await run(live(10), ({ index, onDelta }) => {
    if (index <= 10) {
      onDelta('提案')
      return '提案' + index
    }
    onDelta(' \n<con')
    onDelta('centus-agree/>')
    return agree
  })
  assert.equal(calls.length, 22)
  assert.equal(review.unanimous, true)
  assert.match(rows.at(-1).note, /全体已达成共识/)
  assert.equal(review.messages.length, 10)
  assert.doesNotMatch(JSON.stringify(events), /<con|centus-agree/)
  assert.equal(events.filter((e) => e.delta === '提案').length, 10)
  assert.ok(rows.slice(11, 21).every((r) => r.attempted && r.status === 'skipped'))
  assert.ok(rows.slice(21, -1).every((r) => !r.attempted && r.status === 'skipped'))
})

test('preserve the final chance to vote until even slow proposals arrive', async () => {
  const late = Promise.withResolvers()
  const started = []
  const pending = run(live(3, 1, 10), ({ index }) => {
    started.push(index)
    if (index === 3) return late.promise
    return index <= 3 ? '观点' + index : agree
  })
  await setImmediate()
  assert.deepEqual(started, [1, 2, 3])
  late.resolve('观点3')
  const { review } = await pending
  assert.equal(review.unanimous, true)
})

test('replies can still start early; approval cannot be borrowed from an incomplete snapshot', async () => {
  const late = Promise.withResolvers()
  const started = []
  const pending = run(live(3, 3, 8), ({ index }) => {
    started.push(index)
    if (index === 3) return late.promise
    return index <= 3 ? '观点' + index : agree
  })
  await setImmediate()
  assert.deepEqual(started, [1, 2, 3, 4, 5])
  late.resolve('观点3')
  const { review, calls } = await pending
  assert.equal(review.unanimous, false)
  assert.equal(calls.length, 8)
})

test('an objection voids stale votes; silence, repeated text or a failed call cannot create consensus', async () => {
  for (const last of [pass, '回应 #1，标题放大。', '同意', agree + ' 同意', null, Error('private error')]) {
    const { review, calls } = await run(live(), ({ index }) => {
      if (index <= 2) return ['', '标题放大', '左侧留白'][index]
      if (index === 3) return agree
      if (index === 4) return '还需写明地址'
      if (last instanceof Error) throw last
      return last
    })
    assert.equal(review.unanimous, false)
    assert.deepEqual(
      review.messages.map((m) => m.report),
      ['标题放大', '左侧留白', '还需写明地址'],
    )
    assert.equal(calls.length, 7)
    assert.doesNotMatch(JSON.stringify(review), /private error|<concentus-/)
  }
})

test('expired agreement is replaced only after a fresh vote; latest author gets one confirmation opportunity', async () => {
  const { review, calls } = await run(
    live(),
    ({ index }) => ['', '甲', '乙', agree, '新增依据', agree, agree][index],
  )
  assert.deepEqual(
    calls.map((c) => c.index),
    [0, 1, 2, 3, 4, 5, 6, 9],
  )
  assert.equal(calls[6].replyTo, undefined)
  assert.equal(review.unanimous, true)
  assert.equal(review.messages.length, 3)
  const negative = await run(live(), ({ index }) => ['', '甲', '乙', agree, pass][index])
  assert.equal(negative.calls.length, 6)
  assert.equal(negative.review.unanimous, false)
})

test('a cap counts failed and manual skipped requests once and always leaves one final verification', async () => {
  const { calls, review, rows } = await run(live(9, 3, 14), ({ index }) => {
    if (index === 2 || index === 10) return null
    if (index === 11) throw Error('failed')
    return '方案' + index
  })
  assert.equal(calls.length, 14)
  assert.equal(calls.at(-1).index, 37)
  assert.equal(rows.at(-1).final, true)
  assert.equal(review.unanimous, false)
  assert.deepEqual(review.missing, [2])
  assert.match(review.stop, /达到调用预算/)
})

test('queued requests see fresh publications at dispatch time and never overrun the requested budget', async () => {
  let tail = Promise.resolve()
  function schedule(_, run) {
    const result = tail.then(run)
    tail = result.catch(() => {})
    return result
  }
  const { calls, review } = await run(live(8, 2, 14), ({ index }) => '独立建议' + index, schedule)
  assert.equal(calls.length, 14)
  const replies = calls.filter((c) => c.replyTo)
  assert.equal(replies.length, 4)
  assert.deepEqual(
    replies.map((c) => material(c).messages.length),
    [8, 9, 10, 11],
  )
  assert.equal(review.messages.length, 12)
})

test('shortened assignments cannot be confirmed as a complete record', async () => {
  const spec = live(10, 1)
  const tasks = spec.steps.map((_, i) => ({ id: i + 1, task: '任务' + i + '文'.repeat(950) }))
  const events = []
  let review
  await workflow(spec, {
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    call(args) {
      if (!args.index) return JSON.stringify({ tasks })
      if (args.index === 21) {
        review = material(args)
        return '已检验'
      }
      return args.index <= 10 ? '完整提案' + args.index : agree
    },
  })
  assert.equal(review.unanimous, false)
  assert.match(events.at(-1).note, /分工仅共享节选/)
})

test('missing or shortened material prevents an unqualified consensus', async () => {
  for (const text of [null, '长'.repeat(80_000)]) {
    const { review } = await run(live(3), ({ index }) =>
      index === 1 ? text : index <= 3 ? '方案' + index : agree,
    )
    assert.equal(review.unanimous, false)
    if (text) assert.ok(review.messages[0].shortened)
    else assert.deepEqual(review.missing, [1])
  }
})

test('identical proposals are shown once, while every speaker can confirm exactly once', async () => {
  const votes = []
  const { review, calls } = await run(live(9), async ({ index, stepIndex }) => {
    if (index <= 9) {
      if (index === 9) await setImmediate()
      return '先写标题'
    }
    votes.push(stepIndex)
    return agree
  })
  assert.equal(review.messages.length, 1)
  assert.equal(review.unanimous, true)
  assert.equal(calls.length, 20)
  assert.equal(new Set(votes).size, 9)
})

test('literal code, quoted text and mathematical symbols are not interchangeable proposals', async () => {
  for (const [first, second] of [
    ['if valid:\n    save()\nnotify()', 'if valid:\n    save()\n    notify()'],
    ['return "a  b"', 'return "a b"'],
    ['x²', 'x2'],
    ['n!', 'n'],
    ['  nested: true', 'nested: true'],
  ]) {
    const { review } = await run(live(), ({ index }) => (index === 1 ? first : index === 2 ? second : pass))
    assert.deepEqual(
      review.messages.map((m) => m.report),
      [first, second],
    )
    assert.equal(review.unanimous, false)
  }
})

test('a control mixed with public content is stripped rather than counted as agreement', async () => {
  const { review, events } = await run(live(2, 1), ({ index, onDelta }) => {
    if (index <= 2) return '提案' + index
    if (index === 3) return agree
    onDelta('还有异议。<conc')
    onDelta('entus-agree/>')
    return '还有异议。' + agree
  })
  assert.equal(review.unanimous, false)
  assert.equal(review.messages.at(-1).report, '还有异议。')
  assert.doesNotMatch(JSON.stringify({ events, review }), /<con|entus-agree/)
})
