import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import io from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createBoardStore } from '../server/board-store.mjs'

const key = 'a'.repeat(64)
const other = 'b'.repeat(64)
const schema = {
  initial: () => ({ revision: 0, cards: [] }),
  validate(board) {
    if (!Array.isArray(board.cards) || !board.cards.every((card) => typeof card === 'string'))
      throw Error('Invalid local data')
  },
}
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'board-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const base = join(root, 'project-boards')
  const dir = join(base, key)
  return { root, base, dir, file: join(dir, 'board.json'), store: createBoardStore(root, schema) }
}
const invalid = { code: 'storage' }
const conflict = { code: 'conflict' }

async function independentStores(root, count) {
  // Separate module instances cannot share the service's in-memory queue.
  return Promise.all(
    Array.from({ length: count }, async (_, i) => {
      const instance = await import('../server/board-store.mjs?instance=' + i)
      return instance.createBoardStore(root, schema)
    }),
  )
}

test('projects persist privately across reopen, including manual reset without revision reuse', async (t) => {
  const { root, base, dir, file, store } = await setup(t)
  assert.deepEqual(await store.read(key), schema.initial())
  const next = await store.change(key, 0, (draft) => draft.cards.push('中文 😀'))
  next.cards.length = 0
  const reopened = createBoardStore(root, schema)
  assert.deepEqual(await reopened.read(key), { revision: 1, cards: ['中文 😀'] })
  assert.deepEqual(await reopened.read(other), schema.initial())
  await reopened.change(key, 1, (draft) => {
    draft.cards = []
  })
  assert.deepEqual(await store.read(key), { revision: 2, cards: [] })
  await assert.rejects(
    store.change(key, 0, () => {}),
    conflict,
  )
  assert.deepEqual(await readdir(dir), ['board.json'])
  if (process.platform !== 'win32')
    for (const path of [base, dir, file]) assert.equal((await lstat(path)).mode & 0o077, 0)
})

test('independent writers admit one change per revision and release every lock', async (t) => {
  const { root, dir, store } = await setup(t)
  const instances = await independentStores(root, 8)
  for (let revision = 0; revision < 3; revision++) {
    const changes = await Promise.allSettled(
      instances.map((item, i) => item.change(key, revision, (draft) => draft.cards.push(String(i)))),
    )
    const winners = changes.filter((r) => r.status === 'fulfilled')
    assert.equal(winners.length, 1)
    for (const r of changes) if (r.status === 'rejected') assert.equal(r.reason.code, 'conflict')
    assert.deepEqual(await store.read(key), winners[0].value)
    assert.equal(winners[0].value.cards.length, revision + 1)
    assert.deepEqual(await readdir(dir), ['board.json'])
  }
})

test('concurrent polling readers only see complete revisions during replacement', async (t) => {
  const { root, store } = await setup(t)
  const others = await independentStores(root, 2)
  await Promise.all([
    (async () => {
      for (let i = 0; i < 6; i++) await store.change(key, i, (draft) => draft.cards.push('post'))
    })(),
    ...[store, ...others].map(async (reader) => {
      for (let i = 0; i < 18; i++) {
        const value = await reader.read(key)
        assert.equal(value.revision, value.cards.length)
      }
    }),
  ])
  assert.equal((await store.read(key)).revision, 6)
})

