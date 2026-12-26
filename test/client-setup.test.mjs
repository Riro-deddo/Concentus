import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import catalog from '../server/client-packages.json' with { type: 'json' }
import { setTimeout as pause } from 'node:timers/promises'
import { createApp } from '../server/http.mjs'
import { createClientSetup, installClient, downloadFile, packagePlan } from '../server/client-setup.mjs'
import {
  readChoice,
  selectClient,
  clientDirectory,
  installedVersion,
  receipt,
} from '../server/client-selection.mjs'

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
test('manual version lookup accepts a leading v and never overrides fresh metadata or a new program', async (t) => {
  const root = await sandbox(t)
  const path = join(root, 'version.cjs')
  await writeFile(path, "console.log('v1.8.0')")
  const row = { id: 'agy', status: 'ready', cliInstalled: true, cliSource: 'system', cliIdentity: 'first' }
  const setup = createClientSetup({ root, locate: async () => [process.execPath, path] })
  t.after(() => setup.close())
  const query = () => setup.request({ provider: row.id, action: 'version' }, async () => [row])
  for (const cliVersion of ['1.9.0', '1.7.0']) {
    assert.equal(await query(), 200)
    assert.equal(setup.decorate(row).cliVersion, '1.8.0')
    assert.equal(setup.decorate({ ...row, cliVersion }).cliVersion, cliVersion)
    assert.equal(setup.decorate(row).cliVersion, undefined)
  }
  for (const change of [{ cliIdentity: 'second' }, { cliSource: 'managed' }, { cliInstalled: false }]) {
    assert.equal(await query(), 200)
    assert.equal(setup.decorate({ ...row, ...change }).cliVersion, undefined)
  }
})
test('a repair verifies a replacement CLI before activating it and preserves older installations', async (t) => {
  const root = await sandbox(t)
  const fixture = join(root, 'package')
  await mkdir(fixture)
  await writeFile(join(fixture, 'cli-entry.js'), "console.log('demo 1.2.3')")
  await mkdir(join(root, 'qwencli'))
  await writeFile(join(root, 'qwencli', 'keep.txt'), 'original')
  await selectClient(root, 'qwencli', { source: 'system' })
  const tar =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
  execFileSync(tar, ['-czf', 'fixture.tgz', 'package'], { cwd: root, windowsHide: true })
  const bytes = await readFile(join(root, 'fixture.tgz'))
  const existing = catalog.common.qwencli
  t.after(() => {
    catalog.common.qwencli = existing
  })
  const attempt = (version) => {
    catalog.common.qwencli = {
      url: 'https://fixture.invalid/component-' + version + '.tgz',
      bytes: bytes.length,
      sha512: createHash('sha512').update(bytes).digest('hex'),
    }
    return installClient('qwencli', {
      root,
      platform: 'win32-x64',
      repair: true,
      fetchImpl: async () => new Response(bytes),
    })
  }
  await assert.rejects(attempt('1.2.4'), { reason: 'verify' })
  assert.deepEqual(await readChoice(root, 'qwencli'), { source: 'system' })
  await attempt('1.2.3')
  const choice = await readChoice(root, 'qwencli')
  assert.equal(choice.source, 'managed')
  assert.ok(choice.copy)
  assert.equal(
    await installedVersion('qwencli', undefined, join(root, clientDirectory('qwencli', choice.copy))),
    '1.2.3',
  )
  assert.equal(await readFile(join(root, 'qwencli', 'keep.txt'), 'utf8'), 'original')
})
test('only discovered sources can switch and failed repairs preserve the selected CLI and all original files', async (t) => {
  const root = await sandbox(t)
  await mkdir(join(root, 'agy'))
  const keep = join(root, 'agy', 'keep.txt')
  await writeFile(keep, 'mine')
  const changes = []
  let signing = true
  const { post, state, poll } = await api(
    t,
    async () => {
      const source = (await readChoice(root, 'agy')).source ?? 'managed'
      return [
        {
          ...missing(),
          cliInstalled: true,
          status: 'ready',
          cliRepairable: true,
          cliSource: source,
          cliAlternative: source === 'managed' ? 'system' : 'managed',
        },
      ]
    },
    {
      root,
      signingIn: () => signing,
      changed: async (id) => changes.push(id),
      install: async (id, options) => {
        assert.equal(options.repair, true)
        throw Object.assign(Error('test'), { reason: 'verify' })
      },
    },
  )
  const select = { ...install, action: 'system' }
  assert.equal((await post(select)).status, 409)
  signing = false
  assert.equal((await post({ ...select, path: 'somewhere' })).status, 400)
  assert.equal((await post(select)).status, 200)
  assert.equal((await readChoice(root, 'agy')).source, 'system')
  assert.equal((await state()).cliSource, 'system')
  assert.equal((await post(select)).status, 409)
  assert.equal((await post({ ...install, action: 'repair' })).status, 200)
  const failed = await poll('failed')
  assert.equal(failed.setupError, 'verify')
  assert.equal(failed.cliSource, 'system')
  assert.equal(await readFile(keep, 'utf8'), 'mine')
  assert.equal((await post({ ...install, action: 'managed' })).status, 200)
  assert.deepEqual(changes, ['agy', 'agy'])
})
test('replacement selection only accepts a generated directory name and a bounded version receipt', async (t) => {
  const root = await sandbox(t)
  const copy = '11223344-1111-2222-3333-112233445566'
  const path = join(root, clientDirectory('agy', copy))
  await mkdir(path)
  await writeFile(join(path, receipt), JSON.stringify({ id: 'agy', version: '1.2.3' }))
  assert.equal(await installedVersion('agy', undefined, path), '1.2.3')
  await selectClient(root, 'agy', { source: 'managed', copy })
  await assert.rejects(selectClient(root, 'agy', { source: 'managed', copy: '../other' }))
  assert.deepEqual(await readChoice(root, 'agy'), { source: 'managed', copy })
})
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
      assert.match(plan.version, /^\d+\.\d+\.\d+$/)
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

