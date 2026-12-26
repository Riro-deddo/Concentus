import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, readFile, rm, realpath, rename, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createWorkspace } from '../server/workspace.mjs'
import { randomUUID } from 'node:crypto'
import { exportKind, taskMarker } from '../shared/export-kind.mjs'
import { cleanReviews, saveReview, requireReviewCheck } from '../server/workspace-reviews.mjs'

test('task markers work across locales and ordinary Concentus documents are not mislabeled', () => {
  assert.equal(exportKind('meeting.md', '# Concentus · Engineering\n## Introductions'), undefined)
  assert.equal(exportKind('meeting.md', '# Concentus · Engineering\n## Offline demo'), undefined)
  assert.equal(exportKind('meeting.md', '# Concentus · 工程设计\n## 执行记录'), 'task')
  assert.equal(exportKind('meeting.md', '\uFEFF' + taskMarker + '\r\n# 自定义标题'), 'task')
  assert.equal(exportKind('Concentus-1234567890123.md', 'ordinary content'), 'task')
})

async function fixture(t, after = 'export const total = 2', privacyRisk, privacy = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'concentus-preview-')))
  const root = join(dir, 'project')
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  await mkdir(root)
  const original = 'export const total = 1'
  const file = join(root, 'sum.mjs')
  await writeFile(file, original)
  await writeFile(join(root, 'notes.md'), 'do not send')
  const invoke = t.mock.fn(async ({ prompt }) => {
    assert.ok(prompt.includes(original))
    assert.doesNotMatch(prompt, /notes\.md|do not send/)
    return JSON.stringify({ summary: 'Updated', files: [{ path: 'sum.mjs', content: after }] })
  })
  const discover = t.mock.fn(async () => [{ id: 'codex', status: 'ready', verifiedModels: ['coder'] }])
  const workspace = createWorkspace({ discover, invoke, privacyRisk, ...privacy }, undefined, dir)
  t.after(() => workspace.close())
  let id
  const request = (action, data = {}, emit) =>
    workspace.handle({ action, language: 'en', id, ...data }, new AbortController().signal, emit)
  const open = async () => {
    id = (await request('open', { path: root })).id
  }
  await open()
  const spec = {
    mode: 'review',
    speed: 'balanced',
    prompt: 'fix',
    paths: ['sum.mjs', 'notes.md'],
    steps: [{ provider: 'codex', model: 'coder' }],
    context: { mode: 'smart', excluded: ['notes.md'] },
    limits: { calls: 1 },
  }
  const preview = await request('preview', spec)
  const run = (changes) => request('develop-v2', { ...spec, stamp: preview.stamp, ...changes })
  return { root, original, file, spec, invoke, discover, preview, run, open, request, dir }
}

test('exports require individual, current approval even when renamed or opened from older clients', async (t) => {
  const { root, request, invoke, spec } = await fixture(t)
  const files = {
    'Concentus-history-2026-03-04 (1).json': ['history', 'synthneedle'],
    'renamed.txt': ['history', JSON.stringify({ format: 'concentus-history-v2', runs: ['synthneedle'] })],
    'isolation.json': ['isolated', JSON.stringify({ isolated: ['synthneedle'] })],
    'health.json': [
      'diagnostics',
      JSON.stringify({
        schema: 1,
        version: '1',
        platform: 'test',
        clients: [],
        storage: {},
        scans: [],
        updates: {},
        note: 'synthneedle',
      }),
    ],
    'task.md': ['task', '# Concentus · synthneedle\n## Execution log\n'],
    'english.md': ['task', '# Concentus · Parallel · Offline demo\r\n\r\nsynthneedle'],
    'chinese.md': ['task', '# Concentus · 并行协作 · 离线演练\n\nsynthneedle'],
    'marked.md': ['task', '# Concentus · 任务\n\n' + taskMarker + '\n\nsynthneedle'],
  }
  const paths = Object.keys(files)
  for (const [name, [, content]] of Object.entries(files)) await writeFile(join(root, name), content)
  await writeFile(join(root, 'history.json'), '{"ordinary":"synthneedle"}')
  const listed = await request('list')
  assert.deepEqual(
    Object.fromEntries(listed.exports.map(({ path, kind }) => [path, kind])),
    Object.fromEntries(paths.map((p) => [p, files[p][0]])),
  )
  const { suggestions } = await request('suggest', {
    prompt: 'synthneedle ' + paths.join(' '),
    paths: [],
    excluded: [],
  })
  assert.ok(suggestions.some((s) => s.path === 'history.json'))
  assert.ok(suggestions.every((s) => !paths.includes(s.path)))
  const selected = await request('suggest', { prompt: 'synthneedle', paths, excluded: [] })
  assert.equal(
    selected.selectedBytes,
    Object.values(files).reduce((n, [, text]) => n + Buffer.byteLength(text), 0),
  )
  const plan = { ...spec, paths: ['sum.mjs', ...paths], context: { mode: 'smart' } }
  const preview = await request('preview', plan)
  assert.deepEqual(preview.exports.map((f) => f.path).sort(), [...paths].sort())
  assert.doesNotMatch(JSON.stringify(preview), /synthneedle/)
  const run = (approvedExports) => request('develop-v2', { ...plan, stamp: preview.stamp, approvedExports })
  await assert.rejects(run(), { en: /Approve each/ })
  await assert.rejects(run(paths.slice(1)), { en: /Approve each/ })
  await assert.rejects(run([...paths.slice(1), paths[1]]), { en: /Approve each/ })
  await assert.rejects(
    request('develop', {
      mode: spec.mode,
      prompt: spec.prompt,
      steps: spec.steps,
      paths,
      approvedExports: paths,
    }),
    { en: /Approve each/ },
  )
  await writeFile(join(root, paths[0]), 'changed')
  await assert.rejects(run(paths), { en: /changed/i })
  assert.equal(invoke.mock.callCount(), 0)
  await writeFile(join(root, paths[0]), files[paths[0]][1])
  await run(paths)
  assert.equal(invoke.mock.callCount(), 1)
})

