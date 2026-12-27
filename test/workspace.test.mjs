import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { createApp } from '../server/http.mjs'
import { createWorkspace } from '../server/workspace.mjs'

const source = 'original\r\n'
const file = 'main.mjs'
const spec = { prompt: 'Fix a bug', model: 'verified', paths: [file], mode: 'review' }
const edits = [
  { path: file, content: 'fixed\n' },
  { path: 'new.mjs', content: 'export default 1\n' },
]
const answer = (files = edits) => JSON.stringify({ summary: 'Fix the problem', files })

async function project(t, generate, ready = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-workspace-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  await writeFile(join(root, file), source)
  await writeFile(join(root, 'unselected.txt'), 'do not forward')
  const clients = {
    discover: async () => [{ id: 'codex', status: ready ? 'ready' : 'login', verifiedModels: ['verified'] }],
    invoke: t.mock.fn(generate),
  }
  return { root, clients }
}

async function setup(t, generate, ready) {
  const { root, clients } = await project(t, generate, ready)
  const app = createApp(clients, undefined, { resources: () => ({ cores: 4, freeBytes: 2 ** 32 }) })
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

test(
  'two task copies run together, with distinct plans and at most one conflicting approval',
  { timeout: 10000 },
  async (t) => {
    const both = Promise.withResolvers()
    const release = Promise.withResolvers()
    const received = []
    const { root, clients } = await project(t, async ({ prompt }) => {
      received.push(prompt)
      if (received.length === 2) both.resolve()
      await release.promise
      return answer([{ path: file, content: prompt.includes('ALPHA') ? 'first edit' : 'second edit' }])
    })
    const ws = createWorkspace(clients)
    t.after(() => ws.close())
    const request = (action, data) =>
      ws.handle({ language: 'en', action, ...data }, new AbortController().signal)
    const plans = await Promise.all(
      ['ALPHA', 'BETA'].map(async (prompt) => {
        const { id } = await request('open', { path: root })
        const task = {
          id,
          prompt,
          paths: [file],
          mode: 'review',
          steps: [{ provider: 'codex', model: 'verified' }],
          context: { mode: 'smart' },
          limits: { calls: 1 },
        }
        const preview = await request('preview', task)
        return { ...task, stamp: preview.stamp }
      }),
    )
    await assert.rejects(request('develop-v2', { ...plans[1], stamp: plans[0].stamp }))
    await assert.rejects(request('develop-v2', { ...plans[0], limits: { calls: 2 } }))
    assert.equal(received.length, 0)
    const running = plans.map((plan) => request('develop-v2', plan))
    try {
      await both.promise
      for (const prompt of received) assert.ok(prompt.includes('original'))
      await assert.rejects(request('develop-v2', plans[0]), { status: 409 })
      await assert.rejects(request('open', { id: plans[0].id, path: root, replace: true }), { status: 409 })
      assert.equal(await readFile(join(root, file), 'utf8'), source)
    } finally {
      release.resolve()
    }
    const results = await Promise.all(running)
    for (const result of results) {
      assert.equal(result.status, 'pending')
      assert.equal(result.budget.calls, 1)
    }
    const tickets = results.map(({ token }, i) => ({ id: plans[i].id, token }))
    await assert.rejects(request('apply', { ...tickets[0], token: tickets[1].token }))
    const applied = await Promise.allSettled(tickets.map((ticket) => request('apply', ticket)))
    assert.equal(applied.filter((x) => x.status === 'fulfilled').length, 1)
    const winner = applied.findIndex((x) => x.status === 'fulfilled')
    const loser = tickets[1 - winner]
    assert.equal(await readFile(join(root, file), 'utf8'), winner ? 'second edit' : 'first edit')
    assert.equal((await request('recover', loser)).conflict, true)
    assert.equal(ws.hasPending(), true)
    await assert.rejects(request('close', { id: loser.id }))
    await request('discard', loser)
    await request('close', { id: loser.id })
    await request('undo', tickets[winner])
    assert.equal(await readFile(join(root, file), 'utf8'), source)
    assert.equal(received.length, 2)
  },
)

test(
  'concurrent automatic changes revalidate every dependency before either commit',
  { timeout: 10000 },
  async (t) => {
    const both = Promise.withResolvers()
    let calls = 0
    const { root, clients } = await project(t, async ({ prompt }) => {
      if (++calls === 2) both.resolve()
      await both.promise
      const path = prompt.includes('LEFT') ? file : 'other.mjs'
      return answer([{ path, content: 'edited' }])
    })
    await writeFile(join(root, 'other.mjs'), source)
    const workspace = createWorkspace(clients)
    t.after(() => workspace.close())
    const call = (action, data) =>
      workspace.handle({ language: 'en', action, ...data }, new AbortController().signal)
    const runs = await Promise.allSettled(
      ['LEFT', 'RIGHT'].map(async (prompt) => {
        const { id } = await call('open', { path: root })
        return call('run', { ...spec, id, mode: 'auto', prompt, paths: [file, 'other.mjs'] })
      }),
    )
    assert.equal(runs.filter((x) => x.status === 'fulfilled' && x.value.status === 'applied').length, 1)
    assert.equal(runs.filter((x) => x.status === 'rejected').length, 1)
    const updated = await Promise.all([file, 'other.mjs'].map((name) => readFile(join(root, name), 'utf8')))
    assert.deepEqual(updated.sort(), ['edited', source].sort())
    assert.equal(calls, 2)
  },
)

test('parallel verification uses separate candidate files and isolated approvals for the same path', async (t) => {
  const { root, clients } = await project(t, async ({ prompt }) =>
    answer([
      {
        path: file,
        content: prompt.includes('VALID_ONLY') ? 'export const value = 1' : 'export const value =',
      },
    ]),
  )
  const workspace = createWorkspace(clients)
  t.after(() => workspace.close())
  const call = (action, data) =>
    workspace.handle({ action, language: 'en', ...data }, new AbortController().signal)
  const reviews = await Promise.all(
    ['VALID_ONLY', 'INCOMPLETE'].map(async (prompt) => {
      const { id } = await call('open', { path: root })
      const { token } = await call('run', { ...spec, prompt, id })
      return { id, token }
    }),
  )
  const checks = await Promise.all(
    reviews.map((ticket) =>
      call('verify', { ...ticket, confirm: true, checks: [{ kind: 'check', path: file }] }),
    ),
  )
  assert.deepEqual(
    checks.map((c) => c.status),
    ['passed', 'failed'],
  )
  assert.equal(await readFile(join(root, file), 'utf8'), source)
  await assert.rejects(call('apply', reviews[1]))
  await call('apply', reviews[0])
  assert.equal(await readFile(join(root, file), 'utf8'), 'export const value = 1')
  assert.deepEqual((await readdir(root)).sort(), [file, 'unselected.txt'])
})

test('non-overlapping changes on a shared project both apply and can be undone independently', async (t) => {
  const { root, clients } = await project(t, async ({ prompt }) => {
    const first = prompt.includes('ALPHA')
    return answer([{ path: first ? file : 'other.mjs', content: first ? 'a' : 'b' }])
  })
  await writeFile(join(root, 'other.mjs'), source)
  const workspace = createWorkspace(clients)
  t.after(() => workspace.close())
  const call = (action, data) =>
    workspace.handle({ action, language: 'en', ...data }, new AbortController().signal)
  const paths = [file, 'other.mjs']
  const files = () => Promise.all(paths.map((path) => readFile(join(root, path), 'utf8')))
  const edits = await Promise.all(
    ['ALPHA', 'BETA'].map(async (prompt, i) => {
      const { id } = await call('open', { path: root })
      const { token } = await call('run', { ...spec, mode: 'auto', prompt, id, paths: [paths[i]] })
      return { id, token }
    }),
  )
  assert.deepEqual(await files(), ['a', 'b'])
  await call('undo', edits[1])
  assert.deepEqual(await files(), ['a', source])
  await call('undo', edits[0])
  assert.deepEqual(await files(), [source, source])
})

test(
  'workspace capacity cannot evict a running task or any of seven pending proposals',
  { timeout: 10000 },
  async (t) => {
    const start = Promise.withResolvers()
    const finish = Promise.withResolvers()
    const { root, clients } = await project(t, async ({ prompt }) => {
      if (prompt.includes('SLOW')) {
        start.resolve()
        await finish.promise
      }
      return answer()
    })
    const workspace = createWorkspace(clients)
    t.after(() => workspace.close())
    const call = (action, data) =>
      workspace.handle({ language: 'en', action, ...data }, new AbortController().signal)
    const { id } = await call('open', { path: root })
    const first = call('run', { ...spec, id, prompt: 'SLOW' })
    const proposals = []
    try {
      await start.promise
      for (let i = 0; i < 7; i++) {
        const { id } = await call('open', { path: root })
        const { token } = await call('run', { ...spec, id })
        proposals.push({ id, token })
      }
      await assert.rejects(call('open', { path: root }))
    } finally {
      finish.resolve()
    }
    proposals.push({ id, token: (await first).token })
    for (const ticket of proposals) assert.equal((await call('recover', ticket)).conflict, false)
  },
)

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

test('switching folders releases only the replaced review and its desktop update lock', async (t) => {
  const { root, clients } = await project(t, async () => answer())
  const next = join(root, 'other')
  await mkdir(next)
  const workspace = createWorkspace(clients)
  t.after(() => workspace.close())
  const signal = new AbortController().signal
  const call = (action, body) => workspace.handle({ action, language: 'en', ...body }, signal)
  const { id } = await call('open', { path: root })
  const first = await call('run', { id, ...spec })
  const change = { id, replace: true, token: first.token, path: next }
  const cancel = new AbortController()
  const switching = workspace.handle({ action: 'open', language: 'en', ...change }, cancel.signal)
  cancel.abort()
  await assert.rejects(switching, { name: 'AbortError' })
  await assert.rejects(call('open', { ...change, path: join(root, 'missing') }))
  await assert.rejects(call('open', { ...change, token: 'stale' }))
  await assert.rejects(call('open', { ...change, token: undefined }))
  assert.equal(workspace.hasPending(), true)
  const other = await call('open', { id, path: root })
  const second = await call('run', { id: other.id, ...spec })
  const opened = await call('open', change)
  assert.equal(opened.root, next)
  await assert.rejects(call('apply', { id, token: first.token }))
  assert.equal(workspace.hasPending(), true)
  await call('open', { ...change, id: other.id, token: second.token })
  assert.equal(workspace.hasPending(), false)
  assert.equal(await readFile(join(root, file), 'utf8'), source)
})

test('project identity accepts an equivalent path and preserves undo when a switch is declined', async (t) => {
  const { root, post, read } = await setup(t, async () => answer())
  const { token } = await post('run', spec)
  await post('apply', { token })
  const same = { replace: true, keepIfSame: true }
  const opened = await post('open', { ...same, path: root })
  const guard = { ...same, requireProject: opened.projectKey, checkIdentity: true }
  const refreshed = await post('open', { ...guard, path: root + sep })
  assert.equal(refreshed.id, opened.id)
  assert.equal(refreshed.projectKey, opened.projectKey)
  const other = join(root, 'other')
  await mkdir(other)
  await writeFile(join(other, 'other.txt'), 'another project')
  assert.deepEqual(await post('open', { ...guard, path: other }), { differentProject: true })
  await post('open', { ...guard, path: other, checkIdentity: false }, 400)
  await post('undo', { token })
  assert.equal(await read(), source)
})

test('a folder switch tolerates a cleared or expired review and retires the old undo ticket', async (t) => {
  const { root, post, read } = await setup(t, async () => answer())
  const { token } = await post('run', spec)
  await post('apply', { token })
  const next = await post('open', { replace: true, token, path: root })
  await post('undo', { token }, 400)
  assert.equal(await read(), 'fixed\n')
  await post('list', { id: next.id })
  await post('open', { replace: true, token, path: root })
})

test('refresh and explicit local review recovery preserve confirmation and recheck files', async (t) => {
  const { clients, root } = await project(t, async () => answer())
  const dataDir = await mkdtemp(join(tmpdir(), 'review-data-'))
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3 }))
  const signal = new AbortController().signal
  const launch = () => {
    const ws = createWorkspace(clients, undefined, dataDir)
    t.after(() => ws.close())
    const call = (action, body) => ws.handle({ action, language: 'en', ...body }, signal)
    return { ws, call }
  }
  const first = launch()
  const { id } = await first.call('open', { path: root })
  const { token, changes } = await first.call('run', { id, ...spec })
  await assert.rejects(first.call('recover', { id, token: 'wrong' }))
  const refreshed = await first.call('recover', { id, token })
  assert.deepEqual(refreshed.result.changes, changes)
  assert.equal(refreshed.conflict, false)
  assert.equal(first.ws.hasPending(), true)
  const { ticket } = await first.call('park', { id, token })
  const dir = join(dataDir, 'reviews')
  const disk = await readFile(join(dir, (await readdir(dir))[0]))
  assert.equal(disk.includes('original'), false)
  assert.equal(disk.includes('fixed'), false)
  assert.equal(first.ws.hasPending(), true)
  await first.call('discard', { id, token })
  assert.equal(first.ws.hasPending(), false)
  first.ws.close()
  const { ws, call } = launch()
  const other = join(root, 'other')
  await mkdir(other)
  const another = await call('open', { path: other })
  await assert.rejects(call('restore', { id: another.id, ticket }))
  const reopened = await call('open', { path: root })
  const state = { id: reopened.id, ticket }
  await writeFile(join(root, file), 'changed')
  const saved = await call('restore', state)
  assert.equal(saved.conflict, true)
  assert.notEqual(saved.result.token, token)
  assert.equal(ws.hasPending(), true)
  await assert.rejects(call('apply', { ...state, token: saved.result.token }))
  await call('discard', { ...state, token: saved.result.token })
  assert.equal(await readFile(join(root, file), 'utf8'), 'changed')
  await writeFile(join(root, file), source)
  const review = await call('restore', state)
  assert.equal(review.conflict, false)
  assert.equal(await readFile(join(root, file), 'utf8'), source)
  await assert.rejects(call('apply', { ...state, token }))
  await call('apply', { ...state, token: review.result.token })
  await call('forget', state)
  assert.equal(await readFile(join(root, file), 'utf8'), edits[0].content)
  assert.deepEqual(await readdir(dir), [])
  assert.equal(ws.hasPending(), false)
})

