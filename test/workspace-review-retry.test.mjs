import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkspace } from '../server/workspace.mjs'

async function setup(t, mode = 'read') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-retry-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const file = join(root, 'index.js')
  await writeFile(file, 'first')
  let gen = 1
  const calls = []
  const routes = ['codex', 'agy']
  const clients = {
    discover: async () => routes.map((id) => ({ id, status: 'ready', verifiedModels: [] })),
    connectionRevision: () => gen,
    async invoke({ prompt, provider }) {
      calls.push({ prompt, provider })
      if (calls.length === 1)
        return JSON.stringify({
          tasks: [
            { id: 1, task: 'inspect' },
            { id: 2, task: 'verify' },
          ],
        })
      if (calls.length === 6) throw Error('review failed')
      if (calls.length === 7)
        return mode === 'read'
          ? 'answer'
          : JSON.stringify({ summary: 'updated', files: [{ path: 'index.js', content: 'next' }] })
      return 'private-contribution ' + calls.length
    },
  }
  const app = createWorkspace(clients)
  t.after(() => app.close())
  let id
  const request = (action, data) =>
    app.handle({ action, id, language: 'en', ...data }, AbortSignal.timeout(5000))
  id = (await request('open', { path: root })).id
  const spec = {
    mode,
    speed: 'deep',
    paths: ['index.js'],
    prompt: 'inspect',
    context: { mode: 'smart' },
    steps: routes.map((provider) => ({ provider, model: '' })),
    team: { lead: 0, reviewer: 1 },
  }
  const preview = (changes = {}) => request('preview', { ...spec, ...changes })
  const before = await preview()
  const run = (changes = {}) =>
    request('develop-v2', { ...spec, requestId: randomUUID(), stamp: before.stamp, ...changes })
  assert.equal(before.retryReview, undefined)
  await assert.rejects(run(), { en: /failed/ })
  assert.equal(calls.length, 6)
  const next = await preview()
  assert.equal(next.retryReview.completed, 5)
  assert.equal(next.retryReview.budget.calls, 1)
  assert.doesNotMatch(JSON.stringify(next), /private-contribution/)
  const retry = { retryReview: next.retryReview.token }
  return { file, calls, preview, run, retry, request, change: () => gen++ }
}

for (const mode of ['read', 'review', 'auto'])
  test('workspace retries only the failed final review once in ' + mode, async (t) => {
    const { file, calls, preview, run, retry, request } = await setup(t, mode)
    const requestId = randomUUID()
    const answer = await run({ ...retry, requestId })
    assert.deepEqual(calls[6], calls[5])
    assert.equal(answer.budget.calls, 1)
    assert.equal(answer.reports.filter((r) => r.carried).length, 5)
    assert.equal(answer.status, { read: 'answered', review: 'pending', auto: 'applied' }[mode])
    assert.equal(await readFile(file, 'utf8'), mode === 'auto' ? 'next' : 'first')
    assert.equal((await request('receipt', { requestId })).status, 'confirmed')
    if (answer.status === 'pending') await request('discard', { token: answer.token })
    assert.equal((await preview()).retryReview, undefined)
    await assert.rejects(run(retry))
    assert.equal(calls.length, 7)
  })

test('workspace retry is bound to inputs, permissions, current connections and session', async (t) => {
  const { file, calls, preview, run, retry, change } = await setup(t)
  await assert.rejects(run({ retryReview: 'unknown' }))
  for (const changed of [
    { prompt: 'other' },
    { mode: 'auto' },
    { team: { lead: 1, reviewer: 0 } },
    { context: { mode: 'all' } },
  ]) {
    const next = await preview(changed)
    assert.equal(next.retryReview, undefined)
    await assert.rejects(run({ ...changed, ...retry, stamp: next.stamp }))
  }
  await writeFile(file, 'changed')
  const next = await preview()
  assert.equal(next.retryReview, undefined)
  await assert.rejects(run({ ...retry, stamp: next.stamp }))
  await writeFile(file, 'first')
  change()
  const fresh = await preview()
  assert.equal(fresh.retryReview, undefined)
  await assert.rejects(run({ ...retry, stamp: fresh.stamp }))
  assert.equal(calls.length, 6)
})
