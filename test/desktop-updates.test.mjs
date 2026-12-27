import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm, utimes } from 'node:fs/promises'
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
      if (!overrides.fetch || url === feedURL) assert.equal(options.headers, undefined)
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

test('a check alone expires previous packages and abandoned partials but preserves other files', async (t) => {
  const { dataDir, client, sent } = await fixture(t)
  const dir = join(dataDir, 'updates')
  await mkdir(dir)
  const age = new Date(Date.now() - 8 * 86400000)
  const recent = 'resume-' + 'd'.repeat(32) + '.part'
  for (const name of [
    '11111111-2212-4aaa-8111-121212121212.zip',
    'resume-' + 'c'.repeat(32) + '.part',
    'personal.zip',
    recent,
  ]) {
    const path = join(dir, name)
    await writeFile(path, 'cached')
    if (name !== recent) await utimes(path, age, age)
  }
  client.request(check)
  await waitFor(client, 'available')
  assert.deepEqual((await readdir(dir)).sort(), ['personal.zip', recent])
  assert.equal(sent.length, 0)
})

test('an offline check preserves the local cache but cannot authorize a restart', async (t) => {
  let offline = false
  const { client, sent } = await fixture(t, {
    fetch(url, opts, doc) {
      if (offline) throw Error('offline')
      return new Response(url === feedURL ? doc : content(targets.macos))
    },
  })
  const cached = await prepare(client)
  offline = true
  client.request(check)
  const interrupted = await waitFor(client, 'error')
  assert.equal(interrupted.error, 'check')
  assert.deepEqual(interrupted.release, cached.release)
  assert.equal(interrupted.received, cached.received)
  assert.throws(() => client.request(install))
  assert.throws(() => client.request(download))
  offline = false
  client.request(check)
  await waitFor(client, 'ready')
  assert.deepEqual(sent, [])
})

test('discard reports a locked package, blocks reuse and confirms cleanup only after unlink', async (t) => {
  let locked = true,
    attempts = 0
  const { client, dataDir, sent } = await fixture(t, {
    remove: async (path) => {
      attempts++
      if (locked) throw Object.assign(Error('busy'), { code: 'EBUSY' })
      await rm(path)
    },
  })
  const cached = await prepare(client)
  const clearing = client.request({ action: 'discard', version })
  assert.equal(clearing.clearing, true)
  assert.equal(clearing.received, cached.received)
  const failed = await waitFor(client, 'error')
  assert.equal(failed.error, 'discard')
  assert.ok(attempts > 1 && attempts <= 4)
  assert.equal(failed.received, cached.received)
  assert.throws(() => client.request(install))
  assert.throws(() => client.request(download))
  assert.equal(client.request(check).error, 'discard')
  locked = false
  client.request({ action: 'discard', version })
  for (let i = 0; i < 100 && client.snapshot().clearing; i++) await delay(10)
  assert.equal(client.snapshot().phase, 'available')
  assert.equal(client.snapshot().received, 0)
  assert.deepEqual(await readdir(join(dataDir, 'updates')), [])
  assert.deepEqual(sent, [])
})

test('active transfers have no hard deadline and pausing for a side browser keeps the verified package', async (t) => {
  const { client, sent } = await fixture(t)
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  const deadlines = []
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    deadlines.push(ms)
    return timeout(ms)
  })
  await prepare(client)
  assert.equal(deadlines.includes(600000), false)
  assert.equal(client.request(install).phase, 'installing')
  client.installPaused()
  assert.equal(client.snapshot().phase, 'ready')
  assert.equal(client.snapshot().error, 'browser')
  assert.equal(client.request(install).error, undefined)
  assert.deepEqual(sent[1], sent[0])
})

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

test('typing, IME composition and inserted quotes pause restart during download, countdown and busy retry', (t) => {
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
    for (const type of ['input', 'compositionstart', 'concentus:draft-change']) {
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
  let authorizing = false
  const blocked = Promise.withResolvers(),
    started = Promise.withResolvers()
  const server = createApp(
    {
      loginPending: () => authorizing,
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
  assert.equal((await fetch(origin + '/api/health', { headers: { 'X-Local-Client': '1' } })).status, 403)
  assert.deepEqual(await (await fetch(origin + '/api/health', { headers })).json(), {
    desktop: true,
    status: 'ok',
  })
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
  authorizing = true
  assert.equal((await (await post('updates', install)).json()).error, 'login')
  assert.equal(sent.length, 0)
  authorizing = false
  assert.equal((await (await post('updates', install)).json()).phase, 'installing')
  assert.equal((await post('run', task)).status, 409)
  assert.equal(sent.length, 1)
})

// Deliberately fail the next read after a chunk was consumed.
const bytes = content(targets.macos)
const discard = { action: 'discard', version }
function interrupted(chunk, start = 0) {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(chunk)
      },
      pull(controller) {
        controller.error(new TypeError('socket closed'))
      },
    }),
    start
      ? {
          status: 206,
          headers: { 'Content-Range': 'bytes ' + start + '-' + (bytes.length - 1) + '/' + bytes.length },
        }
      : {},
  )
}
function remainder(offset, start = offset) {
  return new Response(bytes.subarray(offset), {
    status: 206,
    headers: { 'Content-Range': 'bytes ' + start + '-' + (bytes.length - 1) + '/' + bytes.length },
  })
}
function range(options) {
  return new Headers(options.headers).get('range')
}

