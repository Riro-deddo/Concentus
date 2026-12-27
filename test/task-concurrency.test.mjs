import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import test from 'node:test'
import { createApp } from '../server/http.mjs'
import { createTaskPool, scheduleCall } from '../server/task-pool.mjs'
import { taskStreams } from '../server/task-streams.mjs'

const headroom = () => ({ cores: 4, freeBytes: 6 * 1024 ** 3 })
const ids = () => ({ taskRunId: randomUUID(), taskChannel: randomUUID() })
const task = (prompt, provider = 'codex') => ({ ...ids(), mode: 'single', prompt, steps: [{ provider }] })
const ticket = (job) => ({ channel: job.taskChannel })

async function local(t, extra = {}) {
  const calls = []
  const app = createApp(
    {
      discover: async () => [],
      invoke(step) {
        const reply = Promise.withResolvers()
        step.signal.addEventListener('abort', () => reply.reject(step.signal.reason), { once: true })
        calls.push({ step, reply: reply.resolve })
        return reply.promise
      },
      ...extra,
    },
    undefined,
    { resources: headroom },
  )
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  async function api(path, body, status = 200) {
    const res = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      signal: AbortSignal.timeout(5000),
      headers: { origin, 'X-Local-Client': '1', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const data = await res.text()
    assert.equal(res.status, status, path + ': ' + data.slice(0, 260))
    return JSON.parse(data)
  }
  const poll = async (job) => {
    const page = await api('task-events', ticket(job))
    if (!page.offer) return page
    const next = await api('task-events', { ...ticket(job), received: page.offer })
    return { ...next, lines: page.lines + next.lines }
  }
  const cancel = (job) => api('task-cancel', ticket(job))
  async function finish(job) {
    let output = ''
    for (let i = 0; i < 10; i++) {
      const batch = await poll(job)
      output += batch.lines
      if (batch.finished) {
        assert.match(output, /"finished":true/)
        return output
      }
    }
    assert.fail('task did not finish')
  }
  return { api, poll, cancel, calls, finish }
}

test('separate tasks overlap, with isolated output, stop and bounded queue receipts', async (t) => {
  const { api, poll, cancel, calls, finish } = await local(t)
  assert.equal((await api('clients')).taskConcurrency, true)
  await api('concurrency', { limit: 2 })
  const a = task('first prompt')
  const b = task('second prompt', 'agy')
  const c = task('third prompt')
  const d = task('fourth prompt')
  for (const job of [a, b, c, d]) {
    await api('run', job)
    const { scheduling } = await poll(job)
    assert.equal(scheduling.state, [a, b].includes(job) ? 'running' : 'queued')
    assert.equal(scheduling.position, job === c ? 1 : job === d ? 2 : 0)
  }
  assert.deepEqual(
    calls.map((c) => c.step.prompt),
    [a.prompt, b.prompt],
  )
  assert.deepEqual(await api('concurrency'), {
    limit: 2,
    capacity: 2,
    queued: 2,
    running: 2,
    waiting: 0,
    total: 4,
  })
  await api('disconnect', { provider: 'codex' }, 409)
  await api('run', { mode: 'single', prompt: 'old', steps: a.steps }, 409)
  await api('run', { ...a, taskChannel: randomUUID() }, 409)
  await api('task-events', { channel: a.taskRunId }, 409)
  await cancel(c)
  assert.equal((await poll(d)).scheduling.position, 1)
  await cancel(a)
  assert.equal(calls[0].step.signal.aborted, true)
  assert.equal(calls[1].step.signal.aborted, false)
  assert.equal((await poll(d)).scheduling.state, 'running')
  assert.deepEqual(
    calls.map((c) => c.step.prompt),
    [a.prompt, b.prompt, d.prompt],
  )
  calls[1].reply('result-b')
  calls[2].reply('result-d')
  const first = await finish(d)
  const second = await finish(b)
  assert.ok(first.includes('result-d') && !first.includes('result-b'))
  assert.ok(second.includes('result-b') && !second.includes('result-d'))
  assert.equal((await api('concurrency')).total, 0)
  await api('task-events', ticket(d), 409)
  // Browser-managed relays reuse a run ID, never the channel from a previous leg.
  const next = { ...d, taskChannel: randomUUID() }
  await api('run', next)
  await poll(next)
  await cancel(d)
  assert.equal(calls[3].step.signal.aborted, false)
  calls[3].reply('next leg')
  assert.match(await finish(next), /next leg/)
})

test('a manual relay yields its task slot, requeues only its next step, and isolates one-use replies', async (t) => {
  const { api, poll, cancel, calls, finish } = await local(t)
  await api('concurrency', { limit: 1 })
  async function relay(prompt) {
    const job = {
      ...task(prompt),
      mode: 'relay',
      tokenLimit: 512,
      steps: [{ provider: 'deepseekWeb' }, { provider: 'codex' }],
    }
    await api('workflow', job)
    const batch = await poll(job)
    assert.equal(batch.scheduling.state, 'waiting')
    const handoff = batch.lines
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((x) => x.ticket)
    assert.ok(handoff)
    return { job, ticket: handoff.ticket }
  }
  const a = await relay('Task A')
  const b = await relay('Task B')
  const other = task('independent work')
  await api('run', other)
  assert.equal((await poll(other)).scheduling.state, 'running')
  assert.equal((await api('concurrency')).waiting, 2)
  await cancel(b.job)
  await api('reply', { ticket: b.ticket, output: 'late answer' }, 409)
  await api('reply', {
    ticket: a.ticket,
    output: 'A-only\n<concentus-handoff>{"progress":"step one", "next":"continue"}</concentus-handoff>',
  })
  await api('reply', { ticket: a.ticket, output: 'duplicate' }, 409)
  assert.equal((await poll(a.job)).scheduling.state, 'queued')
  assert.equal(calls.length, 1)
  calls[0].reply('independent result')
  await finish(other)
  assert.equal((await poll(a.job)).scheduling.state, 'running')
  assert.equal(calls.length, 2)
  assert.doesNotMatch(calls[1].step.prompt, /independent result|late answer|duplicate/)
  calls[1].reply('A finished')
  assert.match(await finish(a.job), /A finished/)
})

test('concurrency tracks local resources and manual caps without aborting paid work', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'concentus-pool-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  let resources = headroom()
  const pool = createTaskPool({ dataDir, resources: () => resources })
  assert.equal(pool.snapshot().capacity, 4)
  for (const limit of [null, -1, 9, 1.1, '1', true]) assert.throws(() => pool.configure({ limit }))
  assert.equal(pool.configure({ limit: 6 }).capacity, 6)
  assert.equal(createTaskPool({ dataDir }).snapshot().limit, 6)
  resources = { cores: 4, freeBytes: 200 * 1024 * 1024 }
  assert.equal(pool.snapshot().capacity, 1)
  const signal = new AbortController().signal
  const jobs = [pool.open(signal), pool.open(signal), pool.open(signal)]
  const started = [],
    gates = jobs.map(() => Promise.withResolvers())
  const results = jobs.map((job, i) =>
    job.run(() =>
      scheduleCall(
        'codex',
        () => {
          started.push(i)
          return gates[i].promise
        },
        signal,
      ),
    ),
  )
  assert.deepEqual(started, [0])
  resources = headroom()
  pool.configure({ limit: 2 })
  assert.deepEqual(started, [0, 1])
  pool.configure({ limit: 1 })
  gates[1].resolve()
  await results[1]
  jobs[1].close()
  assert.deepEqual(started, [0, 1])
  gates[0].resolve()
  await results[0]
  jobs[0].close()
  assert.deepEqual(started, [0, 1, 2])
  gates[2].resolve()
  await results[2]
  jobs[2].close()
  assert.equal(pool.snapshot().total, 0)
})

