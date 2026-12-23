import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { createApp } from '../server/http.mjs'
import { createClientSetup, installClient, downloadFile, packagePlan } from '../server/client-setup.mjs'

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'Concentus Setup '))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
const missing = (id = 'agy') => ({
  id,
  models: [],
  status: 'missing',
  desktopInstalled: true,
  cliInstalled: false,
})
async function api(t, list, options = {}) {
  const setup = createClientSetup({ platform: 'win32-x64', ...options })
  const app = createApp({ discover: async (force) => structuredClone(await list(force)) }, undefined, {
    setup,
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  })
  const base = 'http://127.0.0.1:' + app.address().port
  const headers = { 'X-Local-Client': '1', Origin: base, 'Content-Type': 'application/json' }
  async function state() {
    return (await (await fetch(base + '/api/clients', { headers })).json()).clients[0]
  }
  async function poll(status) {
    for (let i = 0; i < 160; i++) {
      const c = await state()
      if (c.setupStatus === status) return c
      await pause(10)
    }
    assert.fail('state did not become ' + status)
  }
  return {
    state,
    poll,
    setup,
    post: (data, extra = {}) =>
      fetch(base + '/api/clients/setup', {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify(data),
      }),
  }
}
const install = { provider: 'agy', action: 'install' }
test('desktop only → install → fresh CLI login without a service restart; one request at a time', async (t) => {
  let row = missing(),
    done = false
  const gate = Promise.withResolvers()
  const invoked = t.mock.fn(async (id, { progress }) => {
    assert.equal(id, 'agy')
    progress(35)
    await gate.promise
    done = true
  })
  const { post, state, poll } = await api(
    t,
    (force) => {
      if (force && done) row = { ...row, cliInstalled: true, status: 'login' }
      return [row]
    },
    { install: invoked },
  )
  assert.equal((await state()).setupAction, 'install')
  assert.equal((await post(install)).status, 200)
  const now = await poll('installing')
  assert.equal(now.setupPercent, 35)
  assert.equal((await post(install)).status, 409)
  gate.resolve()
  const ready = await poll('complete')
  assert.equal(ready.status, 'login')
  assert.equal(ready.setupAction, undefined)
  assert.equal((await post(install)).status, 409)
  assert.equal(invoked.mock.callCount(), 1)
})
test('installation finishing during an older scan triggers another fresh check', async (t) => {
  let row = missing(),
    scans = 0
  const { post, poll } = await api(
    t,
    () => {
      if (++scans > 2) row = { ...row, cliInstalled: true, status: 'login' }
      return [row]
    },
    { install: async () => {} },
  )
  assert.equal((await post(install)).status, 200)
  assert.equal((await poll('complete')).status, 'login')
})
test('the setup API rejects outside origins, unknown commands, path overrides and offline installs', async (t) => {
  const no = t.mock.fn()
  const { post } = await api(t, () => [missing()], { install: no })
  assert.equal((await post(install, { Origin: 'https://example.org' })).status, 403)
  for (const body of [
    null,
    {},
    { ...install, url: 'https://example.com' },
    { ...install, provider: 'toString' },
    { ...install, provider: '../agy' },
    { ...install, action: 'run' },
    { provider: ['agy'], action: 'install' },
    { ...install, provider: 'openrouter' },
  ]) {
    assert.equal((await post(body)).status, 400)
  }
  const offline = await api(t, () => [missing()], { install: no, offline: true })
  assert.equal((await offline.state()).setupAction, undefined)
  assert.equal((await offline.post(install)).status, 409)
  assert.equal(no.mock.callCount(), 0)
})
test('Ollama service can start without a login or reinstall; install is followed by a local start', async (t) => {
  for (const installed of [true, false]) {
    const row = { ...missing('ollama'), cliInstalled: installed }
    const log = []
    const { post, state, poll } = await api(t, () => [row], {
      install: async () => {
        row.cliInstalled = true
        log.push('install')
      },
      start: async () => {
        row.status = 'installed'
        log.push('start')
      },
    })
    const action = installed ? 'start' : 'install'
    assert.equal((await state()).setupAction, action)
    assert.equal((await post({ provider: 'ollama', action })).status, 200)
    assert.equal((await poll('complete')).setupAction, undefined)
    assert.deepEqual(log, installed ? ['start'] : ['install', 'start'])
  }
})
test('an error is sanitized, manual retry works and shutdown cancels in-flight setup', async (t) => {
  const row = missing()
  let n = 0,
    aborted = false
  const { setup, post, poll } = await api(t, () => [row], {
    install: async (id, { signal }) => {
      if (!n++) throw Error('do not expose raw upstream errors')
      await once(signal, 'abort')
      aborted = true
    },
  })
  assert.equal((await post(install)).status, 200)
  assert.doesNotMatch(JSON.stringify(await poll('failed')), /expose/)
  assert.equal((await post(install)).status, 200)
  await poll('installing')
  await setup.close()
  assert.ok(aborted)
})
test('six fixed clients on each desktop use HTTPS and pinned packages, arbitrary clients have no plan', () => {
  for (const target of ['win32-x64', 'darwin-arm64', 'darwin-x64']) {
    for (const id of ['agy', 'codex', 'gemini', 'qwencli', 'claude', 'ollama']) {
      const plan = packagePlan(id, target)
      assert.ok(plan.bytes > 0)
      for (const part of plan.files) {
        assert.equal(new URL(part.url).protocol, 'https:')
        assert.match(part.sha512 || part.sha256, /^(?:[a-f0-9]{64}|[a-f0-9]{128})$/)
      }
    }
  }
  assert.equal(packagePlan('constructor', 'win32-x64'), undefined)
  assert.equal(packagePlan('agy', 'linux-x64'), undefined)
})
test('download insists on a pinned digest and a safe redirect, even for a plausible file', async (t) => {
  const dir = await sandbox(t)
  const asset = {
    url: 'https://github.com/ollama/ollama/releases/download/v1.0.0/test.zip',
    sha256: createHash('sha256').update('bytes').digest('hex'),
    bytes: 5,
  }
  const load = (file, fn) =>
    downloadFile(asset, join(dir, file), { fetchImpl: fn, signal: AbortSignal.timeout(5000) })
  await load('valid', async () => new Response('bytes'))
  assert.equal(await readFile(join(dir, 'valid'), 'utf8'), 'bytes')
  await assert.rejects(load('bad', async () => new Response('other')))
  await assert.rejects(load('size', async () => new Response('large package')))
  const redirect = t.mock.fn(async () => Response.redirect('https://unrelated.invalid/asset'))
  await assert.rejects(load('redirect', redirect))
  assert.equal(redirect.mock.callCount(), 1)
})
test('failed setup leaves no work in the managed directory and never overwrites an existing client', async (t) => {
  const root = await sandbox(t)
  const options = {
    root,
    platform: 'win32-x64',
    fetchImpl: async () => new Response('tampered'),
    signal: AbortSignal.timeout(5000),
  }
  await assert.rejects(installClient('agy', options))
  assert.deepEqual(await readdir(root), [])
  await mkdir(join(root, 'agy'))
  const existing = join(root, 'agy', 'agy.exe')
  await writeFile(existing, 'keep')
  await assert.rejects(installClient('agy', options))
  assert.equal(await readFile(existing, 'utf8'), 'keep')
})
test('incomplete client folders report a specific setup error without downloading or changing files', async (t) => {
  const root = await sandbox(t)
  const dest = join(root, 'agy')
  await mkdir(dest)
  const row = missing()
  const fetchImpl = t.mock.fn(async () => {
    throw Error('unexpected download')
  })
  const { post, poll, state } = await api(t, () => [row], {
    install: (id, options) => installClient(id, { ...options, root, fetchImpl }),
  })
  for (const entries of [[], ['keep.txt']]) {
    if (entries.length) await writeFile(join(dest, 'keep.txt'), 'unrelated data')
    assert.equal((await post(install)).status, 200)
    const result = await poll('failed')
    assert.equal(result.setupError, 'incomplete')
    assert.equal(result.setupAction, 'install')
    assert.doesNotMatch(JSON.stringify(result), /Concentus Setup|keep\.txt|unrelated data/)
    assert.deepEqual(await readdir(root), ['agy'])
    assert.deepEqual(await readdir(dest), entries)
  }
  assert.equal(fetchImpl.mock.callCount(), 0)
  assert.equal(await readFile(join(dest, 'keep.txt'), 'utf8'), 'unrelated data')
  row.cliInstalled = true
  row.status = 'login'
  assert.equal((await state()).setupError, undefined)
  row.cliInstalled = false
  row.status = 'missing'
  assert.equal((await state()).setupError, undefined)
})
test('a file blocking the client folder remains untouched and reports a storage problem', async (t) => {
  const root = await sandbox(t)
  const dest = join(root, 'agy')
  await writeFile(dest, 'keep')
  await assert.rejects(installClient('agy', { root, platform: 'win32-x64', fetchImpl: assert.fail }), {
    reason: 'storage',
  })
  assert.equal(await readFile(dest, 'utf8'), 'keep')
})