test('polling retries a path replaced twice during open, but never reads unverified snapshots', async (t) => {
  const { store } = await setup(t)
  const published = await store.change(key, 0, (draft) => draft.cards.push('kept'))
  // Force the same observed identities as stat(A), open(B), stat(C).
  // Keep real file handles and the real payload. No timing assumptions.
  const original = io.lstat
  let checks = 0
  let stableAfter = 2
  const stat = t.mock.method(io, 'lstat', async (path, ...args) => {
    const info = await original(path, ...args)
    if (path.endsWith('board.json') && ++checks <= stableAfter) info.ino = -checks
    return info
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await store.read(key), published)
    assert.ok(checks >= 3)
    stableAfter = Infinity
    checks = 0
    await assert.rejects(store.read(key), invalid)
    assert.ok(checks > 1 && checks <= 10)
    checks = 0
    await assert.rejects(
      store.change(key, 1, () => assert.fail('must not mutate')),
      invalid,
    )
    assert.ok(checks <= 2)
  } finally {
    stat.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(await store.read(key), published)
})

test('a disappearing board after a valid stat must never be reset to an empty board', async (t) => {
  const { store } = await setup(t)
  const state = await store.change(key, 0, (draft) => draft.cards.push('one'))
  const original = io.open
  let opens = 0
  const missing = () => Object.assign(Error('moved'), { code: 'ENOENT' })
  const opened = t.mock.method(io, 'open', async (path, ...args) => {
    if (path.endsWith('board.json') && ++opens === 1) throw missing()
    return original(path, ...args)
  })
  const originalStat = io.lstat
  let gone = false
  const stat = t.mock.method(io, 'lstat', async (path, ...args) => {
    if (gone && opens > 0 && path.endsWith('board.json')) throw missing()
    return originalStat(path, ...args)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await store.read(key), state)
    assert.equal(opens, 2)
    opens = 0
    gone = true
    await assert.rejects(store.read(key), invalid)
  } finally {
    opened.mock.restore()
    stat.mock.restore()
    syncBuiltinESMExports()
  }
})

test('the whole 500-message board fits even with full-length multilingual text', async (t) => {
  const { root, store } = await setup(t)
  const text = '和声'.repeat(2000)
  await store.change(key, 0, (board) => {
    board.cards = Array(500).fill(text)
  })
  const saved = await createBoardStore(root, schema).read(key)
  assert.equal(saved.cards.length, 500)
  assert.equal(saved.cards[499], text)
})

test('bad writes and failed callbacks leave the old board intact and never wedge the writer', async (t) => {
  const { dir, store } = await setup(t)
  await store.change(key, 0, (draft) => draft.cards.push('saved'))
  const error = new Error('cancelled')
  await assert.rejects(
    store.change(key, 1, () => {
      throw error
    }),
    (e) => e === error,
  )
  await assert.rejects(
    store.change(key, 1, async (d) => {
      d.cards.push('late')
    }),
    invalid,
  )
  await assert.rejects(
    store.change(key, 1, (d) => d.cards.push(null)),
    invalid,
  )
  await assert.rejects(
    store.change(key, 1, (d) => d.cards.push('字'.repeat(6 * 1024 * 1024))),
    invalid,
  )
  assert.deepEqual(await readdir(dir), ['board.json'])
  assert.deepEqual(await store.read(key), { revision: 1, cards: ['saved'] })
  assert.equal((await store.change(key, 1, (d) => d.cards.push('ok'))).revision, 2)
})

test('corruption, invalid UTF-8, bad revisions and oversized files cannot be overwritten', async (t) => {
  const { store, file } = await setup(t)
  await store.change(key, 0, (draft) => draft.cards.push('saved'))
  const malformed = Buffer.from('{"revision":1,"cards":["!"]}')
  malformed[malformed.indexOf('!')] = 255
  for (const contents of [
    Buffer.from('{'),
    malformed,
    Buffer.from('{"revision":1}'),
    Buffer.from('{"revision":0,"cards":[]}'),
    Buffer.alloc(16 * 1024 * 1024 + 1),
  ]) {
    await writeFile(file, contents)
    await assert.rejects(store.read(key), invalid)
    await assert.rejects(
      store.change(key, 1, () => {}),
      invalid,
    )
    assert.ok((await readFile(file)).equals(contents))
  }
})

test('empty storage roots and malformed project identifiers cannot fall back to another directory', async (t) => {
  const { root, store } = await setup(t)
  for (const path of [undefined, null, '', './data'])
    await assert.rejects(createBoardStore(path, schema).read(key), invalid)
  for (const id of [key.toUpperCase(), key + '\n', '012', '../' + key, [key]]) {
    await assert.rejects(store.read(id), invalid)
    await assert.rejects(
      store.change(id, 0, () => {}),
      invalid,
    )
  }
  assert.deepEqual(await readdir(root), [])
})

test('linked storage directories fail closed', async (t) => {
  const { root, base, store } = await setup(t)
  const outside = join(root, 'unrelated')
  await mkdir(outside)
  try {
    await symlink(outside, base, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'ENOTSUP')
      return t.skip('Host does not allow creating this link')
    throw error
  }
  await assert.rejects(
    store.change(key, 0, () => {}),
    invalid,
  )
  assert.deepEqual(await readdir(outside), [])
})

test('external edits during a mutation are preserved even if malformed', async (t) => {
  const { file, dir, store } = await setup(t)
  await store.change(key, 0, (d) => d.cards.push('base'))
  await assert.rejects(
    store.change(key, 1, (draft) => {
      writeFileSync(file, '{')
      draft.cards.push('would overwrite')
    }),
    invalid,
  )
  assert.equal(await readFile(file, 'utf8'), '{')
  assert.deepEqual(await readdir(dir), ['board.json'])
})

test('linked files cannot be opened, modified or replaced', async (t) => {
  const { root, dir, file, store } = await setup(t)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const target = join(root, 'file')
  await writeFile(target, '{"revision":1,"cards":[]}', { mode: 0o600 })
  try {
    await link(target, file)
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'ENOTSUP')
      return t.skip('Host does not allow creating this link')
    throw error
  }
  await assert.rejects(store.read(key), invalid)
  await assert.rejects(
    store.change(key, 1, () => {}),
    invalid,
  )
  if (process.platform !== 'win32') {
    await rm(file)
    await symlink(target, file)
    await assert.rejects(
      store.change(key, 1, () => {}),
      invalid,
    )
  }
  assert.equal(await readFile(target, 'utf8'), '{"revision":1,"cards":[]}')
})

