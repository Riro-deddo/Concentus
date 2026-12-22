import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, extname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createUpdates } from '../server/desktop-updates.mjs'
import { newer, feed, targets, verifiedManifest } from '../server/update-manifest.mjs'
import { signManifest } from '../scripts/update-feed.mjs'
import { guardUpdateRestart, retryUpdateCheck } from '../shared/update-events.mjs'
import { createApp } from '../server/http.mjs'

const keys = generateKeyPairSync('ed25519')
const version = '0.23.0'
const check = { action: 'check' },
  download = { action: 'download', version },
  install = { action: 'install', version }
const base = 'https://github.com/Riro-deddo/Concentus/releases/'
const feedURL = base + 'latest/download/' + feed
const content = (name) => Buffer.from('package ' + name + ' 升级')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function fixture(t, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'updates-'))
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3 }))
  for (const file of Object.values(targets)) await writeFile(join(dataDir, file), content(file))
  const document = signManifest(
    dataDir,
    version,
    '## 更新说明\n新功能\n\n## Notes\nNew features',
    keys.privateKey,
  )
  const requests = [],
    sent = []
  const client = createUpdates({
    dataDir,
    current: '0.22.0',
    target: 'macos',
    key: keys.publicKey,
    send: (item) => sent.push(item),
    fetchImpl: async (url, options) => {
      requests.push(url)
      assert.equal(options.redirect, 'manual')
      assert.equal(options.credentials, 'omit')
      assert.equal(options.headers, undefined)
      if (overrides.fetch) return overrides.fetch(url, options, document)
      if (url === feedURL) return new Response(document)
      if (url.startsWith(base + 'download/v' + version + '/'))
        return Response.redirect('https://release-assets.githubusercontent.com/' + url.split('/').pop())
      const bytes = content(url.split('/').pop())
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(bytes.subarray(0, 3))
            c.enqueue(bytes.subarray(3))
            c.close()
          },
        }),
      )
    },
    ...overrides,
  })
  t.after(() => client.close())
  return { client, sent, requests, dataDir, document }
}
async function waitFor(client, phase) {
  for (let i = 0; i < 400; i++) {
    const state = client.snapshot()
    if (state.phase === phase) return state
    if (state.phase === 'error') break
    await delay(10)
  }
  assert.fail('Expected ' + phase + ' but got ' + JSON.stringify(client.snapshot()))
}
async function prepare(client) {
  client.request(check)
  await waitFor(client, 'available')
  client.request(download)
  return waitFor(client, 'ready')
}

test('a failed check gets a single retry on reconnect or after five minutes, unless cancelled', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = new EventTarget()
  let calls = 0
  const start = () => retryUpdateCheck(target, () => calls++)
  const reconnect = () => target.dispatchEvent(new Event('online'))
  start()
  t.mock.timers.tick(299999)
  assert.equal(calls, 0)
  reconnect()
  reconnect()
  t.mock.timers.tick(1)
  assert.equal(calls, 1)
  start()
  t.mock.timers.tick(300000)
  reconnect()
  assert.equal(calls, 2)
  const stop = start()
  stop()
  t.mock.timers.tick(300000)
  reconnect()
  assert.equal(calls, 2)
})

test('new input or IME composition pauses an approved restart during download, countdown and busy retry', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = new EventTarget()
  const log = []
  const start = (delay) =>
    guardUpdateRestart(
      target,
      () => log.push('pause'),
      () => log.push('install'),
      delay,
    )
  for (const delay of [undefined, 300, 5000]) {
    for (const type of ['input', 'compositionstart']) {
      start(delay)
      if (delay) t.mock.timers.tick(delay - 1)
      target.dispatchEvent(new Event(type))
      target.dispatchEvent(new Event('input'))
      t.mock.timers.tick(5000)
      assert.deepEqual(log.splice(0), ['pause'])
    }
  }
  const cancel = start(300)
  cancel()
  start(300)
  t.mock.timers.tick(300)
  target.dispatchEvent(new Event('input'))
  assert.deepEqual(log, ['install'])
})