test('saturated local weights yield to other providers and waiters run in order', async (t) => {
  const { api, poll, calls, finish } = await local(t)
  const first = task('one')
  const next = task('two')
  const last = task('three')
  const cloud = task('four')
  for (const job of [first, next, last]) job.steps = [{ provider: 'ollama', model: 'local' }]
  for (const job of [first, next, last, cloud]) {
    await api('run', job)
    await poll(job)
  }
  assert.deepEqual(
    calls.map((c) => c.step.prompt),
    ['one', 'four'],
  )
  calls[0].reply('one')
  await finish(first)
  await poll(next)
  assert.deepEqual(
    calls.map((c) => c.step.prompt),
    ['one', 'four', 'two'],
  )
  calls[2].reply('two')
  await finish(next)
  await poll(last)
  assert.deepEqual(
    calls.map((c) => c.step.prompt),
    ['one', 'four', 'two', 'three'],
  )
  calls[3].reply('three')
  calls[1].reply('four')
  await Promise.all([finish(cloud), finish(last)])
})

test('a queued call checks the confirmed route again, before any model use', async (t) => {
  let revision = 'old'
  const { api, poll, calls, finish } = await local(t, { privacyRevision: () => revision })
  await api('concurrency', { limit: 1 })
  const a = task('one')
  const b = { ...task('two'), routeStamp: (await api('clients')).routeStamp }
  await api('run', a)
  await poll(a)
  await api('run', b)
  assert.equal((await poll(b)).scheduling.state, 'queued')
  revision = 'new'
  calls[0].reply('done')
  await finish(a)
  const reply = await finish(b)
  assert.match(reply, /连接已变化/)
  assert.equal(calls.length, 1)
})

