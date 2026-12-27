import assert from 'node:assert/strict'
import test from 'node:test'
import { execute, validate } from '../server/engine.mjs'
import { runMixed } from '../shared/web-tasks.mjs'
import { manualReply } from '../shared/live-policy.mjs'

const spec = (mode, ...providers) => ({
  mode,
  prompt: '研究问题',
  demo: false,
  steps: providers.map((provider) => ({ provider, model: '', instruction: '' })),
})
const done = (output) => ({ status: 'done', output })
const blocked = () => assert.fail('Unexpected dispatch')

test('manual discussion checks the submitted reply after trimming while retaining inner code indentation', () => {
  const run = {
    team: { live: true, rounds: 1, independent: true, callBudget: 6 },
    steps: [{}, {}],
    results: [done('agenda'), done('建议周五发布'), done('if ok:\n  run()')],
  }
  for (const raw of ['  建议周五发布', '建议周五发布\n', '\n建议周五发布。  ']) {
    assert.equal(manualReply(raw, run, 4).repeated, true)
    assert.equal(manualReply(raw, run, 2).repeated, false)
    assert.equal(manualReply(raw, run, 5).repeated, false)
  }
  assert.equal(manualReply(' if ok:\r\n  run()\n', run, 4).repeated, true)
  assert.equal(manualReply('if ok:\n    run()', run, 4).repeated, false)
  assert.equal(manualReply('  新发言  ', run, 4).text, '新发言')
})

function start(task, stream = blocked, handoff = blocked, supportsDiscussions) {
  const controller = new AbortController()
  const results = []
  const update = (index, result) => {
    results[index] = result
  }
  const pending = runMixed(task, controller.signal, update, stream, handoff, supportsDiscussions)
  return { controller, pending, results }
}

test('ordinary tasks keep the existing stream contract, including ordinary demos', async () => {
  for (const demo of [false, true]) {
    const task = { ...spec('relay', 'codex', 'gemini'), demo }
    let request
    const { pending, results } = start(task, async (body, signal, update) => {
      request = body
      update(1, done('text'))
    })
    await pending
    assert.equal(request, task)
    assert.deepEqual(results[1], done('text'))
  }
})

test('live mode on an older server marks only dispatched speakers active and keeps replies in sequence', async () => {
  const task = {
    ...spec('parallel', 'codex', 'gemini'),
    team: { lead: 0, reviewer: 1, rounds: 1, live: true },
  }
  const events = []
  const calls = []
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const runner = runMixed(
    task,
    new AbortController().signal,
    (index, event) => events.push({ index, ...event }),
    async ({ prompt }, _signal, update) => {
      const n = calls.push(prompt)
      if (n === 2) {
        started.resolve()
        await resume.promise
      }
      update(0, done(n === 1 ? '{"tasks":[{"id":1,"task":"甲"},{"id":2,"task":"乙"}]}' : '发言' + n))
    },
    blocked,
    false,
  )
  await started.promise
  assert.deepEqual(
    events.filter((e) => e.status === 'running').map((e) => e.index),
    [0, 1],
  )
  resume.resolve()
  await runner
  assert.equal(calls.length, 6)
  assert.deepEqual(
    events.filter((e) => e.sequence).map((e) => e.sequence),
    [1, 2, 3, 4],
  )
  assert.deepEqual(
    events.filter((e) => e.sequence && e.replyTo).map((e) => e.replyTo),
    [2, 1],
  )
  assert.match(calls.at(-1), /发言5/)
  assert.equal(events.at(-1).final, true)
})

