import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkspace } from '../server/workspace.mjs'
import { pruneSnapshots } from '../server/workspace-snapshots.mjs'

const original = 'original message\r\n'
const prior = 'first edit\n'
const file = '绘图 程序.mjs'
const added = 'secondary.mjs'
const edit = [
  { path: file, content: prior },
  { path: added, content: 'new file' },
]
const spec = { prompt: 'fix', model: 'verified', paths: [file], mode: 'auto' }

async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'concentus-snap-')))
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 4 }))
  const root = join(base, 'project'),
    data = join(base, 'account')
  await mkdir(root)
  const source = join(root, file)
  await writeFile(source, original)
  const invoke = t.mock.fn(async () => JSON.stringify({ summary: 'update', files: edit }))
  const clients = {
    discover: async () => [{ id: 'codex', status: 'ready', verifiedModels: ['verified'] }],
    invoke,
  }
  async function launch(dir = data) {
    const ws = createWorkspace(clients, undefined, dir)
    t.after(() => ws.close())
    let id
    const call = (action, body = {}) =>
      ws.handle({ action, language: 'en', id, ...body }, new AbortController().signal)
    const session = await call('open', { path: root })
    id = session.id
    return { ws, call, session }
  }
  return { root, source, data, invoke, launch, ...(await launch()) }
}

test('snapshots persist after a restart, keep disk copies private, and protect conflicting changes as a batch', async (t) => {
  const { call, ws, data, root, source, session, launch } = await fixture(t)
  const { token } = await call('run', spec)
  assert.ok(token)
  const { entries } = await call('snapshots')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].kind, 'auto')
  const snapshot = entries[0].id
  const bytes = await readFile(join(data, 'workspace-snapshots', session.projectKey, snapshot))
  for (const text of [original, prior, file, added]) assert.equal(bytes.includes(text), false)
  assert.deepEqual((await readdir(root)).sort(), [added, file].sort())
  ws.close()
  const { call: again } = await launch()
  assert.deepEqual((await again('snapshots')).entries, entries)
  const diff = async () => (await again('snapshot-diff', { snapshot })).changes
  assert.deepEqual(
    (await diff()).map((c) => c.state),
    ['ready', 'ready'],
  )
  const restore = (paths, confirm = true) => again('snapshot-restore', { snapshot, paths, confirm })
  await assert.rejects(restore([file], false))
  await assert.rejects(restore(['other.mjs']))
  await assert.rejects(restore([added, added]))
  await writeFile(source, 'external')
  await assert.rejects(restore([file, added]))
  assert.equal(await readFile(source, 'utf8'), 'external')
  assert.equal(await readFile(join(root, added), 'utf8'), 'new file')
  assert.deepEqual(
    (await diff()).map((c) => c.state),
    ['conflict', 'ready'],
  )
  await restore([added])
  await assert.rejects(readFile(join(root, added)), { code: 'ENOENT' })
  const reverse = (await again('snapshots')).entries[0]
  assert.equal(reverse.kind, 'restore')
  assert.deepEqual(
    (await diff()).map((c) => c.state),
    ['conflict', 'unchanged'],
  )
  await again('snapshot-restore', { snapshot: reverse.id, paths: [added], confirm: true })
  assert.equal(await readFile(join(root, added), 'utf8'), 'new file')
  await assert.rejects(again('snapshot-delete', { snapshot }))
  await again('snapshot-delete', { snapshot, confirm: true })
  await assert.rejects(diff())
  assert.equal(await readFile(source, 'utf8'), 'external')
})

test('a damaged backup can be removed but cannot be restored, and a missing file needs explicit consent', async (t) => {
  const { call, source, invoke, session, data } = await fixture(t)
  invoke.mock.mockImplementation(async () =>
    JSON.stringify({ summary: 'remove', files: [{ path: file, content: null }] }),
  )
  const { token } = await call('run', spec)
  await call('apply', { token })
  await assert.rejects(readFile(source), { code: 'ENOENT' })
  const { id: snapshot } = (await call('snapshots')).entries[0]
  const restore = () => call('snapshot-restore', { snapshot, paths: [file], confirm: true })
  await restore()
  assert.equal(await readFile(source, 'utf8'), original)
  await writeFile(join(data, 'workspace-snapshots', session.projectKey, snapshot), 'invalid snapshot')
  const entries = (await call('snapshots')).entries
  assert.equal(entries.find((e) => e.id === snapshot).unreadable, true)
  await assert.rejects(restore())
  await call('snapshot-delete', { snapshot, confirm: true })
  assert.equal(await readFile(source, 'utf8'), original)
})