test('session capacity never silently discards a pending review in another window', async (t) => {
  const { root, post } = await setup(t, async () => answer())
  const { token } = await post('run', spec)
  const spare = await post('open', { path: root })
  for (let i = 0; i < 7; i++) {
    const { id } = await post('open', { path: root })
    await post('run', { id, ...spec })
  }
  await post('list', { id: spare.id }, 400)
  const rejected = await post('open', { path: root }, 400)
  assert.match(rejected.error, /review/i)
  const zh = await post('open', { path: root, language: 'zh' }, 400)
  assert.match(zh.error, /等待确认/)
  const next = await post('open', { path: root, replace: true, token })
  await post('list', { id: next.id })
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

const pair = [
  { provider: 'codex', model: 'verified' },
  { provider: 'codex', model: '' },
]
const sharedTask = {
  paths: [file],
  prompt: 'Fix a bug',
  mode: 'auto',
  steps: pair,
  team: { lead: 1, reviewer: 1 },
}

test(
  'speed and warm requests require valid input, and warming cannot block a real run',
  { timeout: 5000 },
  async (t) => {
    const { clients, post } = await setup(t, async () => 'ready')
    const started = Promise.withResolvers()
    const finish = Promise.withResolvers()
    clients.warmOllama = t.mock.fn(async (model, signal) => {
      started.resolve({ model, signal })
      return finish.promise
    })
    for (const speed of ['unknown', null, true, ['fast']])
      await post('develop', { ...sharedTask, speed }, 400)
    for (const model of ['', 1, 'bad id', 'x'.repeat(129)]) await post('warm', { model }, 400)
    const model = 'qwen:1.5b'
    await post('warm', { model, id: 'expired' }, 400)
    assert.equal(clients.warmOllama.mock.callCount(), 0)
    assert.equal(clients.invoke.mock.callCount(), 0)
    const warming = post('warm', { model })
    const request = await started.promise
    assert.equal(request.model, model)
    assert.ok(request.signal instanceof AbortSignal)
    try {
      assert.equal((await post('run', { ...spec, mode: 'read' })).summary, 'ready')
    } finally {
      finish.resolve(true)
    }
    assert.deepEqual(await warming, { ready: true })
    assert.equal(clients.invoke.mock.callCount(), 1)
  },
)

test('fast incremental edits still require a current ticket, preserve CRLF and support undo', async (t) => {
  const patch = { path: file, edits: [{ find: 'original\n', replace: 'corrected\n' }] }
  const { post, root, read } = await setup(t, async ({ model }) => (model ? 'First draft' : answer([patch])))
  const task = { ...sharedTask, speed: 'fast', mode: 'review' }
  const pending = await post('develop', task)
  assert.equal(pending.status, 'pending')
  assert.deepEqual(pending.changes, [{ path: file, before: source, after: 'corrected\r\n' }])
  assert.equal(await read(), source)
  await writeFile(join(root, file), 'user edit')
  await post('apply', { token: pending.token }, 400)
  assert.equal(await read(), 'user edit')
  await post('discard', { token: pending.token })
  await writeFile(join(root, file), source)
  const { token } = await post('develop', task)
  await post('apply', { token, changes: edits })
  assert.equal(await read(), 'corrected\r\n')
  await post('undo', { token })
  assert.equal(await read(), source)
})

test('fast mode never falls back to a draft or partially writes a rejected proposal', async (t) => {
  let result
  const { post, read, root, clients } = await setup(t, async ({ model }) => (model ? answer() : result))
  for (result of [
    'incomplete response',
    answer([edits[1], { path: file, edits: [{ find: 'missing text', replace: 'x' }] }]),
    answer([edits[1], { path: 'unselected.txt', edits: [{ find: 'do not forward', replace: 'x' }] }]),
    answer([edits[1], { ...edits[0], edits: [{ find: 'original', replace: 'x' }] }]),
  ]) {
    await post('develop', { ...sharedTask, speed: 'fast' }, 400)
    assert.equal(await read(), source)
    assert.deepEqual((await readdir(root)).sort(), [file, 'unselected.txt'])
    assert.equal(await readFile(join(root, 'unselected.txt'), 'utf8'), 'do not forward')
  }
  assert.equal(clients.invoke.mock.callCount(), 8)
})

const plan = JSON.stringify({
  tasks: [
    { id: 2, task: 'Write tests' },
    { id: 1, task: 'Fix formula' },
  ],
})

test('workspace refuses ambiguous protocols, manual websites, invalid roles and duplicate recipients', async (t) => {
  const { post, clients } = await setup(t, async () => answer())
  await post('run', sharedTask, 400)
  await post('run', { ...spec, provider: 'ollama' }, 400)
  for (const change of [
    { steps: [] },
    { steps: [pair[0]] },
    { steps: [pair[0], pair[0]] },
    { steps: [pair[0], { provider: 'deepseekWeb', model: '' }] },
    { steps: [pair[0], { provider: 'codex', model: 'unknown' }] },
    { steps: [pair[0], null] },
    { steps: [pair[0], { provider: 'codex' }] },
    { team: null },
    { team: { lead: 0, reviewer: 2 } },
    { team: { lead: '1', reviewer: 0 } },
    { provider: 'codex' },
  ])
    await post('develop', { ...sharedTask, ...change }, 400)
  assert.equal(clients.invoke.mock.callCount(), 0)
})

test(
  'stream progress never includes file data, both developers overlap and only the final diff can be applied',
  { timeout: 6000 },
  async (t) => {
    const release = Promise.withResolvers()
    const both = Promise.withResolvers()
    const { request, post, read } = await setup(t, async ({ model, prompt, onUsage }) => {
      const data = JSON.parse(prompt.split('\n').at(-1))
      if (data.members) return plan
      if (data.assignment) {
        if (model) await release.promise
        else both.resolve()
        return model ? 'change A to B' : 'change A to C'
      }
      assert.deepEqual(
        data.contributions.map((p) => p.contribution),
        ['change A to B', 'change A to C'],
      )
      assert.equal(model, '')
      onUsage({ inputTokens: 1, outputTokens: 3 })
      return answer([{ path: file, content: 'merged B+C' }])
    })
    const response = await request('develop', { ...sharedTask, stream: true, mode: 'review' })
    assert.match(response.headers.get('content-type'), /application\/x-ndjson/)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    const head = await reader.read()
    assert.match(head.value, /"phase":"plan"/)
    await both.promise
    assert.equal(await read(), source)
    release.resolve()
    let raw = head.value
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      raw += value
    }
    const events = raw.trim().split('\n').map(JSON.parse)
    const { result } = events.pop()
    assert.equal(events.length, 8)
    assert.doesNotMatch(JSON.stringify(events), /original|main\.mjs|Fix a bug|change A/)
    assert.deepEqual(
      events.filter((e) => e.progress.status === 'running').map((e) => e.progress.phase),
      ['plan', 'develop', 'develop', 'review'],
    )
    assert.equal(result.status, 'pending')
    assert.equal(result.usage, undefined)
    assert.equal(result.reports[1].summary, 'change A to B')
    assert.equal(result.reports[3].summary, 'Fix the problem')
    assert.equal(await read(), source)
    await post('apply', { token: result.token })
    assert.equal(await read(), 'merged B+C')
    await post('undo', { token: result.token })
    assert.equal(await read(), source)
  },
)

test('invalid plans, oversized contributions, invalid reviewer output and off-scope edits fail closed', async (t) => {
  let replies
  const { post, read, clients } = await setup(t, async () => replies.shift())
  for (replies of [
    ['{"tasks":[{"id":1,"task":"solo"}]}'],
    ['{"tasks":[{"id":1,"task":"a"},{"id":1,"task":"b"}]}'],
    [plan, 'ok', 'x'.repeat(256 * 1024)],
    [plan, 'ok', 'ok', 'invalid'],
    [plan, 'ok', 'ok', answer([{ path: 'unselected.txt', content: 'x' }])],
  ]) {
    const count = replies.length
    const previous = clients.invoke.mock.callCount()
    await post('develop', sharedTask, 400)
    assert.equal(clients.invoke.mock.callCount() - previous, count)
    assert.equal(await read(), source)
  }
  replies = [plan, 'ok', 'ok', answer([{ path: file, content: null }])]
  const pending = await post('develop', sharedTask)
  assert.equal(pending.status, 'pending')
  assert.equal(await read(), source)
})

test(
  'a failed collaborator cancels other calls and returns a safe error on the live stream',
  { timeout: 5000 },
  async (t) => {
    const peer = Promise.withResolvers()
    let cancelled = false
    const { request, clients, read } = await setup(t, async ({ prompt, model, signal }) => {
      if (prompt.includes('"members"')) return plan
      if (!model) {
        await peer.promise
        throw Error('private model failure text')
      }
      peer.resolve()
      await once(signal, 'abort')
      cancelled = true
      return answer()
    })
    const stream = await request('develop', { ...sharedTask, stream: true })
    const raw = await stream.text()
    assert.doesNotMatch(raw, /private model failure text|"result"|original/)
    assert.match(JSON.parse(raw.trim().split('\n').at(-1)).error, /failed/i)
    assert.equal(cancelled, true)
    assert.equal(clients.invoke.mock.callCount(), 3)
    assert.equal(await read(), source)
  },
)

test('a changed dependency invalidates a team edit both during development and before confirmation', async (t) => {
  const dependency = 'rates.json'
  let during = true
  const { root, post, read } = await setup(t, async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1))
    if (data.members) return plan
    if (data.assignment) return 'proposed'
    if (during) await writeFile(join(root, dependency), '{}')
    return answer()
  })
  const task = { ...sharedTask, paths: [file, dependency] }
  await writeFile(join(root, dependency), '{"rate":1}')
  await post('develop', task, 400)
  during = false
  const { token } = await post('develop', { ...task, mode: 'review' })
  await writeFile(join(root, dependency), '{"rate":2}')
  await post('apply', { token }, 400)
  await post('discard', { token })
  assert.equal(await read(), source)
})
