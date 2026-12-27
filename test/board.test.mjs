import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, realpath, readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createBoardService } from '../server/board.mjs'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'
import { apiError } from '../server/api-settings.mjs'
import { queuedRisks } from '../shared/board-turn.mjs'

const a = { provider: 'codex', model: '' },
  b = { provider: 'ollama', model: 'qwen:7b' }
const codex = 'codex:',
  qwen = 'ollama:qwen:7b'
const available = [
  { id: 'codex', status: 'ready', models: [] },
  { id: 'ollama', status: 'ready', models: [b.model], verifiedModels: [b.model] },
]
const owner = randomUUID(),
  other = randomUUID()
async function setup(t, options = {}) {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'Board ')))
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5 }))
  const calls = []
  let service,
    locked = false,
    clock = 1
  const clients = {
    discover: async () => available,
    invoke: async ({ prompt }) => {
      const request = JSON.parse(prompt.split('\n').at(-1))
      calls.push(request)
      return options.answer?.(request) ?? '{"silent":true}'
    },
  }
  function restart() {
    service?.close()
    service = createBoardService({
      clients,
      dataDir,
      now: () => clock,
      resolve: options.resolve ?? (async (id) => id.repeat(64)),
      heartbeatMs: options.heartbeatMs,
      delayMs: 0,
      probeMs: 0,
      acquire: () => {
        if (locked || options.busy?.()) return
        locked = true
        return () => {
          locked = false
        }
      },
    })
  }
  restart()
  t.after(() => service.close())
  const opts = { language: 'en', owner, id: 'a' }
  const request = async (action = 'read', props = {}) => service.handle({ ...opts, action, ...props })
  const action = async (action, props = {}) => {
    const { board, connectionStamp } = await request('read', { owner: other })
    const res = await request(action, {
      revision: board.revision,
      ...(action === 'start' && { connectionStamp }),
      ...props,
    })
    assert.equal(res.error, undefined)
    return res
  }
  async function until(check, viewer = owner) {
    let res
    for (let i = 0; i < 400; i++) {
      res = await request('read', { owner: viewer })
      assert.equal(res.error, undefined)
      if (check(res)) return res
      await wait(10)
    }
    assert.fail('Board did not settle ' + JSON.stringify(res))
  }
  return { calls, clients, request, action, until, restart, dataDir, advance: (ms) => (clock += ms) }
}

const remote = { provider: 'openrouter', model: 'vendor/one' }
const remoteKey = 'openrouter:vendor/one'
const quote = (model) => ({ model, context: 1000, inputPrice: 1, outputPrice: 1, outputLimit: 1000 })
async function priced(t, options) {
  const f = await setup(t, options)
  f.clients.discover = async () => [{ id: 'openrouter', status: 'ready', verifiedModels: [remote.model] }]
  f.clients.quote = quote
  await f.action('members', { members: [remote] })
  await f.action('post', { text: 'As a private note', to: remoteKey })
  return f
}

test('board totals survive new approvals and restart, and clear with the board', async (t) => {
  const f = await priced(t)
  const costs = [0.0008, 0.0009, undefined]
  f.clients.invoke = async ({ onCost }) => {
    const usd = costs.shift()
    if (usd !== undefined) onCost(usd)
    return '{"silent":true}'
  }
  for (let index = 0; index < 3; index++) {
    if (index) await f.action('post', { text: 'Another message', to: remoteKey })
    await f.action('start', { calls: 1, usd: 0.01 })
    const { board } = await f.until((r) => !r.active)
    assert.equal(board.run.calls, 1)
    assert.equal(board.run.silent, 1)
    assert.equal(board.totals.batches, index + 1)
    assert.equal(board.totals.calls, index + 1)
    assert.equal(board.totals.silent, index + 1)
    if (index === 1) {
      assert.equal(board.run.spent, 0.0009)
      assert.equal(board.totals.spent, 0.0017)
    }
    f.restart()
    assert.deepEqual((await f.request()).board.totals, board.totals)
  }
  assert.deepEqual((await f.request()).board.totals, {
    calls: 3,
    batches: 3,
    spent: 0.0017,
    reserved: 0.002,
    unknown: 1,
    silent: 3,
  })
  await f.action('clear')
  assert.equal((await f.request()).board.totals, undefined)
})

test('legacy board totals start from the last known batch and report incomplete history', async (t) => {
  const f = await priced(t)
  await f.action('start', { calls: 1 })
  await f.until((r) => !r.active)
  const file = join(f.dataDir, 'project-boards', 'a'.repeat(64), 'board.json')
  const legacy = JSON.parse(await readFile(file, 'utf8'))
  delete legacy.previous
  await writeFile(file, JSON.stringify(legacy))
  f.restart()
  assert.equal((await f.request()).board.totals.partial, true)
  await f.action('post', { text: 'New approval', to: remoteKey })
  await f.action('start', { calls: 1 })
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.totals.calls, 2)
  assert.equal(board.totals.partial, true)
  assert.equal(board.totals.unknown, 2)
})

