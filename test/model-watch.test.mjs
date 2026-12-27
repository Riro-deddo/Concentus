import assert from 'node:assert/strict'
import test from 'node:test'
import { createModelWatch } from '../server/model-watch.mjs'

function cli(status) {
  return { id: 'codex', status, models: [], accountModels: status === 'ready' ? ['example'] : [] }
}
function ollama(...models) {
  return { id: 'ollama', status: models.length ? 'ready' : 'installed', models }
}

test('first read probes both sources and later reads detect installs, logout and local model changes', async (t) => {
  let time = 0
  let status = 'missing'
  let local = ollama()
  const probeClients = t.mock.fn(async () => [cli(status)])
  const probeOllama = t.mock.fn(async () => local)
  const watch = createModelWatch({ probeClients, probeOllama, now: () => time })
  assert.equal(probeClients.mock.callCount(), 0)
  assert.deepEqual(await watch.read(), [cli('missing'), ollama()])
  status = 'ready'
  local = ollama('local:7b')
  time = 4499
  assert.deepEqual(await watch.read(), [cli('missing'), ollama()])
  time = 4500
  assert.deepEqual(await watch.read(), [cli('missing'), local])
  time = 19_999
  assert.deepEqual(await watch.read(), [cli('missing'), local])
  time = 20_000
  assert.deepEqual(await watch.read(), [cli('ready'), local])
  assert.equal(probeClients.mock.callCount(), 2)
  assert.equal(probeOllama.mock.callCount(), 3)
  status = 'login'
  local = ollama()
  time = 40_000
  assert.deepEqual(await watch.read(), [cli('login'), ollama()])
  status = 'missing'
  time = 60_000
  assert.deepEqual(await watch.read(), [cli('missing'), ollama()])
})

test('manual checks bypass both clocks, share in-flight work and return isolated snapshots', async (t) => {
  let status = 'ready'
  const probeClients = t.mock.fn(async () => [cli(status)])
  const probeOllama = t.mock.fn(async () => ollama('local:7b'))
  const watch = createModelWatch({ probeClients, probeOllama, now: () => 100 })
  const [a, b] = await Promise.all([watch.read(), watch.read()])
  a[0].accountModels.length = 0
  a[1].models.push('other')
  assert.deepEqual(b, [cli('ready'), ollama('local:7b')])
  assert.deepEqual(await watch.read(), b)
  status = 'login'
  const result = await Promise.all([watch.read(true), watch.read(), watch.read(true)])
  for (const rows of result) assert.deepEqual(rows, [cli('login'), ollama('local:7b')])
  assert.deepEqual(
    probeClients.mock.calls.map((c) => c.arguments),
    [[false], [true]],
  )
  assert.equal(probeOllama.mock.callCount(), 2)
})

test('a manual refresh during a local poll still checks CLI authorization', async (t) => {
  let time = 0
  const wait = Promise.withResolvers()
  const probeClients = t.mock.fn(async (force) => [cli(force ? 'login' : 'ready')])
  const probeOllama = t.mock.fn(async () => (time ? wait.promise : ollama()))
  const watch = createModelWatch({ probeClients, probeOllama, now: () => time })
  await watch.read()
  time = 5000
  const poll = watch.read()
  const manual = watch.read(true)
  wait.resolve(ollama('new'))
  for (const rows of await Promise.all([poll, manual])) assert.deepEqual(rows, [cli('login'), ollama('new')])
  assert.equal(probeOllama.mock.callCount(), 2)
  assert.equal(probeClients.mock.callCount(), 2)
})

test('failed or malformed probes clear stale permissions independently and can recover', async () => {
  let time = 0
  const watch = createModelWatch({
    now: () => time,
    probeClients() {
      if (time === 20_000) throw Error('unavailable')
      if (time === 40_000) return null
      return [cli('ready')]
    },
    async probeOllama() {
      if (time === 5000) throw Error('offline')
      if (time === 40_000) return {}
      return ollama('local')
    },
  })
  assert.deepEqual(await watch.read(), [cli('ready'), ollama('local')])
  time = 5000
  assert.deepEqual(await watch.read(), [cli('ready')])
  time = 20_000
  assert.deepEqual(await watch.read(), [ollama('local')])
  time = 40_000
  assert.deepEqual(await watch.read(), [])
  time = 60_000
  assert.deepEqual(await watch.read(), [cli('ready'), ollama('local')])
})

