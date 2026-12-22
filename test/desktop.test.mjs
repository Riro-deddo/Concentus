import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { createApp } from '../server/http.mjs'

const headers = { 'x-local-client': '1' }
const desktop = 'x-concentus-desktop'
const task = { mode: 'single', prompt: 'Example', steps: [{ provider: 'codex' }] }

test('desktop authorizes every API route without forwarding its key to a provider or the page', async (t) => {
  const secret = 'ab'.repeat(32)
  const invoke = t.mock.fn(async () => 'Done')
  const server = createApp({ invoke }, undefined, { desktopSecret: secret })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.emit('shutdown')
    server.close()
    server.closeAllConnections()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const post = (extra) =>
    fetch(base + '/api/run', {
      method: 'POST',
      headers: { ...headers, origin: base, 'content-type': 'application/json', ...extra },
      body: JSON.stringify(task),
    })
  for (const path of ['clients', 'watch', 'catalog', 'publisher-icons']) {
    const response = await fetch(base + '/api/' + path, { headers })
    assert.equal(response.status, 403)
  }
  for (const extra of [
    {},
    { [desktop]: 'x' },
    { [desktop]: 'aa'.repeat(32) },
    { [desktop]: secret, origin: 'https://other.invalid' },
    { [desktop]: secret, 'x-local-client': '0' },
  ]) {
    assert.equal((await post(extra)).status, 403)
  }
  assert.equal(invoke.mock.callCount(), 0)
  const response = await post({ [desktop]: secret })
  assert.equal(response.status, 200)
  const body = await response.text()
  assert.match(body, /Done/)
  assert.equal(invoke.mock.callCount(), 1)
  assert.ok(!JSON.stringify(invoke.mock.calls[0].arguments).includes(secret))
  assert.ok(!body.includes(secret))
})

test('WebKit exchanges a native launch header for a private per-launch API cookie', async (t) => {
  const { app } = await fixture(t)
  const { createApp } = await import(pathToFileURL(join(app, 'server', 'http.mjs')))
  assert.throws(() => createApp({}, undefined, { webKit: true }))
  const key = 'de'.repeat(32)
  const start = async () => {
    const server = createApp({ discover: async () => [] }, undefined, { webKit: true, desktopSecret: key })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.close()
      server.closeAllConnections()
    })
    return 'http://127.0.0.1:' + server.address().port
  }
  const base = await start()
  const blocked = await fetch(base)
  assert.equal(blocked.status, 403)
  assert.equal(blocked.headers.get('set-cookie'), null)
  const first = await fetch(base, { headers: { [desktop]: key } })
  assert.equal(first.status, 200)
  const entry = first.headers.get('set-cookie')
  assert.match(entry, /^ConcentusSession=[a-f0-9]{64}; Path=\/api\/; HttpOnly; SameSite=Strict$/)
  assert.ok(!entry.includes(key))
  const cookie = entry.split(';')[0]
  const get = (host, extra) => fetch(host + '/api/clients', { headers: { ...headers, ...extra } })
  for (const bad of [
    {},
    { [desktop]: key },
    { cookie: 'X' + cookie },
    { cookie, origin: 'https://other.invalid' },
  ]) {
    assert.equal((await get(base, bad)).status, 403)
  }
  const authorized = await get(base, { cookie: 'other=1; ' + cookie })
  assert.equal(authorized.status, 200)
  assert.equal((await authorized.json()).desktop, true)
  const post = await fetch(base + '/api/clients/refresh', {
    method: 'POST',
    headers: { ...headers, cookie, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ accounts: false }),
  })
  assert.equal(post.status, 200)
  assert.equal((await get(await start(), { cookie })).status, 403)
})

test('only fingerprinted build assets are cached and local icons keep their MIME type', async (t) => {
  const { app, start } = await fixture(t)
  const directory = join(app, 'dist', 'assets')
  await mkdir(directory)
  const { result } = await start()
  const base = 'http://127.0.0.1:' + result.port
  const bytes = Buffer.from([0, 128, 255, 1])
  for (const [extension, type] of [
    ['svg', 'image/svg+xml; charset=utf-8'],
    ['png', 'image/png'],
    ['webp', 'image/webp'],
    ['js', 'text/javascript; charset=utf-8'],
    ['css', 'text/css; charset=utf-8'],
  ]) {
    const name = 'brand-icon-B_x9-f8J.' + extension
    await writeFile(join(directory, name), bytes)
    const res = await fetch(base + '/assets/' + name)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), type)
    assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes)
  }
  await writeFile(join(directory, 'plain.svg'), bytes)
  await writeFile(join(app, 'dist', 'mark.svg'), bytes)
  for (const [path, status] of [
    ['/', 200],
    ['/mark.svg', 200],
    ['/assets/plain.svg', 200],
    ['/assets/missing-012abcde.png', 404],
    ['/assets/invalid-012abcde.html', 403],
    ['/assets/nested/invalid-012abcde.webp', 403],
    ['/api/clients', 403],
  ]) {
    const res = await fetch(base + path)
    assert.equal(res.status, status, path)
    assert.equal(res.headers.get('cache-control'), 'no-store', path)
    await res.body.cancel()
  }
})