function part(bytes, algorithm = 'sha512') {
  return {
    url: 'https://github.com/ollama/ollama/releases/download/v1.0.0/test.zip',
    [algorithm]: createHash(algorithm).update(bytes).digest('hex'),
    bytes: Buffer.byteLength(bytes),
  }
}
const cut = () => new Response('abc', { headers: { 'Content-Length': '6' } })
const suffix = (prefix = 'bytes 3-5/6') =>
  new Response('def', {
    status: 206,
    headers: { 'Content-Range': prefix, 'Content-Length': '3' },
  })
test('interrupted component downloads resume across attempts and processes, verify all bytes and respect redirects', async (t) => {
  const dir = await sandbox(t)
  const asset = part('abcdef')
  const path = join(dir, 'new')
  const options = { cache: join(dir, 'cache'), retryDelays: [] }
  await assert.rejects(downloadFile(asset, path, { ...options, fetchImpl: async () => cut() }))
  const ranges = [],
    retries = []
  await downloadFile(asset, path, {
    ...options,
    retryDelays: [1],
    retry: (n, at) => {
      if (at) retries.push(n)
    },
    fetchImpl: async (url, { headers }) => {
      ranges.push(new Headers(headers).get('Range'))
      if (ranges.length === 1) return new Response(null, { status: 503 })
      if (url === asset.url) return Response.redirect('https://release-assets.githubusercontent.com/test')
      return suffix()
    },
  })
  assert.deepEqual(ranges, ['bytes=3-', 'bytes=3-', 'bytes=3-'])
  assert.deepEqual(retries, [1])
  assert.equal(await readFile(path, 'utf8'), 'abcdef')
})
test('component retries reject bad offsets, corrupt prefixes and reused content from another pin', async (t) => {
  const dir = await sandbox(t)
  const path = join(dir, 'new')
  const options = { cache: join(dir, 'cache'), retryDelays: [] }
  const load = (bytes, fn) => downloadFile(part(bytes, 'sha256'), path, { ...options, fetchImpl: fn })
  for (const response of [suffix('bytes 2-4/6'), suffix()]) {
    await assert.rejects(load('zzzdef', async () => cut()))
    await assert.rejects(
      load('zzzdef', async () => response),
      { reason: 'verify' },
    )
    assert.deepEqual(await readdir(options.cache), [])
  }
  await assert.rejects(load('abcxyz', async () => cut()))
  let range
  await load('abcdef', async (url, { headers }) => {
    range = new Headers(headers).get('range')
    return new Response('abcdef')
  })
  assert.equal(range, null)
})
test('a stalled component retries while regular progress extends the idle deadline', async (t) => {
  const dir = await sandbox(t)
  const path = join(dir, 'new')
  let attempts = 0
  await downloadFile(part('abcdef'), path, {
    idleMs: 500,
    retryDelays: [1],
    fetchImpl: async (url, { signal }) => {
      if (++attempts === 1) {
        await once(signal, 'abort')
        throw Error('no progress')
      }
      return new Response(
        new ReadableStream({
          async start(c) {
            for (const ch of 'abcdef') {
              c.enqueue(Buffer.from(ch))
              await pause(110)
            }
            c.close()
          },
        }),
      )
    },
  })
  assert.equal(attempts, 2)
  assert.equal(await readFile(path, 'utf8'), 'abcdef')
})
test('shutdown preserves a pinned component prefix, restart retries from disk and explicit discard removes it', async (t) => {
  const root = await sandbox(t)
  const ranges = []
  const begin = { provider: 'ollama', action: 'install' }
  for (const stage of ['close', 'fail', 'cancel']) {
    let open
    const fetchImpl = async (url, { headers }) => {
      ranges.push(new Headers(headers).get('range'))
      if (stage === 'fail') return new Response(null, { status: 503 })
      return new Response(
        new ReadableStream({
          start(c) {
            open = c
            c.enqueue(new Uint8Array(32 * 1024))
          },
        }),
      )
    }
    const { post, setup, poll, state } = await api(t, () => [missing('ollama')], {
      install: (id, options) => installClient(id, { ...options, root, retryDelays: [], fetchImpl }),
    })
    assert.equal((await post(begin)).status, 200)
    const cache = join(root, '.downloads')
    if (stage === 'fail') {
      const failed = await poll('failed')
      assert.equal(failed.setupError, 'network')
      assert.equal(failed.setupCancellable, true)
      assert.equal((await post({ ...begin, action: 'cancel' })).status, 200)
      assert.equal((await state()).setupError, 'cancelled')
    } else {
      for (let i = 0; i < 150; i++) {
        const [file] = await readdir(cache).catch(() => [])
        if (open && file && (await readFile(join(cache, file))).length === 32768) break
        await pause(10)
      }
      assert.ok(open)
      if (stage === 'close') {
        await setup.close()
        assert.equal((await readdir(cache)).length, 1)
        continue
      }
      assert.equal((await post({ ...begin, action: 'cancel' })).status, 200)
      assert.equal((await state()).setupError, 'cancelled')
    }
    assert.deepEqual(
      await readdir(cache).catch((e) => {
        if (e.code === 'ENOENT') return []
        throw e
      }),
      [],
    )
    await setup.close()
  }
  assert.deepEqual(ranges, [null, 'bytes=32768-', null])
})