test('temporary HTTP failures, fresh redirects and interrupted streams resume at the last byte', async (t) => {
  const seen = []
  const { client, sent } = await fixture(t, {
    retryDelays: [2, 2, 2],
    fetch(url, opts, doc) {
      if (url === feedURL) return new Response(doc)
      seen.push(range(opts))
      if (seen.length === 1) return new Response(null, { status: 503 })
      if (seen.length === 2) return interrupted(bytes.subarray(0, 5))
      if (seen.length === 3) return Response.redirect('https://release-assets.githubusercontent.com/reissued')
      if (seen.length === 4) return interrupted(bytes.subarray(5, 11), 5)
      return remainder(11)
    },
  })
  const ready = await prepare(client)
  assert.deepEqual(seen, [null, null, 'bytes=5-', 'bytes=5-', 'bytes=11-'])
  assert.equal(ready.retryAt, undefined)
  assert.equal(ready.retryAttempt, undefined)
  client.request(install)
  assert.deepEqual(await readFile(sent[0].path), bytes)
})

test('bounded retries persist progress across sessions without requesting a package on startup', async (t) => {
  const seen = []
  const { client, dataDir, document } = await fixture(t, {
    retryDelays: [1, 1, 1],
    fetch(url, opts, doc) {
      if (url === feedURL) return new Response(doc)
      seen.push(range(opts))
      if (seen.length === 1) return interrupted(bytes.subarray(0, 8))
      throw new Error('offline')
    },
  })
  client.request(check)
  await waitFor(client, 'available')
  client.request(download)
  const error = await waitFor(client, 'error')
  assert.equal(error.error, 'download')
  assert.equal(error.received, 8)
  assert.deepEqual(seen, [null, 'bytes=8-', 'bytes=8-', 'bytes=8-'])
  await client.close()
  const next = createUpdates({
    dataDir,
    current: '0.22.0',
    target: 'macos',
    key: keys.publicKey,
    fetchImpl: async (url, opts) => {
      if (url === feedURL) return new Response(document)
      seen.push(range(opts))
      return remainder(8)
    },
  })
  t.after(() => next.close())
  next.request(check)
  assert.equal((await waitFor(next, 'available')).received, 8)
  assert.equal(seen.length, 4)
  next.request(download)
  await waitFor(next, 'ready')
  assert.equal(seen.at(-1), 'bytes=8-')
})

test('ignoring Range restarts cleanly, invalid partial responses never install', async (t) => {
  for (const mode of ['ignored', 'unsatisfiable', 'wrong offset', 'wrong hash']) {
    let calls = 0
    const { client, sent, dataDir } = await fixture(t, {
      retryDelays: [2, 2, 2],
      fetch(url, opts, doc) {
        if (url === feedURL) return new Response(doc)
        if (++calls === 1) return interrupted(mode === 'wrong hash' ? Buffer.alloc(4) : bytes.subarray(0, 4))
        if (mode === 'ignored' || calls === 3) return new Response(bytes)
        if (mode === 'unsatisfiable') return new Response(null, { status: 416 })
        return remainder(4, mode === 'wrong offset' ? 2 : 4)
      },
    })
    client.request(check)
    await waitFor(client, 'available')
    client.request(download)
    if (mode.startsWith('wrong')) {
      assert.equal((await waitFor(client, 'error')).error, 'verify')
      assert.deepEqual(await readdir(join(dataDir, 'updates')), [])
      assert.throws(() => client.request(install))
      assert.equal(sent.length, 0)
    } else {
      await waitFor(client, 'ready')
      client.request(install)
      assert.deepEqual(await readFile(sent[0].path), bytes)
    }
    assert.equal(calls, mode === 'unsatisfiable' ? 3 : 2)
  }
})

