import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnection } from '../pages/api.mjs'
import { libraryKey, readLibrary, resetLibrary, unlockLibrary } from '../pages/storage.mjs'

const key = 'local-test-passphrase'
const id = 'api:acdc3210fedcba98:publisher/test-model:free'
const setup = {
  mode: 'team',
  ids: ['deepseekWeb', id],
  limit: 4096,
  lead: 0,
  reviewer: 1,
  maxCalls: 8,
  maxTokens: 4000,
}
const task = {
  ...setup,
  lang: 'zh',
  prompt: '整理一次读书会',
  status: 'done',
  final: '下周见。',
  turns: [
    {
      id,
      index: 2,
      stage: 'member',
      reply: '邀请朋友。',
      prompt: 'Generated material',
      headers: { authorization: 'not saved' },
    },
  ],
  key: 'secret-metadata',
  board: 'not part of the record',
  endpoint: 'https://private.example/v1',
}

function browser(t) {
  const store = new Map()
  const controls = { read: true, write: true }
  const storage = {
    getItem(name) {
      if (!controls.read) throw Error('detail')
      return store.get(name) ?? null
    },
    setItem(name, data) {
      if (!controls.write) throw new DOMException('detail', 'QuotaExceededError')
      store.set(name, data)
    },
    removeItem(name) {
      store.delete(name)
    },
  }
  const locks = {
    request: async (name, fn) => {
      assert.equal(name, libraryKey)
      return fn()
    },
  }
  for (const [name, value] of Object.entries({ localStorage: storage, navigator: { locks } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    })
  }
  return { store, controls }
}

test('Pages library is opt-in and persists only an encrypted projection of the chosen setup and completed replies', async (t) => {
  const { store } = browser(t)
  assert.equal(readLibrary(), null)
  await assert.rejects(unlockLibrary('too short', null), /password/)
  assert.equal(store.size, 0)
  const session = await unlockLibrary(key, null)
  const first = readLibrary()
  await session.savePreset('周末小组', task)
  await session.saveTask(task)
  await session.saveTask(task)
  assert.equal(session.entries.length, 2)
  const last = readLibrary()
  assert.deepEqual([...store.keys()], [libraryKey])
  for (const field of [
    key,
    task.prompt,
    task.final,
    id,
    task.key,
    task.endpoint,
    task.board,
    '周末小组',
    'Generated material',
    'authorization',
  ]) {
    assert.ok(!last.includes(field))
  }
  assert.notEqual(first.split('.')[2], last.split('.')[2])
  session.lock()
  assert.deepEqual(session.entries, [])
  await assert.rejects(session.saveTask(task), /locked/)
  const next = await unlockLibrary(key, last)
  const [history, preset] = next.entries
  assert.equal(preset.name, '周末小组')
  assert.deepEqual(preset.setup, setup)
  assert.deepEqual(history.setup, { ...setup, prompt: task.prompt })
  assert.equal(history.final, task.final)
  assert.deepEqual(history.turns, [{ id, index: 2, stage: 'member', reply: '邀请朋友。' }])
  assert.doesNotMatch(
    JSON.stringify(next.entries),
    /Generated material|secret-metadata|authorization|not part|private.example/,
  )
  await next.remove(history.id)
  assert.deepEqual(next.entries, [preset])
  await next.clear('preset')
  assert.deepEqual((await unlockLibrary(key, readLibrary())).entries, [])
})

test('Pages rejects private material and incomplete tasks without persisting edits or raw error details', async (t) => {
  browser(t)
  const session = await unlockLibrary(key, null)
  const original = readLibrary()
  const connection = createConnection({
    kind: 'gateway',
    baseURL: 'https://gateway.example/v1',
    key: 'example-gateway-local',
    models: ['demo'],
  })
  t.after(() => connection.dispose())
  await assert.rejects(session.saveTask({ ...task, prompt: 'check example-gateway-local' }), {
    message: 'private',
  })
  await assert.rejects(session.saveTask({ ...task, status: 'active' }), /invalid/)
  await assert.rejects(session.saveTask({ ...task, turns: [{ ...task.turns[0], submit() {} }] }), /invalid/)
  await assert.rejects(session.savePreset('Wrong role', { ...setup, reviewer: 2 }), /invalid/)
  await assert.rejects(session.savePreset('Wrong budget', { ...setup, maxCalls: 0 }), /invalid/)
  await assert.rejects(
    session.savePreset('Wrong route', { ...setup, ids: [id, 'https://private.example/v1'] }),
    /private/,
  )
  await assert.rejects(session.saveTask({ ...task, prompt: 'x'.repeat(12001) }), /size/)
  for (const value of [
    'sk-' + 'secret-for-test'.repeat(3),
    'api_key=abc',
    'http://localhost:3000/',
    '/Users/example/private',
    'https://site.example/?code=example',
    'https://private.example/v1/chat/completions',
    'Authorization: Bearer something',
  ]) {
    await assert.rejects(session.savePreset(value, setup), { message: 'private' })
    await assert.rejects(session.saveTask({ ...task, prompt: value }), { message: 'private' })
    await assert.rejects(session.saveTask({ ...task, turns: [{ ...task.turns[0], reply: value }] }), {
      message: 'private',
    })
    await assert.rejects(session.saveTask({ ...task, final: value }), { message: 'private' })
  }
  assert.equal(readLibrary(), original)
  assert.deepEqual(session.entries, [])
})

test('Pages queue serializes concurrent completions, rejects unavailable storage and recovers from quota errors', async (t) => {
  const { controls } = browser(t)
  controls.read = false
  assert.throws(readLibrary, { message: 'storage' })
  controls.read = true
  const session = await unlockLibrary(key, null)
  await Promise.all([
    session.saveTask(task),
    session.saveTask({ ...task, prompt: '第二个任务' }),
    session.savePreset('Test', setup),
  ])
  assert.equal(session.entries.length, 3)
  const snapshot = readLibrary()
  controls.write = false
  await assert.rejects(session.clear('history'), { message: 'quota' })
  assert.equal(readLibrary(), snapshot)
  assert.equal(session.entries.length, 3)
  controls.write = true
  await session.clear('history')
  assert.deepEqual(
    session.entries.map((item) => item.kind),
    ['preset'],
  )
  const pending = session.saveTask(task)
  session.lock()
  await assert.rejects(pending, /locked/)
  assert.equal((await unlockLibrary(key, readLibrary())).entries.length, 1)
})

test('Pages stale windows cannot overwrite or reset changed data, and an unreadable library is never auto-cleared', async (t) => {
  const { store } = browser(t)
  const one = await unlockLibrary(key, null)
  const old = readLibrary()
  const two = await unlockLibrary(key, old)
  await one.saveTask(task)
  const updated = readLibrary()
  await assert.rejects(two.clear('history'), /stale/)
  await assert.rejects(resetLibrary(old), /stale/)
  await assert.rejects(unlockLibrary(key, old), /stale/)
  await assert.rejects(unlockLibrary(key + 'x', updated), /unlock/)
  assert.equal(readLibrary(), updated)
  store.set(libraryKey, updated.slice(0, -11))
  await assert.rejects(unlockLibrary(key, readLibrary()), /unlock/)
  assert.ok(readLibrary())
  await resetLibrary(readLibrary())
  assert.equal(readLibrary(), null)
  await assert.rejects(one.saveTask(task), /stale/)
})