test('a network failure never downloads automatically and a successful retry refreshes the timestamp', async (t) => {
  let online = false
  const { client, requests, sent } = await fixture(t, {
    fetch: async (_url, _options, doc) => {
      if (!online) throw new Error('Network unavailable')
      return new Response(doc)
    },
  })
  client.request(check)
  const failed = await waitFor(client, 'error')
  assert.equal(failed.error, 'check')
  assert.equal(failed.checkedAt, undefined)
  online = true
  client.request(check)
  const recovered = await waitFor(client, 'available')
  assert.ok(recovered.checkedAt > 0)
  assert.equal(recovered.error, undefined)
  assert.deepEqual(requests, [feedURL, feedURL])
  assert.deepEqual(sent, [])
})

test('stable ordering rejects downgrades, malformed tags and prereleases', () => {
  assert.ok(newer('0.10.1', '0.9.23'))
  assert.ok(newer('2.0.0', '1.56.88'))
  for (const v of [
    '1.0.0',
    '1.99.1',
    '2.0.0',
    'v3.0.0',
    '2.0.1-rc1',
    '02.00.1',
    '2.1.0/../x',
    '2.2.0\n',
    '3.0.0.1',
  ])
    assert.equal(newer(v, '2.0.0'), false)
})

for (const [target, name] of Object.entries(targets)) {
  test(
    target + ' verifies the signed metadata, stages only the right binary and hands off exactly once',
    async (t) => {
      const { client, sent, requests, dataDir, document } = await fixture(t, { target })
      assert.throws(() => verifiedManifest(document), /signature/)
      assert.throws(() => client.request({ ...download, url: 'https://evil.invalid' }))
      assert.throws(() => client.request(install))
      assert.equal(client.request(check).phase, 'checking')
      client.request(check)
      const { release } = await waitFor(client, 'available')
      assert.equal(release.version, version)
      assert.match(release.notes, /新功能/)
      assert.match(release.notesEn, /New features/)
      assert.throws(() => client.request({ ...download, version: '0.24.0' }))
      assert.equal(client.request(download).phase, 'downloading')
      client.request(download)
      const ready = await waitFor(client, 'ready')
      assert.equal(ready.received, content(name).length)
      assert.equal(JSON.stringify(ready).includes('path'), false)
      assert.equal(requests.length, 3)
      assert.equal(requests[1], base + 'download/v0.23.0/' + name)
      assert.equal(client.request(install, true).error, 'busy')
      assert.equal(sent.length, 0)
      assert.equal(client.request(install).phase, 'installing')
      client.request(install)
      assert.equal(sent.length, 1)
      const [{ path, sha256 }] = sent
      assert.equal(dirname(path), join(dataDir, 'updates'))
      assert.equal(extname(path), extname(name))
      assert.equal(sha256, digest(content(name)))
      assert.deepEqual(await readFile(path), content(name))
      client.close()
      assert.deepEqual(await readFile(path), content(name))
    },
  )
}

test('no network in offline mode, no installation on read-only media or from older releases', async (t) => {
  const offline = await fixture(t, { offline: true })
  assert.equal(offline.client.request(check).error, 'offline')
  assert.equal(offline.requests.length, 0)
  for (const current of [version, '0.24.0']) {
    const { client } = await fixture(t, { current })
    client.request(check)
    assert.equal((await waitFor(client, 'idle')).release, undefined)
    assert.throws(() => client.request(download))
  }
  const { client } = await fixture(t, { target: 'macos-readonly' })
  client.request(check)
  assert.equal((await waitFor(client, 'available')).canInstall, false)
  assert.throws(() => client.request(download))
})