test('abandoned registration never spends a call, lost readers release only their own job', async () => {
  const pool = createTaskPool({ resources: headroom })
  const sessions = taskStreams(pool, { firstMs: 20, idleMs: 25 })
  const noReader = ids(),
    lost = ids()
  let starts = 0
  const stopped = Promise.withResolvers()
  const run = async ({ signal, emit }) => {
    starts++
    emit({ status: 'running' })
    await once(signal, 'abort')
    stopped.resolve()
  }
  sessions.open(noReader, run)
  sessions.open(lost, run)
  await sessions.read(lost.taskChannel)
  await pause(65)
  assert.equal(starts, 1)
  assert.equal(pool.snapshot().total, 0)
  assert.equal(sessions.busy(), false)
  await stopped.promise
})

test('a cancelled reader can never promote its queued call with an older in-flight poll', async (t) => {
  const { api, poll, calls, finish, cancel } = await local(t)
  const one = task('first'),
    two = task('stop while queued')
  await api('concurrency', { limit: 1 })
  await api('run', one)
  await poll(one)
  await api('run', two)
  assert.equal((await poll(two)).scheduling.state, 'queued')
  const old = api('task-events', ticket(two))
  calls[0].reply('first')
  const oldPage = await old
  assert.ok(oldPage.offer)
  assert.equal(calls.length, 1)
  const stale = await api('task-events', { ...ticket(two), received: oldPage.offer + 1 })
  assert.equal(stale.offer, oldPage.offer)
  assert.equal(calls.length, 1)
  await cancel(two)
  await finish(one)
  await api('task-events', { ...ticket(two), received: oldPage.offer }, 409)
  assert.equal(calls.length, 1)
  assert.equal((await api('concurrency')).total, 0)
})

test('an approved quote cannot drift or disappear in a queue, including tasks with only a token ceiling', async (t) => {
  let rate
  const { api, poll, calls, finish } = await local(t, { quote: () => rate })
  await api('concurrency', { limit: 1 })
  const blocker = task('blocker')
  await api('run', blocker)
  await poll(blocker)
  const quote = { model: 'example/text', context: 1024, inputPrice: 1, outputPrice: 2, outputLimit: 512 }
  const steps = [{ provider: 'openrouter', model: quote.model }]
  const noRate = { ...task('unpriced'), steps, limits: { usd: 2 } }
  assert.match((await api('budget-preview', noRate)).error, /没有可核实/)
  await api('budget-run', noRate, 400)
  const queue = []
  rate = quote
  for (const limits of [
    { calls: 1, usd: 2, outputTokens: 512 },
    { outputTokens: 512 },
    { calls: 1, usd: 2 },
  ]) {
    const job = { ...task('approved'), steps, limits, executionDetails: true }
    job.budgetStamp = (await api('budget-preview', job)).stamp
    assert.ok(job.budgetStamp)
    await api('budget-run', job)
    assert.equal((await poll(job)).scheduling.state, 'queued')
    queue.push(job)
  }
  rate = { ...quote, outputPrice: 3 }
  calls[0].reply('blocker done')
  await finish(blocker)
  for (const [i, job] of queue.entries()) {
    if (i === 1) rate = { ...quote, outputLimit: 1024 }
    if (i === 2) rate = undefined
    const events = await finish(job)
    assert.match(events, /报价/)
    assert.match(events, /"attempted":false/)
    assert.match(events, /"calls":0/)
    assert.equal(calls.length, 1)
  }
})

