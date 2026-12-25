import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnections } from '../server/connections.mjs'
import { createWorkspace } from '../server/workspace.mjs'
import { prepareTaskBudget } from '../server/task-budget.mjs'

test('a replacement connection cannot inherit a task quote or workspace approval', async (t) => {
  // Windows hosted runners can expose TEMP through a short path alias.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'concentus-approval-')))
  const root = join(dir, 'project')
  await mkdir(root)
  const step = { provider: 'openrouter', model: 'vendor/one' }
  const sent = []
  const clients = createConnections({
    native: { discover: async () => [] },
    quote: (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 1, outputLimit: 1000 }),
    fetchImpl: async (_, init) => {
      const prompt = JSON.parse(init.body).messages[0].content
      if (prompt !== 'verify') sent.push(prompt)
      return Response.json({
        usage: { cost: 0.0001 },
        choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
      })
    },
  })
  const workspace = createWorkspace(clients, undefined, dir)
  t.after(async () => {
    workspace.close()
    await clients.clear()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const signal = new AbortController().signal
  const login = async (id) => {
    await clients.connect({ ...step, apiKey: 'test-connection-' + id })
    await clients.invoke({ ...step, prompt: 'verify', signal })
  }
  const handle = (action, body = {}) => workspace.handle({ language: 'en', action, ...body }, signal)
  await writeFile(join(root, 'sum.mjs'), '// private')
  await login('A')
  const { id } = await handle('open', { path: root })
  const spec = { prompt: 'Check', steps: [step], language: 'en', limits: { calls: 1, usd: 0.05 } }
  const ws = { ...spec, id, mode: 'read', paths: ['sum.mjs'], context: { mode: 'all' } }
  const plan = () => prepareTaskBudget({ ...spec, mode: 'single' }, clients)
  const preview = await handle('preview', ws)
  const old = plan()
  await clients.connect({ provider: 'deepseek', apiKey: 'test-unrelated' })
  assert.equal(old.stamp, plan().stamp)
  await clients.disconnect(step.provider)
  await login('B')
  assert.notEqual(old.stamp, plan().stamp)
  assert.notEqual(preview.stamp, (await handle('preview', ws)).stamp)
  await assert.rejects(handle('develop-v2', { ...ws, stamp: preview.stamp }))
  await assert.rejects(old.invoke({ ...step, prompt: 'private', signal }))
  assert.deepEqual(sent, [])
  const fresh = await handle('preview', ws)
  await handle('develop-v2', { ...ws, stamp: fresh.stamp })
  assert.equal(sent.length, 1)
})
