import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkspace } from '../server/workspace.mjs'
import { loadReview, saveReview } from '../server/workspace-reviews.mjs'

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
    async invoke({ prompt, provider, onUsage }) {
      onUsage({ inputTokens: 100, outputTokens: 50 })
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
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'concentus-review-data-')))
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3 }))
  const app = createWorkspace(clients, undefined, dataDir)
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
  return { root, app, dataDir, clients, file, calls, preview, run, retry, request, change: () => gen++ }
}

test('only the retained reviewer must still be online and permitted', async (t) => {
  const { clients, calls, preview, run, retry } = await setup(t)
  const discover = clients.discover
  clients.discover = async () => (await discover()).filter((c) => c.id !== 'agy')
  await assert.rejects(run(retry), { en: /unavailable/ })
  assert.equal(calls.length, 6)
  clients.discover = async () => (await discover()).filter((c) => c.id === 'agy')
  assert.equal((await preview()).retryReview.token, retry.retryReview)
  const answer = await run(retry)
  assert.equal(calls.length, 7)
  assert.deepEqual(calls[6], calls[5])
  assert.equal(calls[6].provider, 'agy')
  assert.equal(answer.cumulative.budget.calls, 7)
  assert.equal(answer.reports.filter((r) => r.carried).length, 5)
})

for (const legacy of [false, true])
  test('parked review keeps aggregate usage without model reports, legacy = ' + legacy, async (t) => {
    const { root, app, dataDir, clients, calls, run, retry, request } = await setup(t, 'review')
    const before = await run(retry)
    const { ticket } = await request('park', { token: before.token })
    app.close()
    const restored = createWorkspace(clients, undefined, dataDir)
    t.after(() => restored.close())
    const send = (action, data) =>
      restored.handle({ action, language: 'en', ...data }, AbortSignal.timeout(5000))
    const { id, projectKey } = await send('open', { path: root })
    const saved = await loadReview(dataDir, projectKey, ticket)
    assert.doesNotMatch(JSON.stringify(saved), /private-contribution|reports/)
    assert.deepEqual(Object.keys(saved.activity).sort(), ['durationMs', 'usage'])
    if (legacy) delete saved.activity
    const key = legacy ? await saveReview(dataDir, projectKey, saved) : ticket
    const { result } = await send('restore', { id, ticket: key })
    assert.deepEqual(result.reports, [])
    assert.equal(result.budget.calls, 1)
    assert.equal(result.cumulative.budget.calls, 7)
    assert.equal(result.cumulative.knownTokens, 1050)
    assert.equal(result.cumulative.unknownUsage, 0)
    assert.equal(result.cumulative.durationMs, before.cumulative.durationMs)
    assert.equal(result.durationMs, legacy ? null : before.durationMs)
    assert.deepEqual(result.usage, legacy ? undefined : { inputTokens: 100, outputTokens: 50 })
    assert.equal(calls.length, 7)
  })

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

for (const limit of [2, 3, 4, 5]) {
  test(
    'deep review checks fixed calls before sending and tracks earlier attempts at cap ' + limit,
    async (t) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'retry-budget-')))
      t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
      await writeFile(join(root, 'index.js'), 'first')
      const model = 'deepseek-chat'
      let count = 0
      let available = true
      const clients = {
        discover: async () =>
          available
            ? [
                { id: 'codex', status: 'ready', verifiedModels: [] },
                { id: 'deepseek', status: 'ready', verifiedModels: [model] },
              ]
            : [],
        apiLimits: () => ({ calls: limit }),
        async invoke({ onUsage }) {
          count++
          if (limit !== 5 || count !== 6) {
            onUsage({ inputTokens: 100, outputTokens: 20 })
            onUsage({ inputTokens: 100, outputTokens: 50 })
          }
          if (count === 1) return '{"tasks":[{"id":1,"task":"read"},{"id":2,"task":"check"}]}'
          if (count === 6 || (limit === 5 && count === 7)) throw Error('failed review')
          return 'ready'
        },
      }
      const app = createWorkspace(clients)
      t.after(() => app.close())
      const request = (action, data) =>
        app.handle({ action, language: 'en', ...data }, AbortSignal.timeout(5000))
      const { id } = await request('open', { path: root })
      const spec = {
        id,
        mode: 'read',
        speed: 'deep',
        paths: ['index.js'],
        prompt: 'read',
        context: { mode: 'all' },
        steps: [
          { provider: 'codex', model: '' },
          { provider: 'deepseek', model },
        ],
        team: { lead: 0, reviewer: 1 },
      }
      const preview = () => request('preview', spec)
      if (limit === 2) {
        await assert.rejects(preview(), /DeepSeek.*3.*2/)
        assert.equal(count, 0)
        return
      }
      const { stamp } = await preview()
      const run = (retryReview) =>
        request('develop-v2', { ...spec, stamp, retryReview, requestId: randomUUID() })
      await assert.rejects(run(), { en: /failed/ })
      assert.equal(count, 6)
      const offered = await preview()
      if (limit === 3) {
        assert.equal(offered.retryReview, undefined)
        assert.match(offered.retryUnavailable, /DeepSeek.*1.*0/)
        assert.equal(count, 6)
        return
      }
      assert.ok(offered.retryReview.expiresAt > Date.now())
      assert.equal(offered.retryReview.budget.calls, 1)
      let token = offered.retryReview.token
      available = false
      await assert.rejects(run(token))
      assert.equal(count, 6)
      available = true
      assert.equal((await preview()).retryReview.token, token)
      if (limit === 5) {
        await assert.rejects(run(token), { en: /failed/ })
        token = (await preview()).retryReview.token
      }
      const result = await run(token)
      assert.equal(count, limit + 3)
      assert.equal(result.budget.calls, 1)
      assert.deepEqual(result.usage, { inputTokens: 100, outputTokens: 50 })
      assert.equal(result.cumulative.budget.calls, count)
      assert.equal(result.cumulative.failed, count - 6)
      assert.equal(result.cumulative.unknownUsage, limit === 5 ? 1 : 0)
      assert.equal(result.cumulative.knownTokens, 1050)
      assert.equal(result.cumulative.budget.unpricedCalls, count)
      assert.equal((await preview()).retryReview, undefined)
    },
  )
}