test('a dead writer leaves the old revision readable and its partial file is never published', async (t) => {
  const { store, dir } = await setup(t)
  await store.change(key, 0, (d) => d.cards.push('old'))
  const lock = join(dir, 'lock')
  const owner = '2147483647-' + 'a'.repeat(32)
  const claim = join(dir, '.' + owner)
  await mkdir(claim, { mode: 0o700 })
  await writeFile(join(claim, owner), '')
  await mkdir(lock, { mode: 0o700 })
  await writeFile(join(lock, owner), '')
  await writeFile(join(lock, owner + '.tmp'), 'incomplete')
  assert.deepEqual((await store.read(key)).cards, ['old'])
  const next = await store.change(key, 1, (d) => d.cards.push('new'))
  assert.deepEqual(next.cards, ['old', 'new'])
  assert.deepEqual(await readdir(dir), ['board.json'])
})

test('competing recovery attempts cannot steal an active owner or erase another commit', async (t) => {
  const { store, dir, root } = await setup(t)
  await store.change(key, 0, (d) => d.cards.push('initial'))
  const lock = join(dir, 'lock')
  await mkdir(lock, { mode: 0o700 })
  const dead = '2147483647-' + 'f'.repeat(32)
  await writeFile(join(lock, dead), '')
  const contenders = await independentStores(root, 5)
  const writes = contenders.map((item, i) => item.change(key, 1, (d) => d.cards.push(String(i))))
  const settled = await Promise.allSettled(writes)
  const committed = settled.filter((r) => r.status === 'fulfilled')
  assert.equal(committed.length, 1)
  for (const result of settled) if (result.status === 'rejected') assert.equal(result.reason.code, 'conflict')
  assert.deepEqual(await store.read(key), committed[0].value)
  assert.deepEqual(await readdir(dir), ['board.json'])
})