test('workspace flags proxy identifiers in included files and expires approvals after settings change', async (t) => {
  let version = 'first'
  const { preview, invoke, run, spec, request } = await fixture(t, undefined, undefined, {
    privacyIdentity: (text) => text.includes('total = 1') || text.includes('do not send'),
    privacyRevision: () => version,
  })
  assert.deepEqual(preview.fileRisks, [{ path: 'sum.mjs', risks: ['identity'] }])
  assert.doesNotMatch(JSON.stringify(preview), /total = 1|do not send/)
  version = 'second'
  await assert.rejects(run(), { en: /settings changed/ })
  assert.equal(invoke.mock.callCount(), 0)
  const next = await request('preview', spec)
  await run({ stamp: next.stamp })
  assert.equal(invoke.mock.callCount(), 1)
})

test('workspace rejects known credentials on file read, preview, model dispatch and streamed replies', async (t) => {
  const secret = 'fixture-only-value'
  const { root, file, original, spec, invoke, request, preview } = await fixture(t, undefined, (text) =>
    text.includes(secret),
  )
  await writeFile(join(root, secret + '.md'), 'a fixture')
  assert.ok(!JSON.stringify(await request('list')).includes(secret))
  const suggestions = await request('suggest', { prompt: secret, paths: [], excluded: [] })
  assert.ok(!JSON.stringify(suggestions).includes(secret))
  await writeFile(file, secret)
  await assert.rejects(request('read', { path: 'sum.mjs' }), { en: /credential/ })
  await assert.rejects(request('preview', spec), { en: /credential/ })
  await writeFile(file, original)
  await assert.rejects(request('preview', { ...spec, prompt: secret }), { en: /credential/ })
  assert.equal(invoke.mock.callCount(), 0)
  invoke.mock.mockImplementation(async ({ onDelta }) => {
    onDelta('ordinary')
    onDelta(secret.slice(0, -3))
    onDelta(secret.slice(-3) + ' '.repeat(130))
    return 'ordinary' + secret
  })
  const events = []
  await assert.rejects(
    request('develop-v2', { ...spec, stamp: preview.stamp, stream: true }, (e) => events.push(e)),
    { en: /credential/ },
  )
  const combined = events.map((e) => e.delta).join('')
  assert.match(combined, /ordinary/)
  assert.ok(!combined.includes(secret))
  assert.equal(await readFile(file, 'utf8'), original)
})

test('decoded edits are checked again before automatic writes or snapshots', async (t) => {
  const key = 'fixture-opaque'
  const { file, original, spec, invoke, request } = await fixture(t, undefined, (text) => text.includes(key))
  const plan = { ...spec, mode: 'auto' }
  const { stamp } = await request('preview', plan)
  invoke.mock.mockImplementation(async () =>
    JSON.stringify({ summary: 'safe', files: [{ path: 'sum.mjs', content: key }] }).replace(
      key,
      'fixture\\u002dopaque',
    ),
  )
  await assert.rejects(request('develop-v2', { ...plan, stamp }), { en: /credential/ })
  assert.equal(await readFile(file, 'utf8'), original)
})