test('each member reviews later queued risks before an automatic board run', async (t) => {
  const { action, request, until, calls } = await setup(t)
  await action('members', { members: [a, b] })
  await action('post', { to: codex, text: 'ordinary' })
  const { board, connectionStamp } = await action('post', { to: codex, text: '2026-07-04T11:45:00+08:00' })
  assert.equal(queuedRisks(board, true).size, 0)
  const hidden = new Set([board.messages[0].id])
  const pending = queuedRisks(board, true, hidden)
  assert.deepEqual([...pending.keys()], [codex])
  assert.deepEqual([...pending.get(codex)], [[board.messages[0].id, ['credential']]])
  const local = { id: 3, to: 'local', from: 'user', text: 'private 2026-07-04T10:00:00+08:00' }
  const queue = queuedRisks({ ...board, messages: [...board.messages, local] }, false)
  assert.deepEqual([...queue.keys()], [codex])
  assert.deepEqual([...queue.get(codex)], [[board.messages.at(-1).id, ['timezone']]])
  const denied = await request('start', { calls: 2, revision: board.revision, connectionStamp })
  assert.match(denied.error, /Review pending/)
  assert.equal(calls.length, 0)
  await action('start', { calls: 2, reviewedQueue: true })
  const done = await until((r) => !r.active)
  assert.equal(done.board.run.calls, 2)
  assert.match(calls[1].trigger.text, /08:00/)
  assert.doesNotMatch(JSON.stringify(calls), /private/)
})

test('ordinary live posts continue while new risks pause before dispatch and resume without replay', async (t) => {
  const { action, until, calls } = await setup(t)
  await action('members', { members: [a] })
  await action('post', { to: codex, text: 'first' })
  await action('start', { calls: 4, reviewedQueue: true })
  await until((r) => r.waiting === 'empty')
  await action('post', { to: codex, text: 'ordinary' })
  await until((r) => r.waiting === 'empty' && r.board.run.calls === 2)
  const sent = await action('post', { to: codex, text: '2026-07-04T11:45:00+08:00' })
  const paused = await until((r) => !r.active)
  assert.equal(paused.board.run.status, 'stopped')
  assert.match(paused.board.run.reason, /Review the queue/)
  assert.equal(paused.board.run.calls, 2)
  assert.equal(calls.length, 2)
  assert.ok(paused.board.read[codex] < sent.board.messages.at(-1).id)
  await action('start', { calls: 1, reviewedQueue: true })
  await until((r) => !r.active)
  assert.equal(calls.length, 3)
  assert.match(calls[2].trigger.text, /08:00/)
})

test('a risky model reply is not automatically forwarded to a new recipient', async (t) => {
  const { action, until, calls } = await setup(t, {
    answer: ({ you }) =>
      you === codex ? JSON.stringify({ to: qwen, text: '2026-07-04T11:45:00+08:00' }) : '{"silent":true}',
  })
  await action('members', { members: [a, b] })
  await action('post', { to: '*', text: 'brainstorm' })
  await action('start', { calls: 4, reviewedQueue: true })
  const { board } = await until((r) => !r.active)
  assert.match(board.run.reason, /Review the queue/)
  assert.equal(board.run.calls, 2)
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify(calls), /08:00/)
  assert.deepEqual([...queuedRisks(board, false).keys()], [qwen])
})

test('board warns on later proxy identifiers for the intended recipient and expires stale settings', async (t) => {
  const { clients, action, request, calls } = await setup(t)
  clients.privacyIdentity = (text) => text.includes('example-proxy-user')
  await action('members', { members: [a, b] })
  await action('post', { to: codex, text: 'ordinary' })
  const { board, connectionStamp, identity } = await action('post', { to: codex, text: 'example-proxy-user' })
  assert.equal(identity, String(board.messages.at(-1).id))
  const identities = new Set(identity.split(',').map(Number))
  assert.equal(queuedRisks(board, true, undefined, identities).size, 0)
  const marked = queuedRisks(board, false, undefined, identities)
  assert.deepEqual([...marked.keys()], [codex])
  assert.deepEqual([...marked.get(codex)], [[board.messages.at(-1).id, ['identity']]])
  const start = { calls: 2, revision: board.revision, connectionStamp }
  assert.match((await request('start', start)).error, /Review pending/)
  assert.match((await request('start', { ...start, reviewedQueue: true })).error, /Review pending/)
  assert.equal(calls.length, 0)
  assert.equal((await request('start', { ...start, reviewedQueue: true, identity })).error, undefined)
})

test('known credentials are neither posted nor persisted in board replies', async (t) => {
  const secret = 'fixture-only-value'
  const { action, clients, request, until, restart } = await setup(t, {
    answer: () => JSON.stringify({ to: 'user', text: secret }),
  })
  clients.privacyRisk = (text) => text.includes(secret)
  const { board } = await action('members', { members: [a] })
  assert.match(
    (await request('post', { revision: board.revision, to: codex, text: secret })).error,
    /credential/,
  )
  await action('post', { to: codex, text: 'ordinary' })
  await action('start', { calls: 2 })
  const stopped = await until((r) => !r.active)
  assert.match(stopped.board.run.reason, /credential/)
  restart()
  delete clients.privacyRisk
  assert.ok(!JSON.stringify(await request('read')).includes(secret))
})

