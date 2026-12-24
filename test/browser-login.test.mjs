import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { createApp } from '../server/http.mjs'
import { createConnections } from '../server/connections.mjs'
import { createBrowserLogin } from '../server/browser-login.mjs'

const ids = ['claude', 'codex', 'agy']
async function fixture(t, mode = 'success', options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'concentus auth '))
  const script = join(root, 'client.cjs')
  const marker = join(root, 'signed-in')
  await writeFile(
    script,
    `
    const fs = require('node:fs')
    const [mode, id, marker, ...args] = process.argv.slice(2)
    if (args.join(' ') !== (id === 'claude' ? 'auth login' : 'login')) process.exit(11)
    if (mode === 'silent') setInterval(() => {}, 1000)
    else if (mode === 'split') {
      process.stdout.write('htt')
      process.stderr.write('ps://example.invalid/SECRET-STATE')
      setTimeout(() => process.stdout.write('ps://example.invalid/SECRET-STATE'), 95)
      setInterval(() => {}, 1000)
    }
    else {
      process.stderr.write('Opening browser to sign in…\\nhttps://example.invalid/SECRET-STATE\\n')
      process.stdin.resume()
      if (mode !== 'hang') setTimeout(() => {
        if (mode === 'success') fs.writeFileSync(marker, id)
        process.exit(mode === 'late' ? 2 : 0)
      }, 200)
    }
  `,
  )
  const auth = createBrowserLogin({
    locate: async (id) => [process.execPath, script, mode, id, marker],
    ...options,
  })
  let scans = 0
  const clients = createConnections({
    browserLogin: auth,
    native: {
      probeOllama: async () => ({ id: 'ollama', status: 'missing', models: [] }),
      probeClients: async () => {
        scans++
        const signed = await readFile(marker, 'utf8').catch(() => '')
        return ids.map((id) => ({ id, status: signed === id ? 'ready' : 'login', models: [] }))
      },
      openLogin: async () => 'window',
    },
  })
  const app = createApp(clients)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const origin = 'http://127.0.0.1:' + app.address().port
  const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Local-Client': '1' }
  t.after(async () => {
    app.closeAllConnections()
    app.close()
    await clients.clear()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  async function send(body, extra = {}, path = 'browser-login') {
    const response = await fetch(origin + '/api/' + path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { ...headers, ...extra },
    })
    assert.doesNotMatch(await response.text(), /SECRET-STATE|example\.invalid/)
    return response.status
  }
  async function until(id, phase) {
    let row
    for (let i = 0; i < 175; i++) {
      const res = await fetch(origin + '/api/clients', { headers })
      const data = await res.json()
      assert.doesNotMatch(JSON.stringify(data), /SECRET-STATE|example\.invalid|concentus auth /)
      row = data.clients.find((c) => c.id === id)
      if (row.browserLogin === phase) return row
      await pause(20)
    }
    assert.fail('expected ' + phase + ' but saw ' + row?.browserLogin)
  }
  return { send, until, scans: () => scans, clients, external: (provider) => writeFile(marker, provider) }
}

test('a confirmed external sign-in retires its stale waiting callback after a new probe', async (t) => {
  const f = await fixture(t, 'hang')
  await f.send({ provider: 'codex', action: 'start' })
  await f.until('codex', 'waiting')
  const prior = f.scans()
  await f.external('codex')
  const waiting = (await f.clients.discover(true, true)).find((c) => c.id === 'codex')
  assert.equal(waiting.status, 'ready')
  assert.equal(waiting.browserLogin, 'waiting')
  assert.equal((await f.until('codex', 'available')).status, 'ready')
  assert.ok(f.scans() >= prior + 2)
  assert.equal(f.clients.loginPending(), false)
})

for (const provider of ids) {
  test(provider + ' recognizes a split login signal and releases the restart guard on cancel', async (t) => {
    const f = await fixture(t, 'split')
    assert.equal(await f.send({ provider, action: 'start' }), 200)
    await f.until(provider, 'waiting')
    assert.equal(f.clients.loginPending(), true)
    assert.equal(await f.send({ provider, action: 'cancel' }), 200)
    assert.equal(f.clients.loginPending(), false)
  })
  test(
    provider + ' starts the official login directly, then checks fresh credentials before Use',
    async (t) => {
      const f = await fixture(t)
      assert.equal((await f.until(provider, 'available')).status, 'login')
      assert.equal(await f.send({ provider, action: 'start' }), 200)
      assert.equal((await f.until(provider, 'waiting')).status, 'login')
      assert.equal((await f.until(provider, 'available')).status, 'ready')
      assert.equal(f.scans(), 2)
    },
  )
}

test('no account can be selected on successful exit alone or on later failure', async (t) => {
  for (const mode of ['unsigned', 'late']) {
    const f = await fixture(t, mode)
    await f.send({ provider: 'claude', action: 'start' })
    const row = await f.until('claude', 'failed')
    assert.equal(row.status, 'login')
    assert.equal(row.browserError, mode === 'unsigned' ? 'unverified' : 'failed')
  }
})

test('duplicate login, foreign origin, arbitrary commands, model calls and stale reopens are rejected', async (t) => {
  const f = await fixture(t, 'hang')
  const start = { provider: 'claude', action: 'start' }
  assert.equal(await f.send(start, { Origin: 'https://example.invalid' }), 403)
  for (const body of [
    null,
    { ...start, url: 'x' },
    { ...start, args: [] },
    { ...start, provider: 'gemini' },
    { ...start, provider: ['claude'] },
    { ...start, provider: '__proto__' },
    { ...start, action: 'run' },
  ])
    assert.equal(await f.send(body), 400)
  const open = { ...start, action: 'open' }
  assert.equal(await f.send(open), 409)
  assert.equal(await f.send(start), 200)
  await f.until('claude', 'waiting')
  assert.equal(await f.send(start), 409)
  assert.equal(await f.send(open), 200)
  await f.until('claude', 'waiting')
  assert.equal(await f.send(open), 429)
  assert.equal(await f.send({ ...start, action: 'cancel' }), 200)
  await f.until('claude', 'available')
  assert.equal(await f.send(open), 409)
})

test('terminal fallback cancels the browser job and stale completion cannot reinstate it', async (t) => {
  const f = await fixture(t, 'hang')
  await f.send({ provider: 'agy', action: 'start' })
  await f.until('agy', 'waiting')
  assert.equal(await f.send({ provider: 'agy' }, {}, 'login'), 200)
  assert.equal((await f.until('agy', 'available')).status, 'login')
  assert.equal(f.scans(), 1)
})

test('missing executable and hung sign-in are recoverable without a zombie process', async (t) => {
  for (const [opts, error] of [
    [{ locate: async () => undefined }, 'unsupported'],
    [{ startupMs: 300 }, 'expired'],
  ]) {
    const f = await fixture(t, 'silent', opts)
    assert.equal(await f.send({ provider: 'codex', action: 'start' }), 200)
    assert.equal((await f.until('codex', 'failed')).browserError, error)
  }
})