test('pre-write backup failure blocks edits, and replacing a folder cannot inherit its snapshots', async (t) => {
  const { call, data, source, root, launch, session } = await fixture(t)
  await mkdir(data)
  await writeFile(join(data, 'workspace-snapshots'), 'not a folder')
  await assert.rejects(call('run', spec))
  assert.equal(await readFile(source, 'utf8'), original)
  await rm(join(data, 'workspace-snapshots'))
  await call('run', spec)
  const [entry] = (await call('snapshots')).entries
  await rename(root, root + '-old')
  await mkdir(root)
  await writeFile(source, prior)
  const other = await launch()
  assert.notEqual(other.session.projectKey, session.projectKey)
  assert.deepEqual((await other.call('snapshots')).entries, [])
  await assert.rejects(other.call('snapshot-diff', { snapshot: entry.id }))
  await assert.rejects(call('snapshot-diff', { snapshot: entry.id }))
  const overlap = await launch(join(root, 'data'))
  await assert.rejects(overlap.call('run', spec))
  assert.equal(await readFile(source, 'utf8'), prior)
  assert.deepEqual(await readdir(root), [file])
})

test('automatic edits, manual writes, undo, expiry and a twenty-batch cap share one project history', async (t) => {
  const { call, root, invoke } = await fixture(t)
  let n = 0
  invoke.mock.mockImplementation(async () =>
    JSON.stringify({ summary: 'edit', files: [{ path: file, content: 'v' + ++n }] }),
  )
  const { token } = await call('run', { ...spec, mode: 'review' })
  assert.equal((await call('snapshots')).entries.length, 0)
  await call('apply', { token })
  await call('undo', { token })
  assert.equal(await readFile(join(root, file), 'utf8'), original)
  assert.deepEqual(
    (await call('snapshots')).entries.map((e) => e.kind),
    ['undo', 'apply'],
  )
  for (let i = 0; i < 21; i++) await call('run', spec)
  const { entries, days, limit } = await call('snapshots')
  assert.equal(entries.length, 20)
  assert.equal(limit, 20)
  assert.equal(days, 30)
  const last = entries[0].id
  assert.equal((await call('snapshot-diff', { snapshot: last })).changes[0].after, 'v21')
  const future = Date.now() + 31 * 86400000
  t.mock.method(Date, 'now', () => future)
  const { id } = await call('open', { path: root })
  assert.deepEqual((await call('snapshots', { id })).entries, [])
  await assert.rejects(call('snapshot-diff', { snapshot: last, id }))
})

test('snapshot cleanup retires only old owned temporary files, preserving recent writes and unrelated files', async (t) => {
  const { data, session } = await fixture(t)
  const dir = join(data, 'workspace-snapshots', session.projectKey)
  await mkdir(dir, { recursive: true })
  const old = Date.now() - 40 * 86400000
  const expired = old + '-' + randomUUID() + '.backup'
  const recent = Date.now() + '-' + randomUUID() + '.backup.tmp'
  const writing = old + '-' + randomUUID() + '.backup.tmp'
  const unrelated = old + '-' + 'a'.repeat(36) + '.backup.tmp'
  for (const file of [expired, expired + '.tmp', recent, writing, unrelated]) {
    const path = join(dir, file)
    await writeFile(path, 'fixture')
    if (file !== writing) await utimes(path, old / 1000, old / 1000)
  }
  const summary = await pruneSnapshots(data)
  assert.equal(summary.temporaryRemoved, 1)
  assert.deepEqual((await readdir(dir)).sort(), [recent, writing, unrelated].sort())
  assert.equal((await pruneSnapshots(data)).temporaryRemoved, 0)
})