test('a newly configured secret hides previous messages without needing a board edit', async (t) => {
  const { action, request, clients, calls, until } = await setup(t)
  const secret = 'opaque-fixture-value'
  await action('members', { members: [a] })
  const { board } = await action('post', { to: codex, text: secret })
  clients.privacyRisk = (text) => text.includes(secret)
  const masked = await request('read', { knownRevision: board.revision })
  assert.ok(!JSON.stringify(masked).includes(secret))
  assert.equal(masked.board.messages[0].text, '••••••')
  assert.equal(
    (await request('read', { knownRevision: board.revision, knownHidden: masked.hidden })).unchanged,
    true,
  )
  await action('start', { calls: 1, reviewedQueue: true })
  assert.match((await until((r) => !r.active)).board.run.reason, /credential/)
  assert.equal(calls.length, 0)
})

test('a proxy failure retains only a local notice and leaves the triggering message unread', async (t) => {
  const f = await priced(t)
  f.clients.invoke = async () => {
    const error = apiError('proxyAuth')
    error.message = 'Private proxy address and password'
    throw error
  }
  await f.action('start', { calls: 2 })
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.run.status, 'error')
  assert.equal(board.run.reason, apiError('proxyAuth', 'en').message)
  assert.equal(board.run.calls, 1)
  assert.equal(board.read[remoteKey] ?? 0, 0)
  assert.doesNotMatch(JSON.stringify(board), /Private proxy/)
})

test('replaying a post recovers the original receipt without duplicating or changing its audience', async (t) => {
  const f = await setup(t)
  const { board } = await f.action('members', { members: [a] })
  const body = { revision: board.revision, to: codex, text: 'One note', requestId: randomUUID() }
  const replies = await Promise.all([f.request('post', body), f.request('post', body)])
  for (const r of replies) {
    assert.equal(r.board.revision, board.revision + 1)
    assert.equal(r.board.messages.length, 1)
    assert.equal(r.board.messages[0].requestId, body.requestId)
  }
  f.restart()
  const replay = await f.request('post', body)
  assert.deepEqual(replay.board, replies[0].board)
  const revision = replay.board.revision
  for (const edit of [{ text: 'Changed' }, { to: '*' }, { requestId: 'not-a-uuid' }, { replyTo: 1 }]) {
    assert.ok((await f.request('post', { ...body, revision, ...edit })).error)
  }
  assert.equal((await f.request()).board.revision, revision)
  await f.action('delete', { message: 1 })
  assert.ok((await f.request('post', body)).error)
  await f.action('clear')
  assert.ok((await f.request('post', body)).error)
  assert.equal((await f.request()).board.messages.length, 0)
})

test('the owner may interject across accounting-only changes, never across a pin or post', async (t) => {
  for (const intervention of ['pin', 'post']) {
    const f = await priced(t)
    const reply = Promise.withResolvers()
    let report
    f.clients.invoke = ({ onCost }) => {
      report = onCost
      return reply.promise
    }
    const started = await f.action('start', { calls: 3, usd: 0.01 })
    const sent = await f.until(() => !!report)
    assert.equal(sent.current, remoteKey)
    assert.equal(sent.currentMessage, 1)
    assert.equal(sent.board.run.unknown, 1)
    const body = {
      revision: started.board.revision,
      to: remoteKey,
      text: 'Change course',
      requestId: randomUUID(),
    }
    assert.ok((await f.request('post', { ...body, owner: other })).error)
    assert.ok((await f.request('post', { ...body, requestId: undefined })).error)
    report(0.0002)
    await f.until((r) => r.board.run.spent === 0.0002)
    const interjected = await f.request('post', body)
    assert.equal(interjected.board.messages[1].text, body.text)
    assert.equal(interjected.board.run.spent, 0.0002)
    assert.equal((await f.request('post', body)).board.messages.length, 2)
    await f.action(intervention, intervention === 'pin' ? { message: 1 } : { to: '*', text: 'Others spoke' })
    report(0.0003)
    await f.until((r) => r.board.run.spent === 0.0003)
    const conflict = await f.request('post', {
      ...body,
      revision: interjected.board.revision,
      requestId: randomUUID(),
    })
    assert.match(conflict.error, /Board changed/)
    await f.request('stop')
    reply.resolve('late')
  }
})

test('explicit writes refresh the project, polling and automated checks do not', async (t) => {
  const touches = []
  const f = await setup(t, {
    resolve: async (id, touch) => {
      if (touch) touches.push(id)
      return id.repeat(64)
    },
  })
  await f.action('members', { members: [a] })
  await f.action('post', { to: '*', text: 'Refresh this project' })
  await f.action('start', { calls: 2 })
  await f.until((r) => r.waiting === 'empty')
  await f.request('read', { owner: other })
  assert.equal(touches.length, 3)
  await f.request('stop')
  assert.equal(touches.length, 4)
})

test('leave or stop received while approval is resolving cancels the first call', async (t) => {
  for (const action of ['leave', 'stop']) {
    const began = Promise.withResolvers(),
      finish = Promise.withResolvers()
    let pause = false
    const f = await setup(t, {
      resolve: async (id) => {
        if (pause) {
          pause = false
          began.resolve()
          await finish.promise
        }
        return id.repeat(64)
      },
    })
    await f.action('members', { members: [a] })
    const { board } = await f.action('post', { text: 'Pending', to: '*' })
    pause = true
    const start = f.request('start', { calls: 1, revision: board.revision })
    await began.promise
    await f.request(action)
    finish.resolve()
    assert.ok((await start).error)
    assert.equal((await f.request()).active, false)
    assert.equal(f.calls.length, 0)
  }
})

