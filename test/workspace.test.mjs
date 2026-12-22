import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from '../server/http.mjs'

const source = 'original\r\n'
const file = 'main.mjs'
const spec = { prompt: 'Fix a bug', model: 'verified', paths: [file], mode: 'review' }
const edits = [
  { path: file, content: 'fixed\n' },
  { path: 'new.mjs', content: 'export default 1\n' },
]
const answer = (files = edits) => JSON.stringify({ summary: 'Fix the problem', files })

async function setup(t, generate, ready = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-workspace-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  await writeFile(join(root, file), source)
  await writeFile(join(root, 'unselected.txt'), 'do not forward')
  const clients = {
    discover: async () => [{ id: 'codex', status: ready ? 'ready' : 'login', verifiedModels: ['verified'] }],
    invoke: t.mock.fn(generate),
  }
  const app = createApp(clients)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  let id
  const request = (action, body = {}, headers = {}, signal) =>
    fetch(origin + '/api/workspace', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-local-client': '1', ...headers },
      body: JSON.stringify({ language: 'en', id, action, ...body }),
      signal,
    })
  const post = async (action, body, status = 200) => {
    const r = await request(action, body)
    const json = await r.json()
    assert.equal(r.status, status, json.error)
    return json
  }
  const folder = await post('open', { path: root })
  id = folder.id
  return { root, request, post, clients, read: () => readFile(join(root, file), 'utf8') }
}

test('workspace uses the local origin gate, a per-project ticket and a verified Codex account', async (t) => {
  const { request, post, clients } = await setup(t, async () => answer())
  assert.equal((await request('list', {}, { origin: 'https://foreign.invalid' })).status, 403)
  assert.equal((await request('list', {}, { 'x-local-client': '' })).status, 403)
  await post('list', { id: 'no-session' }, 400)
  await post('read', { path: '../main.mjs' }, 400)
  await post('run', { ...spec, model: 'unknown' }, 400)
  await post('run', { ...spec, mode: 'admin' }, 400)
  await post('run', { ...spec, paths: ['missing.txt'] }, 400)
  await post('terminal', { kind: 'run', path: file }, 400)
  assert.equal(clients.invoke.mock.callCount(), 0)
  const loggedOut = await setup(t, async () => answer(), false)
  await loggedOut.post('run', spec, 400)
  assert.equal(loggedOut.clients.invoke.mock.callCount(), 0)
})

test('read mode sends only selected text and ignores any proposed changes or tools', async (t) => {
  const { post, read, root } = await setup(t, async ({ provider, model, prompt, onUsage }) => {
    assert.equal(provider, 'codex')
    assert.equal(model, 'verified')
    assert.ok(prompt.includes('original'))
    for (const forbidden of ['do not forward', 'unselected.txt', root]) assert.ok(!prompt.includes(forbidden))
    onUsage({ inputTokens: 21, outputTokens: 8 })
    return answer()
  })
  const result = await post('run', { ...spec, mode: 'read' })
  assert.equal(result.status, 'answered')
  assert.deepEqual(result.changes, [])
  assert.equal(result.token, undefined)
  assert.deepEqual(result.usage, { inputTokens: 21, outputTokens: 8 })
  assert.equal(await read(), source)
  assert.deepEqual((await readdir(root)).sort(), [file, 'unselected.txt'])
})

test('review, discard, confirm only the server proposal, and undo the latest write exactly once', async (t) => {
  const { post, root, read } = await setup(t, async () => answer())
  const first = await post('run', spec)
  assert.equal(first.status, 'pending')
  assert.equal(await read(), source)
  await post('run', spec, 400)
  await post('discard', { token: first.token })
  await post('apply', { token: first.token }, 400)
  const { token } = await post('run', spec)
  const other = await post('open', { path: root })
  await post('apply', { id: other.id, token }, 400)
  await post('apply', { token, changes: [{ path: 'unselected.txt', after: 'untrusted' }] })
  assert.equal(await read(), 'fixed\n')
  assert.equal((await post('read', { path: 'unselected.txt' })).content, 'do not forward')
  assert.equal((await post('read', { path: 'new.mjs' })).content, 'export default 1\n')
  await post('apply', { token }, 400)
  await post('undo', { token })
  assert.equal(await read(), source)
  await post('undo', { token }, 400)
  assert.deepEqual((await post('list')).files, [file, 'unselected.txt'])
})

test('automatic writing does not silently delete and rollback preserves an intervening edit', async (t) => {
  let files = edits
  const { post, root, read } = await setup(t, async () => answer(files))
  const auto = await post('run', { ...spec, mode: 'auto', model: '' })
  assert.equal(auto.status, 'applied')
  assert.equal(await read(), 'fixed\n')
  files = [{ path: file, content: null }]
  const deletion = await post('run', { ...spec, mode: 'auto' })
  assert.equal(deletion.status, 'pending')
  assert.equal(await read(), 'fixed\n')
  await post('discard', { token: deletion.token })
  await writeFile(join(root, 'new.mjs'), 'manual changes')
  await post('undo', { token: auto.token }, 400)
  assert.equal(await read(), 'fixed\n')
  assert.equal(await readFile(join(root, 'new.mjs'), 'utf8'), 'manual changes')
})

test('untrusted model output cannot target unselected files or escape the workspace', async (t) => {
  let response
  const { post, root, read } = await setup(t, async () => response)
  for (response of [
    'not a proposal',
    answer([{ path: 'unselected.txt', content: 'overwrite' }]),
    answer([{ path: '../other.txt', content: 'out' }]),
    answer([{ path: '.env', content: 'private' }]),
    answer([
      { path: file, content: 'a' },
      { path: file, content: 'b' },
    ]),
    answer([{ path: file, content: 42 }]),
    answer([{ path: file, content: 'x'.repeat(131073) }]),
    answer([{ path: 'missing.mjs', content: null }]),
  ])
    await post('run', { ...spec, mode: 'auto' }, 400)
  assert.equal(await read(), source)
  assert.equal(await readFile(join(root, 'unselected.txt'), 'utf8'), 'do not forward')
})

test('review and auto-write detect external changes made while Codex is working', async (t) => {
  const { post, root, read } = await setup(t, async () => {
    await writeFile(join(root, file), 'external')
    return answer()
  })
  for (const mode of ['review', 'auto']) {
    await writeFile(join(root, file), source)
    await post('run', { ...spec, mode }, 400)
    assert.equal(await read(), 'external')
    assert.deepEqual((await post('list')).files, [file, 'unselected.txt'])
  }
})

test(
  'a disconnected browser aborts Codex and a late reply never reaches disk',
  { timeout: 6000 },
  async (t) => {
    const started = Promise.withResolvers()
    const stopped = Promise.withResolvers()
    const { read, post, request } = await setup(t, async ({ signal }) => {
      started.resolve()
      await once(signal, 'abort')
      stopped.resolve()
      return answer()
    })
    const controller = new AbortController()
    const running = request('run', { ...spec, mode: 'auto' }, {}, controller.signal)
    await started.promise
    await post('run', spec, 409)
    controller.abort()
    await assert.rejects(running, { name: 'AbortError' })
    await stopped.promise
    await post('list')
    assert.equal(await read(), source)
  },
)
