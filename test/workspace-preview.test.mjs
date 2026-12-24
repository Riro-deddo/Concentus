import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, readFile, rm, realpath, rename, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createWorkspace } from '../server/workspace.mjs'

async function fixture(t, after = 'export const total = 2') {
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
  const workspace = createWorkspace({ discover, invoke }, undefined, dir)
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
  return { root, original, file, spec, invoke, discover, preview, run, open, request }
}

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