test('legacy discussion serializes automatic calls and forwards peer replies to web and review steps', async () => {
  const task = {
    ...spec('parallel', 'codex', 'doubaoWeb', 'gemini'),
    team: { lead: 2, reviewer: 0, rounds: 2 },
  }
  const plan = JSON.stringify({ tasks: task.steps.map((_, i) => ({ id: i + 1, task: '角度' + i })) })
  const automatic = []
  const manual = []
  let active = 0
  let peak = 0
  const { pending, results } = start(
    task,
    async (request, signal, update) => {
      const i = automatic.push(request)
      peak = Math.max(peak, ++active)
      update(0, { status: 'running' })
      await new Promise((resolve) => setImmediate(resolve))
      update(0, done(i === 1 ? plan : '自动发言' + i))
      active--
    },
    async (index, prompt) => {
      manual.push({ index, prompt })
      return '网页发言' + index
    },
    false,
  )
  await pending
  assert.equal(peak, 1)
  assert.deepEqual(
    automatic.map((r) => r.steps[0].provider),
    ['gemini', 'codex', 'gemini', 'codex', 'gemini', 'codex', 'gemini', 'codex'],
  )
  for (const request of automatic) {
    assert.equal(request.mode, 'single')
    assert.equal(request.demo, false)
    assert.equal(request.handoff, true)
    assert.equal(request.steps.length, 1)
    assert.equal(request.team, undefined)
    assert.match(request.prompt, /研究问题/)
  }
  assert.deepEqual(
    manual.map((r) => r.index),
    [2, 5, 8],
  )
  assert.match(manual[1].prompt, /自动发言2/)
  assert.match(manual[2].prompt, /自动发言5/)
  assert.match(automatic[3].prompt, /网页发言2/)
  assert.match(automatic[5].prompt, /网页发言5/)
  for (const row of results.slice(1, 10)) assert.ok(automatic[7].prompt.includes(row.output))
  assert.equal(results[8].output, '网页发言8')
  assert.equal(results[10].output, '自动发言8')
  assert.equal(results[10].final, true)
})

test('older servers accept budgeted large live groups via single requests with a reserved review', async () => {
  const task = {
    ...spec('parallel', ...Array(9).fill('codex')),
    team: { lead: 7, reviewer: 8, rounds: 3, live: true, callBudget: 13 },
  }
  const calls = []
  const { pending, results } = start(
    task,
    async (body, _, update) => {
      assert.equal(body.steps.length, 1)
      calls.push(body)
      const n = calls.length
      update(0, done(n === 1 ? 'fallback' : n === 13 ? '检验完毕' : '方向 ' + n + ' 的建议'))
    },
    blocked,
    false,
  )
  await pending
  assert.equal(calls.length, 13)
  assert.equal(results.at(-1).output, '检验完毕')
  assert.equal(results.at(-1).final, true)
  assert.equal(results.filter(Boolean).length, 38)
})

test('large independent comparisons work on legacy services without resubmitting a failed call', async () => {
  const calls = []
  const task = spec('parallel', ...Array(8).fill('codex'), 'moonshotWeb')
  const { pending, results } = start(
    task,
    async (body, _, update) => {
      assert.equal(body.steps.length, 1)
      if (calls.push(body) === 4) throw Error('network error')
      update(0, done('答复'))
    },
    async () => '网页',
    false,
  )
  await pending
  assert.equal(calls.length, 8)
  assert.equal(results[3].status, 'error')
  assert.equal(results.at(-1).output, '网页')
})

test('aborting a legacy discussion prevents queued participants, replies and review from being billed', async () => {
  const task = { ...spec('parallel', 'codex', 'gemini'), team: { lead: 0, reviewer: 1, rounds: 1 } }
  const calls = []
  const stream = async (request, signal, update) => {
    calls.push(request.steps[0].provider)
    if (calls.length === 1) return update(0, done('{"tasks":[{"id":1,"task":"甲"},{"id":2,"task":"乙"}]}'))
    await Promise.resolve()
    controller.abort()
    update(0, done('迟到的发言'))
  }
  const { pending, controller, results } = start(task, stream, blocked, false)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(calls, ['codex', 'codex'])
  assert.equal(
    results.some((r) => r.output === '迟到的发言'),
    false,
  )
})

test('a failed native discussion stream is never retried through the legacy adapter', async () => {
  const task = { ...spec('parallel', 'codex', 'gemini'), team: { lead: 0, reviewer: 1, rounds: 1 } }
  const requests = []
  const { pending } = start(
    task,
    async (request) => {
      requests.push(request)
      throw Error('connection lost')
    },
    blocked,
    true,
  )
  await assert.rejects(pending, /connection lost/)
  assert.deepEqual(requests, [task])
})

test('web demos use offline server rehearsal, never dispatch a provider or wait for handoff', async () => {
  const task = { ...spec('parallel', 'doubaoWeb', 'codex'), demo: true }
  task.steps[0].model = 'private-web-model'
  let body
  let count = 0
  const { pending, results } = start(task, async (request, signal, update) => {
    body = request
    await execute(validate(request), {
      signal,
      invoke() {
        count++
      },
      emit: ({ index, ...event }) => update(index, event),
    })
  })
  await pending
  assert.equal(body.demo, true)
  assert.equal(body.steps[0].provider, 'codex')
  assert.doesNotMatch(JSON.stringify(body), /doubaoWeb|private-web-model/)
  assert.equal(task.steps[0].provider, 'doubaoWeb')
  assert.equal(count, 0)
  assert.equal(results.length, 2)
  for (const row of results) assert.match(row.output, /离线演练/)
})