test('discard during backoff cancels the retry and serializes immediate redownload', async (t) => {
  const seen = []
  const { client, dataDir } = await fixture(t, {
    retryDelays: [5000],
    fetch(url, opts, doc) {
      if (url === feedURL) return new Response(doc)
      seen.push(range(opts))
      return seen.length === 1 ? interrupted(bytes.subarray(0, 6)) : new Response(bytes)
    },
  })
  client.request(check)
  await waitFor(client, 'available')
  client.request(download)
  for (let i = 0; i < 50 && !client.snapshot().retryAt; i++) await delay(5)
  assert.equal(client.snapshot().retryAttempt, 1)
  assert.equal(client.snapshot().received, 6)
  const clearing = client.request(discard)
  assert.equal(clearing.clearing, true)
  assert.equal(clearing.received, 6)
  client.request(download)
  await waitFor(client, 'ready')
  assert.deepEqual(seen, [null, null])
  assert.equal((await readdir(join(dataDir, 'updates'))).length, 1)
})

test('closing mid-stream preserves only the matching asset and skipping it forgets progress', async (t) => {
  const { client, dataDir, document } = await fixture(t, {
    fetch(url, { signal }, doc) {
      if (url === feedURL) return new Response(doc)
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(bytes.subarray(0, 7))
            signal.addEventListener('abort', () => c.error(signal.reason), { once: true })
          },
        }),
      )
    },
  })
  client.request(check)
  await waitFor(client, 'available')
  client.request(download)
  for (let i = 0; i < 200 && !client.snapshot().received; i++) await delay(5)
  assert.equal(client.snapshot().received, 7)
  await client.close()
  for (const target of ['windows-portable', 'macos']) {
    const next = createUpdates({
      dataDir,
      current: '0.22.0',
      target,
      key: keys.publicKey,
      fetchImpl: async () => new Response(document),
    })
    next.request(check)
    assert.equal((await waitFor(next, 'available')).received, target === 'macos' ? 7 : 0)
    next.request(discard)
    await next.close()
  }
  assert.deepEqual(await readdir(join(dataDir, 'updates')), [])
})

test('expired partials are not used and unrelated files are never removed', async (t) => {
  const seen = []
  const { client, dataDir } = await fixture(t, {
    retryDelays: [],
    fetch(url, opts, doc) {
      if (url === feedURL) return new Response(doc)
      seen.push(range(opts))
      return seen.length === 1 ? interrupted(bytes.subarray(0, 3)) : new Response(bytes)
    },
  })
  client.request(check)
  await waitFor(client, 'available')
  client.request(download)
  await waitFor(client, 'error')
  const dir = join(dataDir, 'updates')
  const [partial] = await readdir(dir)
  const keep = join(dir, 'user.part')
  await writeFile(keep, 'keep')
  const old = new Date(Date.now() - 8 * 86400000)
  for (const path of [join(dir, partial), keep]) await utimes(path, old, old)
  client.request(check)
  assert.equal((await waitFor(client, 'available')).received, 0)
  client.request(download)
  await waitFor(client, 'ready')
  assert.deepEqual(seen, [null, null])
  assert.equal(await readFile(keep, 'utf8'), 'keep')
})

test('permanent failures and unsafe redirects stop immediately without a retry', async (t) => {
  for (const [response, expected] of [
    [new Response(null, { status: 404 }), 'download'],
    [new Response(null, { status: 429, headers: { 'retry-after': '120' } }), 'download'],
    [Response.redirect('https://example.com/not-an-update'), 'verify'],
  ]) {
    const { client, requests } = await fixture(t, {
      retryDelays: [1, 1, 1],
      fetch: (url, _, doc) => (url === feedURL ? new Response(doc) : response),
    })
    client.request(check)
    await waitFor(client, 'available')
    client.request(download)
    assert.equal((await waitFor(client, 'error')).error, expected)
    assert.equal(requests.length, 2)
    assert.throws(() => client.request(install))
  }
})

test('install later rechecks the feed and reuses a verified package after restarting, never prior approval', async (t) => {
  const { client, dataDir, document } = await fixture(t)
  await prepare(client)
  await client.close()
  const sent = [],
    requests = []
  const next = createUpdates({
    current: '0.22.0',
    target: 'macos',
    key: keys.publicKey,
    dataDir,
    send: (v) => sent.push(v),
    fetchImpl: async (url) => {
      requests.push(url)
      return new Response(document)
    },
  })
  t.after(() => next.close())
  assert.throws(() => next.request(install))
  next.request(check)
  assert.equal((await waitFor(next, 'ready')).received, bytes.length)
  assert.equal(next.request(check).phase, 'checking')
  await waitFor(next, 'ready')
  assert.deepEqual(requests, [feedURL, feedURL])
  assert.deepEqual(sent, [])
  assert.equal(next.request(install, true).error, 'busy')
  next.request(discard)
  await next.close()
  assert.deepEqual(await readdir(join(dataDir, 'updates')), [])
})