test('only the active component can be cancelled, even from a second view', async (t) => {
  const gate = Promise.withResolvers()
  const { post, poll, setup } = await api(t, () => [missing()], {
    install: async (id, { signal, progress }) => {
      progress(32)
      gate.resolve()
      await once(signal, 'abort')
      signal.throwIfAborted()
    },
  })
  assert.equal((await post(install)).status, 200)
  await gate.promise
  assert.equal((await poll('installing')).setupCancellable, true)
  assert.equal((await post({ action: 'cancel', provider: 'ollama' })).status, 409)
  assert.equal((await post({ action: 'cancel', provider: 'agy' })).status, 200)
  assert.equal((await poll('failed')).setupError, 'cancelled')
  assert.equal(setup.busy(), false)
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
test('component errors identify the failing stage, never expose raw network messages and respect throttling', async (t) => {
  for (const [kind, expected, attempts] of [
    ['dns', 'dns', 2],
    ['http', 'denied', 1],
    ['busy', 'locked', 0],
    ['limit', 'throttled', 1],
    ['idle', 'timeout', 2],
    ['missing', 'notFound', 1],
    ['connect', 'connect', 2],
  ]) {
    let calls = 0
    const root = await sandbox(t)
    const { post, poll } = await api(t, () => [missing()], {
      root,
      install: async (id, opts) => {
        if (kind === 'busy') throw Object.assign(Error('hidden client path'), { code: 'EBUSY' })
        return installClient(id, {
          ...opts,
          retryDelays: [1],
          fetchImpl: async () => {
            calls++
            if (kind === 'dns' || kind === 'idle' || kind === 'connect')
              throw Object.assign(Error('hidden client path'), {
                cause: {
                  code:
                    kind === 'dns' ? 'ENOTFOUND' : kind === 'idle' ? 'UND_ERR_CONNECT_TIMEOUT' : 'ECONNRESET',
                },
              })
            return new Response(null, {
              status: kind === 'limit' ? 429 : kind === 'missing' ? 404 : 403,
              headers: { 'retry-after': '61' },
            })
          },
        })
      },
    })
    assert.equal((await post(install)).status, 200)
    const row = await poll('failed')
    assert.equal(calls, attempts)
    assert.equal(row.setupInfo?.issue, expected)
    assert.equal(row.setupInfo.attempts.length, attempts)
    if (kind === 'limit') assert.equal(row.setupInfo.waitSeconds, 61)
    assert.doesNotMatch(JSON.stringify(row), /hidden client path/)
  }
})
test('a restarted service can inspect and remove an interrupted pinned component without another download', async (t) => {
  const root = await sandbox(t)
  const first = await api(t, () => [missing()], {
    root,
    install: (id, opts) =>
      installClient(id, {
        ...opts,
        retryDelays: [],
        fetchImpl: async () =>
          new Response(new Uint8Array(65536), {
            headers: { 'content-length': String(packagePlan('agy', 'win32-x64').bytes) },
          }),
      }),
  })
  await first.post(install)
  assert.equal((await first.poll('failed')).setupCancellable, true)
  await first.setup.close()
  const second = await api(t, () => [missing()], { root })
  const info = await second.state()
  assert.equal(info.setupCancellable, true)
  assert.equal(info.setupInfo.received, 65536)
  assert.equal((await second.post({ ...install, action: 'cancel' })).status, 200)
  assert.equal((await second.state()).setupError, 'cancelled')
  assert.deepEqual(await readdir(join(root, '.downloads')).catch(() => []), [])
})
test('failed cleanup remains actionable after a cancelled transfer', async (t) => {
  let locked = true
  const { post, poll, state } = await api(t, () => [missing()], {
    root: await sandbox(t),
    install: async (id, o) => {
      o.onPartial(async () => {
        if (locked) throw Object.assign(Error('busy'), { code: 'EBUSY' })
      })
      o.progress(25, true)
      await once(o.signal, 'abort')
      o.signal.throwIfAborted()
    },
  })
  await post(install)
  await poll('installing')
  const cancel = { ...install, action: 'cancel' }
  await post(cancel)
  const row = await state()
  assert.equal(row.setupCancellable, true)
  assert.equal(row.setupInfo.issue, 'cleanup')
  assert.equal(row.setupPercent, 25)
  locked = false
  assert.equal((await post(cancel)).status, 200)
  assert.equal((await state()).setupError, 'cancelled')
})