test('privacy preview flags only included files and returns no file or memory excerpts', async (t) => {
  const { root, file, spec, request, invoke } = await fixture(t)
  await writeFile(file, 'internal-marker 2026-07-04T11:45:00+08:00')
  await writeFile(join(root, 'notes.md'), 'secret-marker http://192.168.1.1/')
  const response = await request('preview', spec)
  assert.deepEqual(response.fileRisks, [{ path: 'sum.mjs', risks: ['timezone'] }])
  assert.doesNotMatch(JSON.stringify(response), /marker|08:00|192\.168/)
  await writeFile(file, 'export const total = 1')
  assert.equal((await request('preview', spec)).fileRisks, undefined)
  await assert.rejects(request('develop-v2', { ...spec, stamp: response.stamp }), { en: /changed/i })
  assert.equal(invoke.mock.callCount(), 0)
})

test('a recheck cannot extend the seven-day retention of a parked proposal', async (t) => {
  const { dir } = await fixture(t)
  const start = Date.now() - 6 * 86400000
  let day = 0
  t.mock.method(Date, 'now', () => start + day * 86400000)
  const ticket = await saveReview(dir, 'example', { summary: 'test' })
  await saveReview(dir, 'example', { summary: 'control' })
  day = 6
  await requireReviewCheck(dir, 'example', ticket, 'one', { checks: [], paths: [] })
  await cleanReviews(dir)
  assert.equal((await readdir(join(dir, 'reviews'))).length, 2)
  day = 8
  await cleanReviews(dir)
  assert.deepEqual(await readdir(join(dir, 'reviews')), [])
})

for (const mode of ['review', 'auto'])
  test(mode + ' recovery preserves approved scope, limits and accounting through undo', async (t) => {
    const { request, spec, invoke, discover, file, original } = await fixture(t)
    discover.mock.mockImplementation(async () => [
      { id: 'ollama', status: 'ready', models: ['coder:7b'], verifiedModels: ['coder:7b'] },
    ])
    const body = {
      ...spec,
      mode,
      steps: [{ provider: 'ollama', model: 'coder:7b' }],
      context: { ...spec.context, localOnly: ['sum.mjs'] },
    }
    const { stamp } = await request('preview', body)
    const requestId = randomUUID()
    const result = await request('develop-v2', { ...body, stamp, requestId })
    const receiptId = mode === 'auto' ? requestId : randomUUID()
    if (mode === 'review') await request('apply', { requestId: receiptId, token: result.token })
    const saved = await request('recover', { receiptId })
    assert.deepEqual(saved.selected, body.paths)
    assert.deepEqual(saved.context.localOnly, ['sum.mjs'])
    assert.deepEqual(saved.context.excluded, ['notes.md'])
    assert.deepEqual(saved.limits, body.limits)
    assert.deepEqual(saved.result.reports, result.reports)
    assert.equal(saved.result.budget.calls, 1)
    assert.ok(saved.result.durationMs >= 0)
    const undo = randomUUID()
    await request('undo', { requestId: undo, token: result.token })
    assert.equal((await request('recover', { receiptId: undo })).operation, 'undo')
    await assert.rejects(request('recover', { receiptId }))
    assert.equal(invoke.mock.callCount(), 1)
    assert.equal(await readFile(file, 'utf8'), original)
  })

test('receipt recovery for saved reviews, discards and snapshots is read-only', async (t) => {
  const { run, request, file, original, invoke } = await fixture(t)
  const review = await run()
  const recover = async (action, data) => {
    const requestId = randomUUID()
    const response = await request(action, { ...data, requestId })
    const saved = await request('recover', { receiptId: requestId })
    await assert.rejects(request(action, { ...data, requestId }))
    return { response, saved }
  }
  const { response, saved } = await recover('park', { token: review.token })
  assert.equal(saved.savedTicket, response.ticket)
  assert.equal(saved.result.token, review.token)
  assert.equal((await recover('discard', { token: review.token })).saved.operation, 'discard')
  const restored = await recover('restore', response)
  const token = restored.saved.result.token
  assert.equal(token, restored.response.result.token)
  await request('apply', { token })
  const snapshot = (await request('snapshots')).entries[0].id
  const { saved: reset } = await recover('snapshot-restore', { snapshot, paths: ['sum.mjs'], confirm: true })
  assert.equal(reset.operation, 'snapshot-restore')
  assert.equal(reset.count, 1)
  await assert.rejects(request('undo', { token }))
  assert.equal(
    (await recover('snapshot-delete', { snapshot, confirm: true })).saved.operation,
    'snapshot-delete',
  )
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(invoke.mock.callCount(), 1)
})