test('cached downloads reject modified bytes, expire after seven days and yield to newer releases', async (t) => {
  for (const kind of ['changed', 'expired', 'newer']) {
    let latest
    const { client, dataDir, requests } = await fixture(t, {
      fetch: (url, opts, doc) => new Response(url === feedURL ? (latest ?? doc) : bytes),
    })
    await prepare(client)
    const dir = join(dataDir, 'updates')
    const file = join(dir, (await readdir(dir))[0])
    if (kind === 'changed') await writeFile(file, Buffer.alloc(bytes.length))
    else if (kind === 'expired') await utimes(file, new Date(0), new Date(0))
    else latest = signManifest(dataDir, '0.24.0', 'updated', keys.privateKey)
    client.request(check)
    if (kind === 'changed') assert.equal((await waitFor(client, 'error')).error, 'verify')
    else {
      const state = await waitFor(client, 'available')
      assert.equal(state.received, 0)
      assert.equal(state.release.version, kind === 'newer' ? '0.24.0' : version)
    }
    assert.equal(requests.length, 3)
    assert.throws(() => client.request(install))
    if (kind !== 'newer') assert.deepEqual(await readdir(dir), [])
  }
})
test('offline users can discard a retained package without authorizing a restart or contacting the feed', async (t) => {
  let online = true
  const { client, requests, sent } = await fixture(t, {
    fetch: async (url, options, document) => {
      if (!online) throw Error('offline')
      return url === feedURL ? new Response(document) : new Response(content(url.split('/').at(-1)))
    },
  })
  await prepare(client)
  online = false
  client.request(check)
  await waitFor(client, 'error')
  const n = requests.length
  assert.ok(client.snapshot().received)
  assert.equal(client.request({ action: 'discard', version }).clearing, true)
  for (let i = 0; i < 100 && client.snapshot().clearing; i++) await delay(10)
  assert.equal(client.snapshot().received, 0)
  assert.equal(client.snapshot().error, 'check')
  assert.throws(() => client.request(install))
  assert.throws(() => client.request(download))
  assert.equal(requests.length, n)
  assert.equal(sent.length, 0)
})

for (const target of Object.keys(targets)) {
  test(target + ' handoff stalls are visible, restart-safe and never retried blindly', async (t) => {
    const { client, sent, dataDir } = await fixture(t, { target })
    await prepare(client)
    const original = Date.now
    let now = original()
    t.mock.method(Date, 'now', () => now)
    client.request(install)
    now += 30 * 60_000
    assert.equal(client.snapshot().phase, 'verifying')
    assert.equal(client.request(install).phase, 'verifying')
    assert.equal(client.installing(), true)
    assert.equal(sent.length, 1)
    client.installFailed()
    assert.equal(client.snapshot().phase, 'error')
    const restart = (current) => createUpdates({ current, target, dataDir, send: assert.fail })
    const again = restart('0.22.0')
    assert.equal(again.snapshot().lastUpdate.result, 'failed')
    assert.ok(!JSON.stringify(again.snapshot().lastUpdate).includes(dataDir))
    now += 15 * 86400_000
    assert.equal(restart('0.22.0').snapshot().lastUpdate, undefined)
    await again.close()
  })
}

test('only native confirmations finalize an update or a rollback', async (t) => {
  for (const [current, result] of [
    [version, 'installed'],
    ['0.22.0', 'restored'],
  ]) {
    const { client, dataDir } = await fixture(t)
    await prepare(client)
    client.request(install)
    client.stage('restart')
    await client.close()
    const child = createUpdates({ current, target: 'macos', dataDir, send: assert.fail })
    assert.equal(child.snapshot().lastUpdate.result, 'unconfirmed')
    child.confirm()
    assert.equal(child.snapshot().lastUpdate.result, result)
    assert.equal(child.snapshot().lastUpdate.version, version)
    await child.close()
  }
})

test('malformed update records cannot enter diagnostics', async (t) => {
  const { dataDir } = await fixture(t)
  await writeFile(join(dataDir, 'update-health-v1.json'), '{"path":"secret","result":"installed"}')
  const client = createUpdates({ current: version, target: 'macos', dataDir })
  assert.equal(client.snapshot().lastUpdate, undefined)
  await client.close()
})