test('a targeted refresh waits for the poll and keeps other permissions and their schedule', async (t) => {
  let time = 0
  const wait = Promise.withResolvers()
  const other = { id: 'agy', status: 'ready', models: ['example'] }
  const probeClients = t.mock.fn(async (_force, _report, _manual, only) => {
    if (!only) return wait.promise
    if (time === 11_000) throw Error('unavailable')
    return [cli('login')]
  })
  const probeOllama = t.mock.fn(async () => ollama('local'))
  const watch = createModelWatch({ probeClients, probeOllama, now: () => time })
  const initial = watch.read()
  time = 10_000
  const targeted = watch.read(true, undefined, true, 'codex')
  wait.resolve([cli('ready'), other])
  await initial
  assert.deepEqual(await targeted, [cli('login'), other, ollama('local')])
  assert.deepEqual(probeClients.mock.calls[1].arguments, [true, undefined, true, 'codex'])
  assert.equal(probeOllama.mock.callCount(), 1)
  time = 11_000
  await assert.rejects(watch.read(true, undefined, true, 'codex'), /Client check failed/)
  assert.deepEqual(await watch.read(), [other, ollama('local')])
  time = 20_000
  assert.deepEqual(await watch.read(), [cli('ready'), other, ollama('local')])
  assert.equal(probeClients.mock.callCount(), 4)
})

test('failure markers survive cached reads, can be repaired individually, and Ollama never probes CLI', async () => {
  let fail = false
  let time = 100
  const probes = []
  const watch = createModelWatch({
    now: () => time,
    probeClients: async (_force, _report, _manual, only) => {
      probes.push(only ?? 'clients')
      if (fail) throw Error('local scan unavailable')
      const rows = [cli('ready'), { ...cli('ready'), id: 'agy' }]
      return only ? rows.filter((row) => row.id === only) : rows
    },
    probeOllama: async () => {
      probes.push('ollama')
      return ollama('qwen')
    },
  })
  await watch.read()
  assert.equal(watch.lastFull(), 100)
  time = 200
  await watch.read(true, undefined, true, 'ollama')
  assert.deepEqual(watch.checked(), { codex: 100, agy: 100, ollama: 200 })
  assert.deepEqual(probes.splice(0), ['clients', 'ollama', 'ollama'])
  fail = true
  assert.deepEqual(await watch.read(true), [ollama('qwen')])
  assert.deepEqual(await watch.read(), [ollama('qwen')])
  assert.deepEqual(watch.failures().sort(), ['agy', 'codex'])
  fail = false
  time = 300
  await watch.read(true, undefined, true, 'agy')
  assert.equal(watch.lastFull(), 100)
  assert.deepEqual(watch.checked(), { codex: 100, agy: 300, ollama: 200 })
  assert.deepEqual(watch.failures(), ['codex'])
  await watch.read(true, undefined, true, 'codex')
  assert.deepEqual(watch.failures(), [])
  assert.deepEqual(probes, ['clients', 'ollama', 'agy', 'codex'])
})

test('shutdown discards pending results and does not start new probes', async (t) => {
  const wait = Promise.withResolvers()
  const probeClients = t.mock.fn(() => wait.promise)
  const probeOllama = t.mock.fn(async () => ollama('local'))
  const watch = createModelWatch({ probeClients, probeOllama })
  const reading = watch.read()
  await Promise.resolve()
  watch.close()
  wait.resolve([cli('ready')])
  assert.deepEqual(await reading, [])
  assert.deepEqual(await watch.read(true), [])
  assert.equal(probeClients.mock.callCount(), 1)
  assert.equal(probeOllama.mock.callCount(), 1)
})