test('a verification started after parking also blocks earlier windows and reopened tickets', async (t) => {
  const { root, dir, file, original, run, request } = await fixture(t)
  await writeFile(
    join(root, 'sum.test.mjs'),
    "import { total } from './sum.mjs'; if (total !== 1) throw Error()",
  )
  const review = await run()
  const saved = await request('park', { token: review.token })
  assert.deepEqual(await request('park', { token: review.token }), saved)
  await request('discard', { token: review.token })
  const { result } = await request('restore', saved)
  assert.equal(result.verification, undefined)
  const extra = await request('open', { path: root })
  const second = await request('restore', { id: extra.id, ...saved })
  const third = await request('open', { path: root })
  const stale = await request('restore', { id: third.id, ...saved })
  const verification = await request('verify', {
    token: result.token,
    confirm: true,
    checks: [{ kind: 'test', path: 'sum.test.mjs' }],
  })
  assert.equal(verification.status, 'failed')
  await assert.rejects(request('apply', { id: third.id, token: stale.result.token }))
  const refreshed = await request('recover', { id: extra.id, token: second.result.token })
  assert.equal(refreshed.result.verification.status, 'interrupted')
  await assert.rejects(request('apply', { id: extra.id, token: second.result.token }))
  await request('discard', { token: result.token })
  const restarted = createWorkspace({}, undefined, dir)
  t.after(() => restarted.close())
  const signal = new AbortController().signal
  const { id } = await restarted.handle({ action: 'open', language: 'en', path: root }, signal)
  const call = (action, body) => restarted.handle({ id, action, language: 'en', ...body }, signal)
  const reopened = (await call('restore', saved)).result
  assert.equal(reopened.verification.status, 'interrupted')
  assert.deepEqual(reopened.verificationPlan.checks, [{ kind: 'test', path: 'sum.test.mjs' }])
  const { token } = reopened
  await assert.rejects(
    call('verify', { token, confirm: true, checks: [{ kind: 'check', path: 'sum.mjs' }] }),
    /保留之前/,
  )
  await assert.rejects(call('apply', { token }))
  assert.equal(await readFile(file, 'utf8'), original)
  await writeFile(
    join(root, 'sum.test.mjs'),
    "import { total } from './sum.mjs'; if (total !== 2) throw Error()",
  )
  assert.equal(
    (await call('verify', { token, confirm: true, checks: [{ kind: 'test', path: 'sum.test.mjs' }] })).status,
    'passed',
  )
  await call('apply', { token })
  assert.equal(await readFile(file, 'utf8'), 'export const total = 2')
})

test('exclude before taking snapshots and disambiguate local-only files with the same basename', async (t) => {
  const { request, root, spec } = await fixture(t)
  const paths = ['public/index.mjs', 'private/index.mjs', 'backup.mjs']
  await mkdir(join(root, 'public'))
  await mkdir(join(root, 'private'))
  for (const path of paths) await writeFile(join(root, path), 'x'.repeat(100 * 1024))
  const context = { mode: 'smart', excluded: paths.slice(1), localOnly: [paths[1]] }
  const body = { ...spec, paths, context, prompt: 'Edit public/index.mjs' }
  const plan = await request('preview', body)
  assert.deepEqual(plan.context.paths, [paths[0]])
  for (const prompt of ['Edit private/index.mjs', 'Edit index.mjs', 'Check private\\index.mjs']) {
    await assert.rejects(request('preview', { ...body, prompt }), /Ollama/)
  }
  await assert.rejects(request('preview', { ...body, context: { mode: 'smart' } }))
  await writeFile(join(root, paths[0]), "import '../private/index.mjs'")
  await assert.rejects(request('preview', body), /Ollama/)
})

test('a disappearing excluded file cannot be recreated as a new model output', async (t) => {
  const { root, run, invoke } = await fixture(t)
  const path = join(root, 'notes.md')
  await rm(path)
  invoke.mock.mockImplementation(async () =>
    JSON.stringify({ summary: 'Updated', files: [{ path: 'notes.md', content: 'new notes' }] }),
  )
  await assert.rejects(run(), { en: /excluded file/ })
  await assert.rejects(readFile(path), { code: 'ENOENT' })
})