test('leaving during price preflight cancels only the matching owner', async (t) => {
  for (const leaving of [owner, other]) {
    const f = await priced(t)
    let cancellation
    f.clients.quote = (model) => {
      cancellation ??= f.request('leave', { owner: leaving })
      return quote(model)
    }
    const { board } = await f.request()
    const start = await f.request('start', { calls: 1, usd: 0.01, revision: board.revision })
    await cancellation
    await f.until((r) => !r.active)
    assert.equal(f.calls.length, leaving === owner ? 0 : 1)
    assert.equal(!!start.error, leaving === owner)
  }
})

test('expired heartbeats and lifetimes cannot send a persisted reservation or consume an unread post', async (t) => {
  for (const [heartbeatMs, jump] of [
    [30000, 31000],
    [3000000, 1801000],
  ]) {
    const f = await priced(t, { heartbeatMs })
    let lookups = 0
    f.clients.quote = (model) => {
      if (++lookups === 3) f.advance(jump)
      return quote(model)
    }
    await f.action('start', { calls: 1, usd: 0.01 })
    const { board } = await f.until((r) => !r.active)
    assert.equal(board.run.status, 'stopped')
    assert.equal(board.run.calls, 0)
    assert.equal(board.run.reserved, 0)
    assert.equal(board.run.unknown, 0)
    assert.equal(board.read[remoteKey], undefined)
    assert.equal(f.calls.length, 0)
  }
})

test('stop and leave still abort a moved project without returning its data or losing the final invoice', async (t) => {
  for (const action of ['stop', 'leave']) {
    let moved = false,
      signal
    const f = await priced(t, {
      resolve: async (id) => {
        if (moved) throw Error('moved')
        return id.repeat(64)
      },
    })
    f.clients.invoke = (req) =>
      new Promise((resolve) => {
        signal = req.signal
        signal.addEventListener('abort', () => {
          req.onCost(0.001)
          resolve('late text')
        })
      })
    await f.action('start', { calls: 3, usd: 0.01 })
    await f.until(() => !!signal)
    moved = true
    const stopped = await f.request(action)
    assert.equal(signal.aborted, true)
    assert.equal(stopped.board, undefined)
    if (action === 'stop') assert.equal(stopped.stopped, true)
    moved = false
    const { board } = await f.request()
    assert.equal(board.run.status, 'stopped')
    assert.equal(board.run.spent, 0.001)
    assert.equal(board.run.unknown, 0)
    assert.equal(board.run.reserved, 0)
    assert.equal(board.messages.length, 1)
    assert.equal(board.read[remoteKey], undefined)
  }
})

test('a receipt following stop can settle that run only, with no late reply or carryover into new approvals', async (t) => {
  const f = await priced(t)
  let onCost, finish
  const original = f.clients.invoke
  f.clients.invoke = (req) =>
    new Promise((resolve) => {
      onCost = req.onCost
      finish = resolve
    })
  await f.action('start', { calls: 1, usd: 0.01 })
  await f.until(() => !!finish)
  const stopped = await f.request('stop')
  assert.equal(stopped.board.run.reserved, 0.002)
  onCost(0.0007)
  finish('late text')
  const { board } = await f.until((r) => r.board.run.spent === 0.0007)
  assert.equal(board.run.reserved, 0)
  assert.equal(board.run.unknown, 0)
  assert.equal(board.messages.length, 1)
  f.clients.invoke = original
  await f.action('start', { calls: 1, usd: 0.01 })
  await f.until((r) => !r.active)
  onCost(0.009)
  await wait(30)
  const next = await f.request()
  assert.equal(next.board.run.spent, 0)
  assert.equal(next.board.run.unknown, 1)
  assert.equal(next.board.totals.spent, 0.0007)
  assert.equal(next.board.totals.unknown, 1)
  assert.equal(next.board.totals.calls, 2)
})

for (const task of [true, false])
  test('first delayed bill settles only its original batch after a new approval, task=' + task, async (t) => {
    const f = await priced(t, task ? { resolve: async () => 'task:' + owner } : {})
    let finish, bill
    f.clients.invoke = ({ onCost }) =>
      new Promise((resolve) => {
        bill = onCost
        finish = resolve
      })
    await f.action('start', { calls: 1, usd: 0.01 })
    await f.until(() => !!finish)
    await f.request('stop')
    f.clients.invoke = async ({ onCost }) => {
      onCost(0.0002)
      return '{"silent":true}'
    }
    await f.action('start', { calls: 1, usd: 0.01 })
    const started = await f.request()
    assert.equal(started.board.totals.unknown, 1)
    assert.equal(started.board.totals.reserved, 0.002)
    assert.equal(started.board.run.awaiting, undefined)
    assert.equal(started.board.run.earlier, undefined)
    bill(0.0007)
    bill(0.0007)
    finish('late text')
    const { board } = await f.until((r) => !r.active && r.board.totals.unknown === 0)
    assert.equal(board.run.spent, 0.0002)
    assert.equal(board.totals.spent, 0.0009)
    assert.equal(board.totals.reserved, 0)
    assert.equal(board.totals.calls, 2)
    assert.equal(board.messages.length, 1)
    bill(0.008)
    await wait(30)
    assert.deepEqual((await f.request()).board.totals, board.totals)
    if (!task) {
      f.restart()
      assert.deepEqual((await f.request()).board.totals, board.totals)
    }
  })