// Build a tiny independent installation, including on source-only CI where
// dist/ does not exist. No CLI or account discovery is requested in these tests.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'concentus-desktop-'))
  const children = []
  t.after(async () => {
    for (const { child, closed } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await closed
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const app = join(root, 'app')
  const data = join(root, '和声 data')
  for (const path of ['server', 'shared'])
    await cp(new URL('../' + path, import.meta.url), join(app, path), { recursive: true })
  await mkdir(join(app, 'dist'))
  await writeFile(join(app, 'dist', 'index.html'), '<p>Concentus</p>')
  await writeFile(join(app, 'dist', 'publishers.json'), '["openai"]')
  async function start(file = 'desktop', dataDir = data) {
    const child = spawn(process.execPath, [join(app, 'server', file + '.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        CONCENTUS_OFFLINE: '1',
        CONCENTUS_DESKTOP_DATA: dataDir,
        PORT: file === 'desktop' ? '-1' : '0',
      },
      windowsHide: true,
    })
    const closed = once(child, 'close')
    children.push({ child, closed })
    let out = '',
      err = ''
    const ready = Promise.withResolvers()
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk
      if (out.includes('\n')) ready.resolve()
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      err += chunk
    })
    await Promise.race([ready.promise, closed])
    const first = out.split('\n')[0]
    assert.ok(first, 'Missing launcher response')
    return {
      result: file === 'desktop' ? JSON.parse(first) : first,
      async stop(code = 0) {
        if (file === 'index') child.kill()
        else if (!code) child.stdin.end()
        const [exit] = await closed
        if (file === 'desktop') {
          assert.equal(exit, code)
          assert.equal(out.trim().split('\n').length, 1)
          assert.equal(err, '')
        }
      },
    }
  }
  return { app, data, start }
}

test(
  'closing desktop stdin frees the exact saved origin and relaunch rotates its in-memory secret',
  { timeout: 20000 },
  async (t) => {
    const { app, data, start } = await fixture(t)
    const first = await start()
    const { port, secret } = first.result
    assert.deepEqual(Object.keys(first.result).sort(), ['port', 'secret'])
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
    assert.match(secret, /^[0-9a-f]{64}$/)
    const url = 'http://127.0.0.1:' + port
    const portFile = join(data, 'service-port')
    assert.equal(await readFile(portFile, 'utf8'), String(port))
    assert.deepEqual(await readdir(data), ['service-port'])
    assert.equal(await (await fetch(url)).text(), '<p>Concentus</p>')
    const read = (key, path = 'catalog') =>
      fetch(url + '/api/' + path, {
        headers: { ...headers, [desktop]: key, connection: 'close' },
      })
    const catalog = await (await read(secret)).json()
    assert.equal(catalog.offline, true)
    assert.deepEqual(catalog.issues, [])
    const second = await start()
    assert.deepEqual(second.result, { error: 'PORT_IN_USE' })
    await second.stop(1)
    assert.equal((await read(secret)).status, 200)
    // A manual handoff waits indefinitely for input. Closing the host must
    // still cancel the outstanding request and release the saved port.
    const waiting = await fetch(url + '/api/workflow', {
      method: 'POST',
      headers: { ...headers, origin: url, [desktop]: secret, 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'relay',
        prompt: 'Test handoff',
        steps: [{ provider: 'deepseekWeb' }, { provider: 'moonshotWeb' }],
        tokenLimit: 512,
      }),
    })
    assert.equal(waiting.status, 200)
    const reader = waiting.body.pipeThrough(new TextDecoderStream()).getReader()
    let messages = ''
    while (!messages.includes('"handoff"')) {
      const { value, done } = await reader.read()
      assert.equal(done, false)
      messages += value
    }
    assert.ok(!messages.includes(secret))
    await first.stop()
    await reader.cancel().catch(() => {})
    // Hook both independent data files without needing any network access.
    await writeFile(join(data, 'catalog-v1.json'), 'invalid')
    await writeFile(join(data, 'publisher-icons-v1.json'), 'invalid')
    const next = await start()
    assert.equal(next.result.port, port)
    assert.notEqual(next.result.secret, secret)
    assert.equal((await read(secret)).status, 403)
    const restored = await (await read(next.result.secret)).json()
    assert.match(restored.issues.join(''), /缓存/)
    assert.match(restored.iconSync.issue, /缓存/)
    await next.stop()
    assert.ok(!(await readdir(app)).includes('.concentus'))
  },
)

test(
  'a malformed desktop profile never silently moves history or prints a path',
  { timeout: 12000 },
  async (t) => {
    const { data, start } = await fixture(t)
    const portFile = join(data, 'service-port')
    await mkdir(data)
    await writeFile(portFile, '65536')
    for (const dir of [data, portFile, 'relative path', '']) {
      const session = await start('desktop', dir)
      assert.deepEqual(session.result, { error: 'START_FAILED' })
      await session.stop(1)
    }
    assert.equal(await readFile(portFile, 'utf8'), '65536')
  },
)

test(
  'the ordinary browser launcher still accepts unauthenticated local catalog requests',
  { timeout: 12000 },
  async (t) => {
    const { start } = await fixture(t)
    const browser = await start('index')
    const base = browser.result.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    assert.ok(base)
    const res = await fetch(base + '/api/catalog', { headers })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).offline, true)
    await browser.stop()
  },
)