test('single and all-web tasks wait locally and allow individual skips', async () => {
  const calls = []
  const accept = async (index, prompt) => {
    calls.push([index, prompt])
    return index ? null : '第一份答案'
  }
  for (const task of [spec('single', 'moonshotWeb'), spec('parallel', 'deepseekWeb', 'doubaoWeb')]) {
    const { pending, results } = start(task, blocked, accept)
    await pending
    assert.deepEqual(results[0], done('第一份答案'))
    if (task.mode === 'parallel') assert.deepEqual(results[1], { status: 'skipped' })
  }
  assert.deepEqual(calls, [
    [0, '研究问题'],
    [0, '研究问题'],
    [1, '研究问题'],
  ])
})

test('Wonder Full waits for a manual reply and never falls back to the Meta API', async () => {
  const { pending, results } = start(spec('single', 'museManual'), blocked, async (index, prompt) => {
    assert.equal(index, 0)
    assert.equal(prompt, '研究问题')
    return 'Wonder Full 回答'
  })
  await pending
  assert.deepEqual(results, [done('Wonder Full 回答')])
})

test('a resumed or live mixed relay never treats the manual recipient’s quoted file as a dispatch', async () => {
  const marker = '<concentus-handoff>{"progress":"text","next":"other"}</concentus-handoff>'
  for (const resumed of [true, false]) {
    const input = {
      ...spec('relay', 'codex', 'moonshotWeb', resumed ? 'deepseekWeb' : 'gemini'),
      tokenLimit: 512,
      ...(resumed && { resume: [{ text: 'draft' }] }),
    }
    input.steps[1].material = marker
    let sent = 0,
      pasted = 0
    const { pending, results } = start(
      input,
      async (request, signal, update, manual) => {
        await execute(validate(request), {
          signal,
          manual,
          executionDetails: true,
          checkMaterials() {},
          emit({ index, ...row }) {
            update(index, row)
          },
          async invoke({ prompt }) {
            sent++
            assert.ok(!prompt.includes(marker))
            return { text: 'draft', limited: true }
          },
        })
      },
      async (index, prompt) => {
        pasted++
        assert.equal(index, 1)
        assert.ok(prompt.includes(marker))
        return marker
      },
    )
    await pending
    assert.equal(sent, resumed ? 0 : 1)
    assert.equal(pasted, 1)
    assert.equal(results[1].output, 'draft' + marker)
    assert.equal(results[1].final, true)
    assert.equal(results[2].status, 'skipped')
  }
})

test('the Muse Code turn of a relay waits for confirmation before passing on its answer', async () => {
  const task = spec('relay', 'codex', 'museManual', 'gemini')
  const requests = []
  const handoff = Promise.withResolvers()
  const reply = Promise.withResolvers()
  const { pending, results } = start(
    task,
    async (request, signal, update) => {
      requests.push(request)
      update(0, done(requests.length === 1 ? '初稿内容' : '终稿内容'))
    },
    (index, prompt) => {
      handoff.resolve({ index, prompt })
      return reply.promise
    },
  )
  const { index, prompt } = await handoff.promise
  assert.equal(index, 1)
  assert.match(prompt, /初稿内容/)
  assert.equal(requests.length, 1)
  reply.resolve('用户核对的回复')
  await pending
  assert.deepEqual(
    requests.map((r) => r.steps[0].provider),
    ['codex', 'gemini'],
  )
  assert.match(requests[1].prompt, /用户核对的回复/)
  assert.doesNotMatch(requests[1].prompt, /初稿内容/)
  assert.deepEqual(results, [done('初稿内容'), done('用户核对的回复'), done('终稿内容')])
})

test('parallel sends one compact automatic group, remaps events and waits for each web step independently', async () => {
  const task = spec('parallel', 'deepseekWeb', 'codex', 'doubaoWeb', 'gemini')
  task.steps[0].instruction = 'private-web'
  task.steps[1].instruction = 'unused-role'
  const calls = []
  const replies = []
  const { pending, results } = start(
    task,
    async (request, signal, update) => {
      calls.push(request)
      update(1, done('second'))
      update(0, { status: 'running' })
      update(0, done('first'))
    },
    (index) =>
      new Promise((resolve) => {
        replies[index] = resolve
      }),
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], spec('parallel', 'codex', 'gemini'))
  assert.deepEqual(results[3], done('second'))
  replies[2]('web-only')
  replies[0](null)
  await pending
  assert.deepEqual(results, [{ status: 'skipped' }, done('first'), done('web-only'), done('second')])
})