test('a cleared board cannot inherit an earlier bill', async (t) => {
  const f = await priced(t)
  let finish, bill
  f.clients.invoke = ({ onCost }) =>
    new Promise((resolve) => {
      bill = onCost
      finish = resolve
    })
  await f.action('start', { calls: 1, usd: 0.01 })
  await f.until(() => !!finish)
  await f.request('stop')
  await f.action('clear')
  await f.action('members', { members: [remote] })
  await f.action('post', { text: 'Fresh message', to: remoteKey })
  f.clients.invoke = async () => '{"silent":true}'
  await f.action('start', { calls: 1, usd: 0.01 })
  bill(0.0007)
  finish('old text')
  await f.until((r) => !r.active)
  const { board } = await f.request()
  assert.equal(board.totals.unknown, 1)
  assert.equal(board.totals.spent, 0)
  assert.equal(board.totals.reserved, 0.002)
})

for (const costs of [[0.0001, 0.0003], [0.0002, 0.0002]]) {
  test('exact board cap stops immediately after ' + costs.join(' + '), async (t) => {
    const f = await priced(t)
    const price = costs[0] === 0.0001 ? 0.15 : 0.1
    f.clients.quote = (model) => ({ ...quote(model), inputPrice: price, outputPrice: price })
    let calls = 0
    f.clients.invoke = async ({ onCost }) => {
      onCost(costs[calls++])
      return '{"silent":true}'
    }
    await f.action('start', { calls: 5, usd: 0.0004 })
    await f.until((r) => r.board.run.silent === 1)
    await f.action('post', { text: 'Second question', to: remoteKey })
    const { active, board } = await f.until((r) => r.board.run.silent === 2)
    assert.equal(board.run.status, 'budget')
    assert.equal(board.run.spent, 0.0004)
    assert.equal(active, false)
    assert.equal(calls, 2)
  })
}

test('late receipt exhausts a waiting approval without another post', async (t) => {
  const f = await priced(t)
  let bill
  f.clients.invoke = async ({ onCost }) => {
    bill = onCost
    return '{"silent":true}'
  }
  await f.action('start', { calls: 5, usd: 0.004 })
  await f.until((r) => r.board.run.silent === 1 && r.board.run.unknown === 1)
  bill(0.004)
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.run.status, 'budget')
  assert.equal(board.run.unknown, 0)
  assert.equal(board.run.calls, 1)
})

test('this batch and all batches use the same precision without touching the budget', async (t) => {
  const f = await priced(t)
  const costs = [0.0001, 0.0002]
  f.clients.invoke = async ({ onCost }) => {
    onCost(costs.shift())
    return '{"silent":true}'
  }
  await f.action('start', { calls: 2, usd: 0.01 })
  await f.until((r) => r.board.run.calls === 1 && r.board.read[remoteKey])
  await f.action('post', { text: 'Second question', to: remoteKey })
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.run.spent, 0.0003)
  assert.equal(board.totals.spent, 0.0003)
  assert.equal(board.run.usd, 0.01)
})

test('a tiny reported cost remains distinct from a missing bill in both summaries', async (t) => {
  const f = await priced(t)
  let count = 0
  f.clients.invoke = async ({ onCost }) => {
    if (!count++) onCost(1e-10)
    return '{"silent":true}'
  }
  await f.action('start', { calls: 2, usd: 0.01 })
  await f.until((r) => r.board.run.calls === 1 && r.board.read[remoteKey])
  await f.action('post', { text: 'Second question', to: remoteKey })
  const { board } = await f.until((r) => !r.active)
  for (const summary of [board.run, board.totals]) {
    assert.equal(summary.spent, 1e-10)
    assert.equal(summary.reserved, 0.002)
    assert.equal(summary.unknown, 1)
  }
})

test('connection changes invalidate an open confirmation and a live grant without persisting identity', async (t) => {
  const f = await priced(t)
  let account = 'generation-one'
  f.clients.connectionRevision = (provider) => (provider === 'openrouter' ? account : 'unchanged')
  const shown = await f.request()
  account = 'generation-two'
  const updated = await f.request('read', { knownRevision: shown.board.revision })
  assert.ok(updated.unchanged)
  assert.notEqual(shown.connectionStamp, updated.connectionStamp)
  for (const connectionStamp of [undefined, shown.connectionStamp]) {
    const result = await f.request('start', { calls: 2, connectionStamp, revision: shown.board.revision })
    assert.match(result.error, /connection changed/)
  }
  await f.action('post', { text: 'Queued private note', to: remoteKey })
  await f.action('start', { calls: 2, usd: 0.01 })
  await f.until((r) => r.board.read[remoteKey] === 1, other)
  account = 'generation-three'
  const final = await f.until((r) => !r.active)
  assert.match(final.board.run.reason, /connection changed/)
  assert.equal(final.board.run.calls, 1)
  assert.equal(final.board.read[remoteKey], 1)
  assert.equal(f.calls.length, 1)
  assert.doesNotMatch(JSON.stringify(final), /generation-/)
  await f.action('start', { calls: 1, usd: 0.01 })
  await f.until((r) => !r.active)
  assert.equal(f.calls.length, 2)
})