test('approvals, counters and retry parts stay scoped to the original task across channels', async (t) => {
  const { api, poll, calls, finish, cancel } = await local(t, {
    apiLimits: () => ({ calls: 1 }),
    apiSettings: () => ({ settings: { revision: 'route-v1', maxCalls: 1 } }),
    connectionRevision: () => 1,
  })
  const cloudTask = () => ({
    ...task('independent'),
    steps: [{ provider: 'anthropic', model: 'example' }],
    apiApproval: {
      taskId: randomUUID(),
      attemptId: randomUUID(),
      part: 0,
      prior: {},
      routes: { anthropic: 'route-v1' },
    },
  })
  const paid = cloudTask()
  const other = cloudTask()
  await api('concurrency', { limit: 1 })
  await api('run', paid)
  const started = await poll(paid)
  assert.match(started.lines, /"apiCalls":\{"anthropic":1\}/)
  await api('run', other)
  assert.equal((await poll(other)).scheduling.state, 'queued')
  // Even before a reservation, another window may not spend this approval.
  const next = { ...other, ...ids(), apiApproval: { ...other.apiApproval, part: 1 } }
  await api('run', next, 409)
  await cancel(other)
  assert.equal(calls.length, 1)
  await api('run', next)
  assert.equal((await poll(next)).scheduling.state, 'queued')
  calls[0].reply('paid')
  await finish(paid)
  assert.match((await poll(next)).lines, /"apiCalls":\{"anthropic":1\}/)
  assert.equal(calls.length, 2)
  calls[1].reply('other')
  await finish(next)
  for (const req of [next, paid]) {
    const retry = { ...req, ...ids(), apiApproval: { ...req.apiApproval, part: 2 } }
    assert.match((await api('run', retry, 400)).error, /剩余 0 次/)
  }
  assert.equal(calls.length, 2)
})

test('if a second participant loses approval, the first participant spends nothing', async (t) => {
  let revision = 'original',
    max = 2
  const { api, poll, calls, finish } = await local(t, {
    apiLimits: () => ({ calls: max }),
    apiSettings: () => ({ settings: { revision, maxCalls: max } }),
    connectionRevision: () => 1,
  })
  await api('concurrency', { limit: 1 })
  const block = task('earlier task')
  await api('run', block)
  await poll(block)
  const jobs = []
  for (const id of ['A', 'B']) {
    const job = {
      ...task('queued ' + id),
      mode: 'parallel',
      steps: [
        { provider: 'anthropic', model: 'first' },
        { provider: 'anthropic', model: 'second' },
      ],
      executionDetails: true,
      apiApproval: {
        taskId: randomUUID(),
        attemptId: randomUUID(),
        part: 0,
        prior: {},
        routes: { anthropic: revision },
      },
    }
    await api('run', job)
    assert.equal((await poll(job)).scheduling.state, 'queued')
    jobs.push(job)
  }
  max = 1
  calls[0].reply('done')
  await finish(block)
  const denied = await finish(jobs[0])
  assert.match(denied, /剩余 1 次/)
  assert.doesNotMatch(denied, /"attempted":true|"apiCalls":\{"anthropic":/)
  max = 2
  revision = 'changed'
  const changed = await finish(jobs[1])
  assert.match(changed, /"attempted":false/)
  assert.doesNotMatch(changed, /"attempted":true|"apiCalls":\{"anthropic":/)
  assert.equal(calls.length, 1)
})

test('a blocked workspace peer can expire while another task continues to use local weights', async () => {
  const pool = createTaskPool({ resources: headroom })
  const active = new AbortController()
  const busy = pool.open(active.signal)
  const gate = Promise.withResolvers()
  const run = busy.run(() => scheduleCall('ollama', () => gate.promise, active.signal))
  const session = new AbortController()
  const workspace = pool.open(session.signal)
  const peer = new AbortController()
  const waiting = workspace.run(() =>
    scheduleCall(
      'ollama',
      () => assert.fail('expired member dispatched'),
      AbortSignal.any([peer.signal, session.signal]),
    ),
  )
  assert.equal(pool.snapshot().queued, 1)
  peer.abort()
  assert.equal(pool.snapshot().queued, 0)
  await assert.rejects(waiting, { name: 'AbortError' })
  workspace.close()
  assert.equal(pool.snapshot().running, 1)
  gate.resolve('unrelated task')
  assert.equal(await run, 'unrelated task')
  busy.close()
})

test('one provider backs off across tasks without automatic retries or blocking other providers', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const pool = createTaskPool({ resources: headroom })
  const signal = new AbortController().signal
  const tasks = Array.from({ length: 4 }, () => pool.open(signal))
  const attempted = []
  const overload = Object.assign(Error('busy'), { status: 429 })
  await assert.rejects(
    tasks[0].run(() =>
      scheduleCall(
        'openrouter',
        () => {
          attempted.push(0)
          throw overload
        },
        signal,
      ),
    ),
    overload,
  )
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers())
  const work = gates.map((gate, i) =>
    tasks[i].run(() =>
      scheduleCall(
        'openrouter',
        () => {
          attempted.push(i + 1)
          return gate.promise
        },
        signal,
      ),
    ),
  )
  await tasks[3].run(() => scheduleCall('anthropic', () => attempted.push(4), signal))
  assert.deepEqual(attempted, [0, 4])
  now += 1500
  pool.configure({ limit: 4 })
  assert.deepEqual(attempted, [0, 4, 1])
  gates[0].resolve()
  await work[0]
  await Promise.resolve()
  assert.deepEqual(attempted, [0, 4, 1, 2])
  gates[1].resolve()
  gates[2].resolve()
  await Promise.all(work)
  assert.deepEqual(attempted, [0, 4, 1, 2, 3])
  for (const job of tasks) job.close()
})

