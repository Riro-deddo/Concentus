import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'

const cloud = { provider: 'deepseek', model: 'deepseek-flash' }
const local = { provider: 'ollama', model: 'coder:7b' }
const apiKey = 'example-workspace-key'
const path = 'add.mjs'
const before = 'export const add = (a, b) => a - b\r\n'
const after = 'export const add = (a, b) => a + b\n'
const proposal = JSON.stringify({ summary: 'Use addition', files: [{ path, content: after }] })
const plan = JSON.stringify({
  tasks: [
    { id: 1, task: 'Inspect the operator' },
    { id: 2, task: 'Check edge cases' },
  ],
})
const team = { steps: [cloud, local], team: { lead: 0, reviewer: 1 } }

// Exercise the real session, provider protocol, workspace HTTP route and disk edits.
// Only the outgoing transports and account clients are simulated.
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-team-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  await writeFile(join(root, path), before)
  await writeFile(join(root, 'other.txt'), 'unselected text')
  const calls = []
  const deepseek = []
  const ollama = []
  const account = (id) => ({ info: () => ({ id, status: 'login', models: [] }), disconnect() {} })
  const clients = createConnections({
    webui: account('openwebui'),
    pangu: account('pangu'),
    native: {
      discover: async () => [
        { id: 'ollama', status: 'ready', models: [local.model], verifiedModels: [local.model] },
      ],
      async invoke({ provider, model, prompt, onUsage }) {
        calls.push({ provider, model, prompt })
        assert.deepEqual({ provider, model }, local)
        onUsage({ inputTokens: 13, outputTokens: 5 })
        return ollama.shift()
      },
    },
    async fetchImpl(url, { headers, body }) {
      const { model, messages } = JSON.parse(body)
      calls.push({ ...cloud, model, prompt: messages[0].content })
      assert.equal(new URL(url).hostname, 'api.deepseek.com')
      assert.equal(headers.Authorization, 'Bearer ' + apiKey)
      assert.equal(model, cloud.model)
      const content = deepseek.shift()
      if (typeof content === 'number') return new Response(null, { status: content })
      return Response.json({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 11, completion_tokens: 3 },
      })
    },
  })
  const app = createApp(clients)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + app.address().port
  const post = (route, body) =>
    fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-local-client': '1' },
      body: JSON.stringify(body),
    })
  let id
  async function workspace(action, data, status = 200) {
    const response = await post('workspace', { language: 'en', id, action, ...data })
    const result = await response.json()
    assert.equal(response.status, status, result.error)
    assert.ok(!JSON.stringify(result).includes(apiKey))
    return result
  }
  id = (await workspace('open', { path: root })).id
  await clients.connect({ ...cloud, apiKey })
  async function verify() {
    deepseek.push('connected')
    const response = await post('run', { mode: 'single', prompt: 'Check connection', steps: [cloud] })
    assert.match(await response.text(), /"output":"connected"/)
    assert.deepEqual(calls.splice(0), [{ ...cloud, prompt: 'Check connection' }])
  }
  const develop = (options, status) =>
    workspace('develop', { prompt: 'Fix addition', paths: [path], mode: 'review', ...options }, status)
  const read = () => readFile(join(root, path), 'utf8')
  return { clients, calls, deepseek, ollama, verify, workspace, develop, read }
}

test('a verified API model works on its own without a Codex client', async (t) => {
  const { calls, verify, develop, deepseek, read } = await setup(t)
  await verify()
  deepseek.push(proposal)
  const result = await develop({ steps: [cloud], mode: 'auto' })
  assert.equal(calls.length, 1)
  assert.match(calls[0].prompt, /a - b/)
  assert.equal(result.status, 'applied')
  assert.equal(result.summary, 'Use addition')
  assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 3 })
  assert.equal(await read(), after)
})