test('a reconnected account cannot inherit the previous login’s private queue', async (t) => {
  const f = await setup(t)
  const delivered = []
  const connections = createConnections({
    native: { discover: async () => [] },
    quote,
    fetchImpl: async (_, init) => {
      const prompt = JSON.parse(init.body).messages[0].content
      if (prompt !== 'verify') delivered.push(init.headers.Authorization.endsWith('-A') ? 'A' : 'B')
      return Response.json({
        usage: { cost: 0.0001 },
        choices: [{ finish_reason: 'stop', message: { content: '{"silent":true}' } }],
      })
    },
  })
  t.after(() => connections.clear())
  Object.assign(f.clients, connections)
  const login = async (id) => {
    await connections.connect({ ...remote, apiKey: 'test-account-' + id })
    await connections.invoke({ ...remote, prompt: 'verify', signal: new AbortController().signal })
  }
  await login('A')
  await f.action('members', { members: [remote] })
  await f.action('post', { to: remoteKey, text: 'Private question' })
  await f.action('post', { to: remoteKey, text: 'Pending follow-up' })
  const grant = await f.action('start', { calls: 2, usd: 0.01 })
  await f.until((r) => r.board.read[remoteKey] === 1, other)
  await connections.connect({ provider: 'deepseek', apiKey: 'test-unrelated' })
  assert.equal((await f.request('read', { owner: other })).connectionStamp, grant.connectionStamp)
  await connections.disconnect(remote.provider)
  await login('B')
  const result = await f.request()
  assert.equal(result.active, false)
  assert.match(result.board.run.reason, /connection changed/)
  assert.deepEqual(delivered, ['A'])
  assert.equal(result.board.read[remoteKey], 1)
  await f.action('start', { calls: 1, usd: 0.01 })
  await f.until((r) => !r.active)
  assert.deepEqual(delivered, ['A', 'B'])
})

test('a revised receipt during the last price check cannot admit or charge an unaffordable second call', async (t) => {
  const f = await priced(t)
  let revise,
    lookups = 0
  f.clients.invoke = async ({ onCost }) => {
    revise = onCost
    onCost(0.0001)
    return '{"silent":true}'
  }
  f.clients.quote = (model) => {
    if (++lookups === 5) revise(0.0019)
    return quote(model)
  }
  await f.action('post', { text: 'Second', to: remoteKey })
  await f.action('start', { calls: 2, usd: 0.003 })
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.run.status, 'budget')
  assert.equal(board.run.calls, 1)
  assert.equal(board.run.spent, 0.0019)
  assert.equal(board.run.reserved, 0)
  assert.equal(board.run.unknown, 0)
  assert.equal(board.read[remoteKey], 1)
})

test('a connection change at the final quote check withdraws an unsent reservation', async (t) => {
  const f = await priced(t)
  let account = 'first',
    lookups = 0
  f.clients.connectionRevision = () => account
  f.clients.quote = (model) => {
    if (++lookups === 3) account = 'second'
    return quote(model)
  }
  await f.action('start', { calls: 1, usd: 0.01 })
  const { board } = await f.until((r) => !r.active)
  assert.match(board.run.reason, /connection changed/)
  assert.equal(board.run.calls, 0)
  assert.equal(board.run.unknown, 0)
  assert.equal(board.run.reserved, 0)
  assert.equal(board.read[remoteKey], undefined)
  assert.equal(f.calls.length, 0)
})

test('one reply covers only already unread messages, including offline recipients returning later', async (t) => {
  let busy = true
  const f = await setup(t, { busy: () => busy })
  const { board } = await f.action('members', { members: [a, b] })
  assert.ok((await f.request('start', { once: true, calls: 1, revision: board.revision })).error)
  f.clients.discover = async () => available.slice(1)
  const queued = await f.action('post', { text: 'Queued', to: codex })
  assert.ok((await f.request('start', { once: true, calls: 2, revision: queued.board.revision })).error)
  const started = await f.action('start', { once: true, calls: 1 })
  assert.equal(started.board.run.once, true)
  await f.until((r) => r.waiting === 'busy')
  busy = false
  const waiting = await f.until((r) => r.waiting === 'offline')
  assert.deepEqual(waiting.online, [qwen])
  await f.action('post', { text: 'Later post', to: qwen })
  await f.until((r) => r.waiting === 'offline')
  assert.equal(f.calls.length, 0)
  f.clients.discover = async () => available
  const final = await f.until((r) => !r.active)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].trigger.text, 'Queued')
  assert.equal(final.board.read[qwen], undefined)
  await f.action('start', { calls: 1 })
  await f.until((r) => !r.active)
  assert.equal(f.calls[1].trigger.text, 'Later post')
})