test('workspace polling preserves session exclusion, cancellation and one-use reconciliation receipts', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-session-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  await writeFile(join(root, 'index.js'), 'export const index = 42')
  const { api, calls, poll, cancel, finish } = await local(t, {
    discover: async () => [{ id: 'codex', status: 'ready', verifiedModels: ['fixture'] }],
  })
  await api('concurrency', { limit: 1 })
  const { id } = await api('workspace', { action: 'open', path: root, language: 'en' })
  const input = {
    id,
    prompt: 'inspect file',
    paths: ['index.js'],
    language: 'en',
    mode: 'read',
    speed: 'balanced',
    context: { mode: 'smart' },
    limits: { calls: 1 },
    steps: [{ provider: 'codex', model: 'fixture' }],
  }
  const { stamp } = await api('workspace', { ...input, action: 'preview' })
  assert.ok(stamp)
  const session = () => ({
    ...input,
    ...ids(),
    action: 'develop-v2',
    stamp,
    stream: true,
    requestId: randomUUID(),
  })
  const first = task('ordinary task')
  await api('run', first)
  await poll(first)
  const queued = session()
  await api('workspace', queued)
  for (let i = 0; i < 30; i++) {
    if ((await poll(queued)).scheduling.state === 'queued') break
  }
  assert.equal((await api('concurrency')).queued, 1)
  const receipt = () =>
    api('workspace', { id, language: 'en', action: 'receipt', requestId: queued.requestId })
  assert.equal((await receipt()).status, 'running')
  await api('workspace', { ...queued, taskChannel: randomUUID() }, 409)
  const duplicate = session()
  await api('workspace', duplicate)
  assert.match(await finish(duplicate), /workspace is busy/)
  await cancel(queued)
  for (let i = 0; i < 100 && (await receipt()).status === 'running'; i++) await pause(10)
  assert.equal((await receipt()).status, 'failed')
  calls[0].reply('ordinary answer')
  await finish(first)
  assert.equal(calls.length, 1)
  const replay = { ...queued, ...ids() }
  await api('workspace', replay)
  assert.match(await finish(replay), /"error":/)
  assert.equal(calls.length, 1)
  assert.equal((await api('concurrency')).total, 0)
})

test('recoverable polls replay one batch, coalesce duplicate reads and retire the final batch on acknowledgement', async (t) => {
  const pool = createTaskPool({ resources: headroom })
  const sessions = taskStreams(pool)
  t.after(() => sessions.close())
  const task = ids()
  let publish
  let starts = 0
  const complete = Promise.withResolvers()
  sessions.open(task, async ({ emit }) => {
    starts++
    publish = emit
    emit({ delta: 'ABC' })
    return complete.promise
  })
  const read = (cursor) => sessions.read(task.taskChannel, undefined, cursor)
  assert.equal(await read(1), undefined)
  assert.equal(starts, 0)
  const first = await read(0)
  assert.equal(first.cursor, 1)
  assert.equal(first.length, first.lines.length)
  assert.equal(first.finished, false)
  assert.equal(await read(), undefined)
  assert.equal(await read(2), undefined)
  assert.deepEqual(await read(0), first)
  const p = read(1),
    duplicate = read(1)
  publish({ delta: '中文 Δ' })
  const next = await p
  assert.equal(next.cursor, 2)
  assert.equal(next.length, next.lines.length)
  assert.deepEqual(await duplicate, next)
  assert.equal(await read(0), undefined)
  complete.resolve({ result: 'exactly once' })
  const final = await read(2)
  assert.ok(final.finished)
  assert.match(final.lines, /exactly once/)
  assert.deepEqual(await read(2), final)
  assert.deepEqual(await read(final.cursor), { acknowledged: true })
  assert.equal(await read(2), undefined)
  assert.equal(sessions.busy(), false)
  assert.equal(starts, 1)
})