test('DeepSeek divides the work, both contribute, and Ollama reviews one edit', async (t) => {
  const { calls, verify, develop, deepseek, ollama, read, workspace } = await setup(t)
  await verify()
  deepseek.push(plan, 'Use a + b instead')
  ollama.push('Test a zero operand', proposal)
  const result = await develop(team)
  assert.equal(calls.length, 4)
  assert.equal(calls[0].provider, 'deepseek')
  assert.equal(calls[3].provider, 'ollama')
  for (const { prompt } of calls) {
    assert.doesNotMatch(prompt, /unselected text|other\.txt|example-workspace-key|concentus-team-/)
  }
  const peers = calls.slice(1, 3)
  assert.match(peers.find((c) => c.provider === 'deepseek').prompt, /Inspect the operator/)
  assert.match(peers.find((c) => c.provider === 'ollama').prompt, /Check edge cases/)
  assert.match(calls[3].prompt, /Use a \+ b instead/)
  assert.match(calls[3].prompt, /Test a zero operand/)
  assert.equal(result.status, 'pending')
  assert.equal(result.summary, 'Use addition')
  assert.deepEqual(result.changes, [{ path, before, after }])
  assert.deepEqual(result.usage, { inputTokens: 48, outputTokens: 16 })
  assert.equal(result.reports.length, 4)
  assert.equal(await read(), before)
  await workspace('apply', { token: result.token })
  assert.equal(await read(), after)
  await workspace('undo', { token: result.token })
  assert.equal(await read(), before)
  assert.equal(calls.length, 4)
})

test('reversing roles sends the read-only review to DeepSeek without a write ticket', async (t) => {
  const { calls, verify, develop, deepseek, ollama, read } = await setup(t)
  await verify()
  ollama.push(plan, 'Test positive integers')
  deepseek.push(proposal, 'The subtraction operator is incorrect.')
  const result = await develop({ ...team, mode: 'read', team: { lead: 1, reviewer: 0 } })
  assert.equal(calls.length, 4)
  assert.equal(calls[0].provider, 'ollama')
  assert.equal(calls[3].provider, 'deepseek')
  assert.match(calls[3].prompt, /Test positive integers/)
  assert.match(calls[3].prompt, /Use addition/)
  assert.equal(result.status, 'answered')
  assert.equal(result.summary, 'The subtraction operator is incorrect.')
  assert.deepEqual(result.changes, [])
  assert.equal(result.token, undefined)
  assert.equal(await read(), before)
})

test('the entire team is checked before dispatch, including after revocation or disconnect', async (t) => {
  const { calls, clients, verify, develop, deepseek, read } = await setup(t)
  const localLead = { ...team, team: { lead: 1, reviewer: 0 } }
  await develop(localLead, 400)
  assert.deepEqual(calls, [])
  await verify()
  await develop({ ...localLead, steps: [{ ...cloud, model: 'deepseek-v4-pro' }, local] }, 400)
  assert.deepEqual(calls, [])
  deepseek.push(403)
  await assert.rejects(clients.invoke({ ...cloud, prompt: 'Check connection' }))
  calls.length = 0
  await develop(localLead, 400)
  assert.deepEqual(calls, [])
  const { paused, revision } = clients.apiSettings(cloud.provider).settings
  assert.equal(paused, true)
  await assert.rejects(clients.invoke({ ...cloud, prompt: 'Still blocked' }))
  assert.deepEqual(calls, [])
  await clients.configureApi(cloud.provider, { action: 'resume', revision })
  assert.deepEqual(calls, [])
  await verify()
  await clients.disconnect(cloud.provider)
  await develop(localLead, 400)
  assert.deepEqual(calls, [])
  assert.equal(await read(), before)
})

test('enabling a proxy invalidates workspace previews and rejects unstamped older requests', async (t) => {
  const { clients, calls, verify, workspace, read } = await setup(t)
  await verify()
  const request = { steps: [cloud], paths: [path], mode: 'read', prompt: 'Inspect code' }
  const context = { mode: 'all' }
  const { stamp } = await workspace('preview', { ...request, context })
  await clients.configureApi(cloud.provider, {
    action: 'save',
    revision: clients.apiSettings(cloud.provider).settings.revision,
    settings: {
      enabled: true,
      type: 'http',
      host: '127.0.0.1',
      port: 1,
      auth: false,
      autoRefresh: false,
    },
  })
  const old = await workspace('develop-v2', { ...request, context, stamp }, 400)
  assert.match(old.error, /changed/)
  const legacy = await workspace('develop', request, 400)
  assert.match(legacy.error, /approve/)
  const fresh = await workspace('preview', { ...request, context })
  assert.notEqual(fresh.stamp, stamp)
  assert.deepEqual(calls, [])
  assert.equal(await read(), before)
})