test('bad signatures, oversized feeds and unsafe redirects cannot select an update', async (t) => {
  for (const fetch of [
    (url, options, doc) => new Response(doc.replace('0.23.0', '0.23.1')),
    () => new Response('x'.repeat(65537)),
    () => Response.redirect('http://github.com/Riro-deddo/Concentus/releases/'),
    () => Response.redirect('https://github.com.attacker.invalid/payload'),
    () => Response.redirect('https://github.com/other/repo/releases/'),
    () => Response.redirect('https://localhost/evil'),
  ]) {
    const { client, requests } = await fixture(t, { fetch })
    client.request(check)
    assert.equal((await waitFor(client, 'error')).error, 'verify')
    assert.equal(requests.length, 1)
    assert.throws(() => client.request(download))
  }
})

test('corrupt, missing and oversized package bytes are never staged for installation', async (t) => {
  const bytes = content(targets.macos)
  for (const buf of [Buffer.alloc(bytes.length), bytes.subarray(1), Buffer.alloc(bytes.length + 1)]) {
    const { client, sent, dataDir } = await fixture(t, {
      fetch: (url, options, doc) => new Response(url === feedURL ? doc : buf),
    })
    client.request(check)
    await waitFor(client, 'available')
    client.request(download)
    assert.equal((await waitFor(client, 'error')).error, 'verify')
    assert.deepEqual(await readdir(join(dataDir, 'updates')), [])
    assert.throws(() => client.request(install))
    assert.deepEqual(sent, [])
  }
})

test('cancel an in-flight download, discard a completed download, and retry without stale state', async (t) => {
  const started = Promise.withResolvers()
  let first = true
  const { client, sent } = await fixture(t, {
    fetch: (url, { signal }, doc) => {
      if (url === feedURL) return new Response(doc)
      if (!first) return new Response(content(targets.macos))
      first = false
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        started.resolve()
      })
    },
  })
  client.request(check)
  await waitFor(client, 'available')
  client.request(download)
  await started.promise
  const discard = { action: 'discard', version }
  assert.equal(client.request(discard).phase, 'available')
  client.request(download)
  await waitFor(client, 'ready')
  assert.equal(client.request(discard).phase, 'available')
  assert.throws(() => client.request(install))
  assert.deepEqual(sent, [])
  client.request(download)
  await waitFor(client, 'ready')
  client.request(install)
  client.installFailed()
  assert.equal(client.snapshot().error, 'install')
  assert.equal(client.installing(), false)
})

test('only the desktop session can install and the task lock stays held across native handoff', async (t) => {
  const { client, sent } = await fixture(t)
  assert.throws(() => createApp({}, undefined, { updates: client }), /authenticated/)
  const desktopSecret = '12'.repeat(32)
  const blocked = Promise.withResolvers(),
    started = Promise.withResolvers()
  const server = createApp(
    {
      invoke: async () => {
        started.resolve()
        return blocked.promise
      },
    },
    undefined,
    { desktopSecret, updates: client },
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.emit('shutdown')
    server.close()
    server.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = {
    'X-Local-Client': '1',
    'X-Concentus-Desktop': desktopSecret,
    'Content-Type': 'application/json',
    origin,
  }
  const post = (route, data) =>
    fetch(origin + '/api/' + route, { method: 'POST', headers, body: JSON.stringify(data) })
  assert.equal((await fetch(origin + '/api/updates', { headers: { 'X-Local-Client': '1' } })).status, 403)
  assert.equal((await fetch(origin + '/api/updates', { headers })).status, 200)
  assert.equal((await post('updates', { action: 'install', path: '/tmp/x' })).status, 400)
  await prepare(client)
  const task = { mode: 'single', prompt: 'Example', steps: [{ provider: 'codex' }] }
  const running = post('run', task)
  await started.promise
  try {
    assert.equal((await (await post('updates', install)).json()).error, 'busy')
    assert.equal(sent.length, 0)
  } finally {
    blocked.resolve('Complete')
  }
  await (await running).text()
  assert.equal((await (await post('updates', install)).json()).phase, 'installing')
  assert.equal((await post('run', task)).status, 409)
  assert.equal(sent.length, 1)
})