test('parallel isolates transport failures and only uses single for one automatic participant', async () => {
  const task = spec('parallel', 'deepseekWeb', 'codex', 'moonshotWeb')
  let body
  const { pending, results } = start(
    task,
    async (request) => {
      body = request
      throw Error('服务连接已中断。')
    },
    async (index) => {
      if (index === 0) throw Error('网页处理失败。')
      return '已完成'
    },
  )
  await pending
  assert.deepEqual(body, spec('single', 'codex'))
  assert.deepEqual(
    results.map((r) => r.status),
    ['error', 'error', 'done'],
  )
  assert.equal(results[1].error, '服务连接已中断。')
})

test('a broken stream preserves finished siblings and cannot update a web slot', async () => {
  const task = spec('parallel', 'codex', 'moonshotWeb', 'gemini')
  const { pending, results } = start(
    task,
    async (_, signal, update) => {
      update(1, done('已完成'))
      update(2, done('越界'))
      throw Error('offline')
    },
    async () => null,
  )
  await pending
  assert.deepEqual(results, [{ status: 'error', error: 'offline' }, { status: 'skipped' }, done('已完成')])
})

test('relay forwards only the original task, current instruction and previous answer to the chosen provider', async () => {
  const task = spec('relay', 'codex', 'moonshotWeb', 'gemini', 'doubaoWeb')
  task.steps.forEach((s, i) => {
    s.instruction = 'role_' + i
  })
  const calls = []
  const { pending, results } = start(
    task,
    async (request, signal, update) => {
      calls.push(request)
      update(0, { status: 'running' })
      update(0, done('answer_' + (calls.length - 1)))
    },
    async (index, prompt) => {
      calls.push({ index, prompt })
      return 'answer_' + index
    },
  )
  await pending
  assert.equal(calls.length, 4)
  for (const [i, call] of calls.entries()) {
    assert.ok(call.prompt.includes('研究问题') && call.prompt.includes('第 ' + (i + 1) + ' 步，共 4 步'))
    if (i % 2) assert.equal(call.index, i)
    else {
      assert.equal(call.mode, 'single')
      assert.equal(call.handoff, true)
      assert.deepEqual(
        call.steps.map((s) => s.provider),
        [task.steps[i].provider],
      )
      assert.doesNotMatch(JSON.stringify(call), /moonshotWeb|doubaoWeb/)
    }
    for (let j = 0; j < calls.length; j++) {
      assert.equal(JSON.stringify(call).includes('role_' + j), j === i)
      assert.equal(JSON.stringify(call).includes('answer_' + j), j === i - 1)
    }
    assert.deepEqual(results[i], done('answer_' + i))
  }
})

test('skips and failures stop the relay, including streams that close without an answer', async () => {
  for (const skip of [true, false]) {
    const { pending, results } = start(
      spec('relay', 'deepseekWeb', 'codex', 'moonshotWeb'),
      blocked,
      async () => (skip ? null : ''),
    )
    await pending
    assert.deepEqual(
      results.map((r) => r.status),
      [skip ? 'skipped' : 'error', 'skipped', 'skipped'],
    )
  }
  for (const stream of [
    async () => {},
    async () => {
      throw Error('offline')
    },
    async (_, signal, update) => update(0, { status: 'error', error: 'failed' }),
  ]) {
    const { pending, results } = start(spec('relay', 'codex', 'doubaoWeb', 'gemini'), stream)
    await pending
    assert.deepEqual(
      results.map((r) => r.status),
      ['error', 'skipped', 'skipped'],
    )
  }
})

test('cancellation rejects, discards late answers and prevents relay advancement', async () => {
  const task = spec('relay', 'deepseekWeb', 'codex')
  const calls = []
  const { controller, pending, results } = start(
    task,
    async () => calls.push('automatic'),
    async () => 'late',
  )
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(calls, [])
  assert.deepEqual(results, [])
  await assert.rejects(runMixed(task, controller.signal, blocked, blocked, blocked), { name: 'AbortError' })
})