test('retransmission cannot confirm queued work or reopen a cancelled, expired or restarted stream', async (t) => {
  const { api, calls, finish, poll, cancel } = await local(t)
  const first = task('holds the slot'),
    next = task('queued')
  await api('concurrency', { limit: 1 })
  await api('run', first)
  await poll(first)
  assert.equal((await api('run', next)).replay, 1)
  const read = (cursor, received, status) => api('task-events', { ...ticket(next), cursor, received }, status)
  const queued = await read(0)
  assert.equal(queued.scheduling.state, 'queued')
  calls[0].reply('release')
  await finish(first)
  assert.deepEqual(await read(0, 1), queued)
  const promotion = await read(queued.cursor, 1)
  assert.ok(promotion.offer)
  assert.deepEqual(await read(queued.cursor, promotion.offer), promotion)
  assert.equal(calls.length, 1)
  await cancel(next)
  await read(promotion.cursor, promotion.offer, 409)
  assert.equal(calls.length, 1)
  const pool = createTaskPool({ resources: headroom })
  const previous = taskStreams(pool, { idleMs: 50 })
  const finished = ids()
  previous.open(finished, async () => ({ result: 'expired' }))
  const last = await previous.read(finished.taskChannel, undefined, 0)
  assert.ok(last.finished)
  const restarted = taskStreams(pool)
  assert.equal(await restarted.read(finished.taskChannel, undefined, 0), undefined)
  assert.equal(restarted.busy(), false)
  await pause(120)
  assert.equal(await previous.read(finished.taskChannel, undefined, 0), undefined)
  assert.equal(previous.busy(), false)
})

test('only the acknowledged offer starts a queued task, once even if the promotion response is lost', async (t) => {
  const { api, calls, finish, poll, cancel } = await local(t)
  const a = task('first'),
    b = task('next')
  await api('concurrency', { limit: 1 })
  await api('run', a)
  await poll(a)
  await api('run', b)
  const read = (cursor, received) => api('task-events', { ...ticket(b), cursor, received })
  let batch = await read(0)
  calls[0].reply('release')
  await finish(a)
  for (let i = 0; i < 10 && !batch.offer; i++) batch = await read(batch.cursor)
  assert.ok(batch.offer)
  const request = () => read(batch.cursor, batch.offer)
  const delivered = await request()
  assert.deepEqual(await request(), delivered)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].step.prompt, 'next')
  await cancel(b)
  assert.equal(calls[1].step.signal.aborted, true)
})

test('replay preserves the same website handoff and does not reopen a consumed reply', async (t) => {
  const { api, calls, cancel } = await local(t)
  const job = {
    ...task('Only one relay'),
    mode: 'relay',
    tokenLimit: 512,
    steps: [{ provider: 'deepseekWeb' }, { provider: 'codex' }],
  }
  await api('workflow', job)
  const read = (cursor) => api('task-events', { ...ticket(job), cursor })
  const initial = await read(0)
  const { ticket: key } = initial.lines
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((row) => row.ticket)
  assert.ok(key)
  assert.deepEqual(await read(0), initial)
  await api('reply', {
    ticket: key,
    output: 'Begin once\n<concentus-handoff>{"progress":"written","next":"continue"}</concentus-handoff>',
  })
  assert.deepEqual(await read(0), initial)
  await api('reply', { ticket: key, output: 'duplicate' }, 409)
  const next = await read(initial.cursor)
  assert.deepEqual(await read(initial.cursor), next)
  assert.equal(calls.length, 1)
  assert.doesNotMatch(calls[0].step.prompt, /duplicate/)
  await cancel(job)
})