test('the read-only lease check does not prolong an idle review and reopening never applies it', async (t) => {
  const { request, run, file, original, root } = await fixture(t)
  const { token } = await run()
  const now = Date.now()
  let elapsed = 115 * 60000
  t.mock.method(Date, 'now', () => now + elapsed)
  const { remainingMs } = await request('review-time', { token })
  assert.ok(remainingMs > 0 && remainingMs <= 300000)
  elapsed = 121 * 60000
  assert.equal((await request('review-time', { token })).remainingMs, 0)
  await assert.rejects(request('apply', { token }))
  const { id } = await request('open', { path: root, replace: true })
  await assert.rejects(request('apply', { id, token }))
  assert.equal(await readFile(file, 'utf8'), original)
})

test('preview is local and binds the exact project snapshots, routing, prompts and budget', async (t) => {
  const { file, spec, invoke, discover, preview, run, request } = await fixture(t)
  assert.match(preview.stamp, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(preview), /export const total|do not send/)
  assert.deepEqual(preview.context.paths, ['sum.mjs'])
  for (const extra of [
    { stamp: undefined },
    { prompt: 'changed' },
    { limits: undefined },
    { context: { mode: 'all' } },
    { mode: 'auto' },
  ])
    await assert.rejects(run(extra))
  await assert.rejects(request('develop', spec))
  await assert.rejects(request('preview', { ...spec, limits: { usd: 1 } }))
  await writeFile(file, 'export const total = 0')
  await assert.rejects(run())
  assert.equal(invoke.mock.callCount(), 0)
  assert.equal(discover.mock.callCount(), 0)
})

test('copy checks gate apply and protect restored reviews until verified again', async (t) => {
  const { run, request, open, original, file } = await fixture(t)
  const review = await run()
  assert.equal(review.status, 'pending')
  assert.equal(review.budget.calls, 1)
  const verify = (token) =>
    request('verify', { token, confirm: true, checks: [{ kind: 'check', path: 'sum.mjs' }], paths: [] })
  assert.equal((await verify(review.token)).status, 'passed')
  assert.equal(await readFile(file, 'utf8'), original)
  const saved = await request('park', { token: review.token })
  await request('discard', { token: review.token })
  await open()
  const { result, context, limits } = await request('restore', saved)
  assert.deepEqual(context.excluded, ['notes.md'])
  assert.deepEqual(limits, { calls: 1 })
  assert.equal(result.verification.status, 'interrupted')
  await assert.rejects(request('apply', { token: result.token }))
  assert.equal((await verify(result.token)).status, 'passed')
  await request('apply', { token: result.token })
  assert.equal(await readFile(file, 'utf8'), 'export const total = 2')
  await request('undo', { token: result.token })
  assert.equal(await readFile(file, 'utf8'), original)
})

test('failed candidate cannot be forced into the project via the apply endpoint', async (t) => {
  const { run, request, file, original } = await fixture(t, 'let broken = ')
  const { token } = await run()
  const result = await request('verify', {
    token,
    confirm: true,
    checks: [{ kind: 'check', path: 'sum.mjs' }],
    paths: [],
  })
  assert.equal(result.status, 'failed')
  await assert.rejects(request('apply', { token }))
  assert.equal(await readFile(file, 'utf8'), original)
})

test('a failed workspace call still exposes its reservation without any model text', async (t) => {
  const { request, spec, preview, invoke } = await fixture(t)
  invoke.mock.mockImplementation(async () => {
    throw Error('credential')
  })
  const events = []
  await assert.rejects(
    request('develop-v2', { ...spec, stamp: preview.stamp, stream: true }, (event) => events.push(event)),
  )
  const snapshots = events.filter((e) => e.budget)
  assert.deepEqual(snapshots[0], { budget: { calls: 1, unpricedCalls: 1, reservedUsd: 0 } })
  assert.doesNotMatch(JSON.stringify(snapshots), /credential|export const/)
})

test('replacement directory cannot inherit a workspace or its approved plan', async (t) => {
  const { run, root, original, file, invoke } = await fixture(t)
  await rename(root, root + '-old')
  await mkdir(root)
  await writeFile(file, original)
  await writeFile(join(root, 'notes.md'), 'do not send')
  await assert.rejects(run())
  assert.equal(invoke.mock.callCount(), 0)
})
