import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createBoardService } from '../server/board.mjs'

const codex = { provider: 'codex', model: '' }
const task = () => 'task:' + randomUUID()
function fixture(t, invoke) {
  let projectReads = 0
  const server = createBoardService({
    resolve() {
      projectReads++
      throw Error('No open workspace')
    },
    acquire: () => () => {},
    clients: {
      discover: async () => [{ id: 'codex', status: 'ready', models: [] }],
      invoke,
    },
    delayMs: 0,
  })
  const owner = randomUUID()
  const request = (id, action = 'read', revision, opts) =>
    server.handle({ id, owner, action, revision, language: 'en', ...opts })
  t.after(() => server.close())
  return { server, request, projects: () => projectReads }
}

test('a task can take notes without a project, model or disk and never shares them with another task', async (t) => {
  const { request, server, projects } = fixture(t)
  const id = task()
  assert.equal((await request(id)).board?.revision, 0)
  const post = { to: '*', text: 'Private to this task', requestId: randomUUID() }
  const [one, two] = await Promise.all([request(id, 'post', 0, post), request(id, 'post', 0, post)])
  assert.equal(one.board.revision, 1)
  assert.deepEqual(one.board, two.board)
  one.board.messages[0].text = 'Outside mutation'
  assert.equal((await request(id)).board.messages[0].text, post.text)
  assert.deepEqual((await request(task())).board.messages, [])
  assert.ok((await request('task:not-an-id')).error)
  assert.ok((await request('task:../' + randomUUID())).error)
  assert.equal(projects(), 0)
  assert.ok((await request(randomUUID())).error)
  assert.equal(projects(), 1)
  server.close()
  assert.equal((await fixture(t).request(id)).board.revision, 0)
})

test('task board model calls need separate approval and a closed board drops delayed replies', async (t) => {
  const id = task()
  const dispatch = Promise.withResolvers()
  const release = Promise.withResolvers()
  let calls = 0
  const { request } = fixture(t, async ({ prompt, signal }) => {
    calls++
    dispatch.resolve({ prompt, signal })
    await release.promise
    return JSON.stringify({ to: 'user', text: 'Too late' })
  })
  await request(id, 'members', 0, { members: [codex] })
  const local = await request(id, 'post', 1, { to: 'local', text: 'My private note' })
  assert.equal(local.board?.messages.length, 1)
  await request(id, 'pin', 2, { message: 1 })
  assert.ok((await request(id, 'post', 3, { to: '*', text: 'Disclosure', replyTo: 1 })).error)
  assert.ok((await request(id, 'start', 3, { calls: 1, once: true })).error)
  const posted = await request(id, 'post', 3, { to: 'codex:', text: 'Review only this answer.' })
  assert.equal(posted.board?.messages.length, 2)
  assert.equal(calls, 0)
  const approved = await request(id, 'start', 4, {
    connectionStamp: posted.connectionStamp,
    calls: 1,
    once: true,
  })
  assert.equal(approved.active, true)
  const { prompt, signal } = await dispatch.promise
  assert.ok(prompt.includes('Review only this answer.'))
  assert.ok(!prompt.includes('My private note'))
  assert.equal(calls, 1)
  await request(id, 'leave', undefined, { owner: randomUUID() })
  assert.equal(signal.aborted, false)
  await request(id, 'leave')
  assert.equal(signal.aborted, true)
  release.resolve()
  await wait(30)
  const final = await request(id)
  assert.equal(final.active, false)
  assert.equal(final.board.run.status, 'stopped')
  assert.equal(final.board.messages.length, 2)
  assert.equal(final.board.run.calls, 1)
})

test('temporary board totals span approvals, exclude private text and stay in this service only', async (t) => {
  const { request } = fixture(t, async () => '{"silent":true}')
  const id = task()
  let { board } = await request(id, 'members', 0, { members: [codex] })
  for (let batch = 1; batch <= 2; batch++) {
    const posted = await request(id, 'post', board.revision, { to: 'codex:', text: 'Fixture note' })
    let state = await request(id, 'start', posted.board.revision, {
      connectionStamp: posted.connectionStamp,
      calls: 1,
      once: true,
    })
    for (let n = 0; state.active && n < 100; n++) {
      await wait(10)
      state = await request(id)
    }
    assert.equal(state.active, false)
    board = state.board
    assert.equal(board.run.calls, 1)
    assert.deepEqual(board.totals, {
      calls: batch,
      silent: batch,
      unknown: batch,
      batches: batch,
      spent: 0,
      reserved: 0,
    })
  }
  assert.equal((await fixture(t).request(id)).board.totals, undefined)
  assert.equal((await request(task())).board.totals, undefined)
  assert.equal((await request(id, 'clear', board.revision)).board.totals, undefined)
})

test('the temporary board pool bounds memory without evicting a live approval', async (t) => {
  const { request } = fixture(t)
  const id = task()
  const before = await request(id, 'members', 0, { members: [codex] })
  assert.equal(before.board?.revision, 1)
  const live = await request(id, 'start', 1, { connectionStamp: before.connectionStamp, calls: 1 })
  assert.equal(live.active, true)
  const first = task()
  await request(first, 'post', 0, { to: '*', text: 'oldest' })
  for (let i = 0; i < 24; i++) {
    const current = await request(task(), 'post', 0, { to: '*', text: 'another' })
    assert.equal(current.board.revision, 1)
  }
  assert.equal((await request(first)).board.revision, 0)
  assert.equal((await request(id)).active, true)
  assert.equal((await request(id, 'stop')).active, false)
})