test('a user reply to a peer question includes the quoted post but no other peer messages', async (t) => {
  const f = await setup(t, {
    answer: (q) => {
      if (q.trigger.id === 1 && q.you === codex)
        return JSON.stringify({ to: qwen, text: 'Choose DOC or PDF?' })
      if (q.trigger.id === 2) return JSON.stringify({ to: codex, text: 'PRIVATE reply' })
    },
  })
  await f.action('members', { members: [a, b] })
  await f.action('post', { to: '*', text: 'Which format?' })
  await f.action('start', { calls: 4 })
  await f.until((r) => !r.active)
  await f.action('post', { to: codex, replyTo: 2, text: 'Use the second option.' })
  await f.action('start', { calls: 1, once: true })
  await f.until((r) => !r.active)
  const prompt = f.calls.at(-1)
  assert.equal(prompt.quoted.text, 'Choose DOC or PDF?')
  assert.deepEqual(prompt.recipients, ['user'])
  assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE reply/)
})
test('private turns never enter the public board or cross into another recipient context', async (t) => {
  const f = await setup(t, { answer: (q) => JSON.stringify({ to: '*', text: 'Response ' + q.trigger.id }) })
  await f.action('members', { members: [a, b] })
  await f.action('post', { to: codex, text: 'PRIVATE-A' })
  await f.action('pin', { message: 1 })
  await f.action('post', { to: qwen, text: 'PRIVATE-B' })
  await f.action('post', { to: '*', text: 'open' })
  await f.action('start', { calls: 4 })
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.run.status, 'limit')
  assert.equal(board.run.calls, 4)
  assert.deepEqual(
    f.calls.map((m) => m.you),
    [codex, qwen, codex, qwen],
  )
  assert.deepEqual(
    f.calls.map((m) => m.trigger.id),
    [1, 2, 3, 3],
  )
  assert.doesNotMatch(JSON.stringify(f.calls.slice(1)), /PRIVATE-A/)
  assert.doesNotMatch(JSON.stringify(f.calls.slice(2)), /PRIVATE-B/)
  assert.deepEqual(
    board.messages.slice(3, 5).map((m) => m.to),
    ['user', 'user'],
  )
  assert.equal(board.read[codex], 3)
  assert.equal(board.read[qwen], 3)
})
test('model-to-model question is delivered to that peer only, with the original public context', async (t) => {
  const f = await setup(t, {
    answer: (q) =>
      q.trigger.id === 1 && q.you === codex
        ? JSON.stringify({ to: qwen, text: 'check this' })
        : q.trigger.id === 2
          ? JSON.stringify({ to: codex, text: 'checked' })
          : '{"silent":true}',
  })
  await f.action('members', { members: [a, b] })
  await f.action('post', { to: '*', text: 'public decision' })
  await f.action('pin', { message: 1 })
  await f.action('start', { calls: 4 })
  const { board } = await f.until((r) => !r.active)
  assert.deepEqual(
    f.calls.map((m) => m.trigger.id),
    [1, 1, 2, 3],
  )
  assert.equal(f.calls[2].pinnedDecisions[0].text, 'public decision')
  assert.equal(board.messages.at(-1).to, codex)
  assert.equal(board.messages.at(-1).replyTo, 2)
  assert.equal(board.messages.length, 3)
  assert.equal(board.run.silent, 2)
})
test('offline recipient waits without charge, survives restart and needs new consent', async (t) => {
  const f = await setup(t)
  await f.action('members', { members: [a, b] })
  await f.action('post', { to: qwen, text: 'pending' })
  f.clients.discover = async () => available.slice(0, 1)
  await f.action('start', { calls: 2 })
  await wait(70)
  assert.equal((await f.request()).board.run.calls, 0)
  f.restart()
  f.clients.discover = async () => available
  const old = await f.request()
  assert.equal(old.active, false)
  assert.equal(old.board.run.status, 'interrupted')
  assert.equal(f.calls.length, 0)
  assert.equal((await f.request('read', { id: 'b' })).board.messages.length, 0)
  await f.action('start', { calls: 1 })
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.read[qwen], 1)
  assert.equal(f.calls.length, 1)
  await f.action('post', { text: 'second', to: qwen })
  f.clients.discover = async () => []
  await f.action('start', { calls: 1 })
  await wait(60)
  f.clients.discover = async () => available
  await f.until((r) => !r.active)
  assert.equal(f.calls.length, 2)
})
test('intervention while generating preserves both records and prevents stale edits or duplicate approvals', async (t) => {
  const f = await setup(t)
  let release
  f.clients.invoke = () =>
    new Promise((r) => {
      release = r
    })
  await f.action('members', { members: [a] })
  const revision = (await f.action('post', { to: '*', text: 'start' })).board.revision
  const results = await Promise.all(
    [owner, other].map((w) => f.request('start', { owner: w, calls: 1, revision })),
  )
  assert.equal(results.filter((r) => r.active).length, 1)
  await f.until(() => !!release)
  const before = await f.action('post', { to: codex, text: 'change course' })
  assert.equal(before.board.run.calls, 1)
  assert.ok((await f.request('clear', { revision: before.board.revision })).error)
  release(JSON.stringify({ to: '*', text: 'reply' }))
  const { board } = await f.until((r) => !r.active)
  assert.equal(board.read[codex], 1)
  assert.deepEqual(
    board.messages.map((m) => m.text),
    ['start', 'change course', 'reply'],
  )
  assert.ok((await f.request('post', { text: 'stale', to: '*', revision })).error)
})
test('leaving the owner view aborts, preserves usage, ignores late text and keeps the message unread', async (t) => {
  const f = await setup(t)
  const remote = { provider: 'openrouter', model: 'vendor/model' }
  f.clients.discover = async () => [
    { id: 'openrouter', status: 'configured', models: [remote.model], verifiedModels: [remote.model] },
  ]
  let signal, release
  f.clients.invoke = async (req) => {
    signal = req.signal
    req.onCost?.(0.007)
    return new Promise((r) => {
      release = r
    })
  }
  await f.action('members', { members: [remote] })
  await f.action('post', { to: 'openrouter:vendor/model', text: 'hold' })
  await f.action('start', { calls: 3 })
  await f.until(() => !!signal)
  await f.request('leave', { owner: other })
  assert.equal(signal.aborted, false)
  await f.request('leave')
  assert.equal(signal.aborted, true)
  release('late text')
  await wait(50)
  const { board, active } = await f.request()
  assert.equal(active, false)
  assert.equal(board.messages.length, 1)
  assert.equal(board.read['openrouter:vendor/model'], undefined)
  assert.equal(board.run.status, 'stopped')
  assert.equal(board.run.spent, 0.007)
})
test('expired heartbeats, stale revisions and invalid routes never auto-dispatch', async (t) => {
  const f = await setup(t)
  const start = await f.action('members', { members: [a] })
  const revision = start.board.revision
  for (const props of [
    { action: 'members', members: [a, a] },
    { action: 'post', text: 'a', to: qwen },
    { action: 'post', text: 'x'.repeat(4001), to: '*' },
    { action: 'start', calls: 101 },
    { action: 'start', calls: 2, usd: 1 },
  ]) {
    assert.ok((await f.request(props.action, { revision, ...props })).error)
  }
  await f.action('start', { calls: 1 })
  f.advance(31000)
  await f.action('post', { to: '*', text: 'no approval' })
  await wait(50)
  assert.equal((await f.request()).active, false)
  assert.equal(f.calls.length, 0)
})
test('directed reply cannot change audience; manual deletion, clearing and late edits are scoped', async (t) => {
  const f = await setup(t)
  await f.action('members', { members: [a, b] })
  const { board } = await f.action('post', { text: 'private', to: codex })
  for (const to of ['*', qwen])
    assert.ok((await f.request('post', { text: 'quote', replyTo: 1, to, revision: board.revision })).error)
  await f.action('post', { to: codex, text: 'more', replyTo: 1 })
  await f.action('delete', { message: 1 })
  assert.equal((await f.request()).board.messages[0].replyTo, undefined)
  await f.action('clear')
  f.restart()
  const cleared = await f.request()
  assert.equal(cleared.board.messages.length, 0)
  assert.equal(cleared.board.members.length, 0)
  assert.ok(cleared.board.revision > board.revision)
})
test('second local service cannot replace a live consent, restart only permits a new explicit approval', async (t) => {
  const f = await setup(t)
  const separate = createBoardService({
    dataDir: f.dataDir,
    clients: f.clients,
    resolve: async () => 'a'.repeat(64),
    acquire: () => () => {},
  })
  t.after(() => separate.close())
  await f.action('members', { members: [a] })
  const res = await f.action('start', { calls: 1 })
  const body = { id: 'a', language: 'en', owner: other, revision: res.board.revision, calls: 1 }
  assert.ok((await separate.handle({ ...body, action: 'start' })).error)
  assert.ok((await separate.handle({ ...body, action: 'clear' })).error)
  const same = await f.request('read', { knownRevision: res.board.revision })
  assert.equal(same.unchanged, true)
  assert.equal(same.board, undefined)
  assert.equal(same.active, true)
  f.restart()
  const next = await separate.handle({ ...body, action: 'read' })
  assert.equal(next.active, false)
  assert.equal(next.board.run.status, 'interrupted')
  assert.equal((await separate.handle({ ...body, action: 'start' })).active, true)
})
test('real HTTP service accepts only authorized board sessions, ignores user-provided path or author', async (t) => {
  const { clients, dataDir } = await setup(t)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'Board Project ')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  await writeFile(join(root, 'example.txt'), 'PRIVATE')
  const app = createApp(clients, undefined, { dataDir })
  t.after(() => {
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const origin = 'http://127.0.0.1:' + app.address().port
  const post = (route, body, host = origin) =>
    fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-local-client': '1', origin: host },
      body: JSON.stringify({ owner, language: 'en', ...body }),
    })
  const folder = await (await post('workspace', { action: 'open', path: root })).json()
  assert.ok(folder.collaborationBoard)
  const req = {
    action: 'post',
    from: codex,
    to: '*',
    text: 'hello',
    revision: 0,
    projectKey: 'b'.repeat(64),
    id: folder.id,
  }
  assert.equal((await post('board', req, 'https://elsewhere.invalid')).status, 403)
  assert.ok((await (await post('board', { ...req, id: randomUUID() })).json()).error)
  const { board } = await (await post('board', req)).json()
  assert.equal(board.messages[0].from, 'user')
  const second = await (
    await post('workspace', { action: 'open', path: root, replace: true, id: folder.id })
  ).json()
  assert.ok((await (await post('board', { ...req, action: 'read' })).json()).error)
  const restored = await (await post('board', { action: 'read', id: second.id })).json()
  assert.equal(restored.board.messages[0].text, 'hello')
})