test('automatic mode always requires review to clear a populated file', async (t) => {
  const { call, invoke, source } = await fixture(t)
  for (const content of ['', '  \r\n', null]) {
    invoke.mock.mockImplementation(async () =>
      JSON.stringify({ summary: 'clear', files: [{ path: file, content }] }),
    )
    const { status, token } = await call('run', spec)
    assert.equal(status, 'pending')
    assert.equal(await readFile(source, 'utf8'), original)
    await call('discard', { token })
  }
  assert.deepEqual((await call('snapshots')).entries, [])
})

test('undo and persisted snapshots recreate a deleted script with its original executable mode', async (t) => {
  const { root, invoke, call, ws, launch } = await fixture(t)
  const path = 'run.sh'
  const full = join(root, path)
  const body = '#!/bin/sh\necho ok\n'
  await writeFile(full, body)
  if (process.platform !== 'win32') await chmod(full, 0o755)
  const orig = (await stat(full)).mode & 0o777
  if (process.platform !== 'win32') assert.equal(orig, 0o755)
  invoke.mock.mockImplementation(async () =>
    JSON.stringify({ summary: 'remove', files: [{ path, content: null }] }),
  )
  const remove = async () => {
    const { token } = await call('run', { ...spec, paths: [path] })
    await call('apply', { token })
    await assert.rejects(stat(full), { code: 'ENOENT' })
    return token
  }
  async function restored() {
    assert.equal(await readFile(full, 'utf8'), body)
    assert.equal((await stat(full)).mode & 0o777, orig)
  }
  await call('undo', { token: await remove() })
  await restored()
  await remove()
  ws.close()
  const { call: reopen } = await launch()
  const snapshot = (await reopen('snapshots')).entries[0].id
  await reopen('snapshot-restore', { snapshot, paths: [path], confirm: true })
  await restored()
})

test('a completed read-only response can be recovered from its receipt without a pending edit', async (t) => {
  const { call, invoke, source } = await fixture(t)
  invoke.mock.mockImplementation(async () => 'No changes needed.')
  const plan = {
    prompt: 'review',
    mode: 'read',
    paths: [file],
    steps: [{ provider: 'codex', model: 'verified' }],
    context: { mode: 'smart' },
  }
  const { stamp } = await call('preview', plan)
  const requestId = randomUUID()
  await call('develop-v2', { ...plan, stamp, requestId })
  const { result } = await call('recover', { receiptId: requestId })
  assert.equal(result.status, 'answered')
  assert.equal(result.summary, 'No changes needed.')
  assert.equal(invoke.mock.callCount(), 1)
  assert.equal(await readFile(source, 'utf8'), original)
})

test('receipt lookup restores review and undo credentials without executing the request twice', async (t) => {
  const { call, invoke, source, root } = await fixture(t)
  const planned = {
    prompt: 'fix',
    mode: 'review',
    speed: 'balanced',
    paths: [file],
    context: { mode: 'smart' },
    steps: [{ provider: 'codex', model: 'verified' }],
  }
  const { stamp } = await call('preview', planned)
  const requestId = randomUUID()
  const result = await call('develop-v2', { ...planned, requestId, stamp })
  const receipt = () => call('receipt', { requestId })
  assert.equal((await receipt()).result.token, result.token)
  await assert.rejects(call('develop-v2', { ...planned, requestId, stamp }))
  assert.equal(invoke.mock.callCount(), 1)
  assert.equal((await call('recover', { receiptId: requestId })).result.token, result.token)
  const other = await call('open', { path: root })
  assert.equal((await call('receipt', { id: other.id, requestId })).status, 'unknown')
  const write = randomUUID()
  await call('apply', { token: result.token, requestId: write })
  assert.equal((await call('receipt', { requestId: write })).result.ok, true)
  const back = await call('recover', { receiptId: write })
  assert.equal(back.result.status, 'applied')
  await assert.rejects(call('apply', { token: result.token, requestId: write }))
  await call('undo', { token: back.result.token })
  assert.equal(await readFile(source, 'utf8'), original)
})
