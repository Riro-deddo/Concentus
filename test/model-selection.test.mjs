import test from 'node:test'
import assert from 'node:assert/strict'
import { createConnections } from '../server/connections.mjs'
import { createCatalog } from '../server/catalog.mjs'
import { probeOllama, invoke, warmOllama } from '../server/providers.mjs'
import { workspaceChoices } from '../shared/workspace-models.mjs'
import * as policy from '../shared/policy.mjs'

const choose = policy.chooseModel
const slot = { provider: 'codex', model: 'example-1', policy: 'smart' }
const items = ['example-1', 'example-2'].map((model, i) => ({
  provider: 'openai',
  model,
  router: 'owner/' + model,
  created: 10 + i,
  score: 40 + i,
  inputPrice: 1,
  outputPrice: 2,
}))

test('automatic picks respect exact CLI access and keep confirmed CLI-only releases pinned', () => {
  const cli = { id: 'codex', status: 'ready', verifiedModels: ['example-1'] }
  for (const strategy of ['smart', 'latest']) {
    assert.equal(choose({ ...slot, policy: strategy }, items, [cli]).model, 'example-1')
  }
  const exclusive = [{ provider: 'codex', model: 'example-1', created: 0 }]
  const result = policy.chooseModelWithReason({ ...slot, policy: 'latest' }, exclusive, [cli], 'en')
  assert.equal(result.step.model, slot.model)
  assert.match(result.reason, /kept/i)
  assert.equal(choose({ ...slot, policy: 'latest' }, [...items, ...exclusive], [cli]).model, slot.model)
  assert.throws(() => choose(slot, items, [{ ...cli, verifiedModels: [] }]))
  const noProbe = { id: 'claude', status: 'ready', verifiedModels: [] }
  const vendor = items.map((item) => ({ ...item, provider: 'anthropic' }))
  assert.throws(() => choose(slot, vendor, [noProbe]))
  assert.equal(policy.modelAccess(noProbe, 'example-2'), 'manual')
  assert.equal(choose(slot, items, [cli, { id: 'openai', status: 'configured' }]).provider, 'codex')
  assert.equal(choose(slot, items, [{ id: 'openai', status: 'configured' }]).model, 'example-2')
})

test('a denied route stays out of ranking until a successful manual call, 429 cools it down without revoking it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_780_000_000_000 })
  const provider = 'openrouter'
  const low = items[0].router,
    high = items[1].router
  const request = { provider, model: high, prompt: 'fixture' }
  const fixed = { provider, model: high, policy: 'fixed' }
  const smart = { ...fixed, policy: 'smart' }
  let failure
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: async (_url, options) => {
      if (options.method === 'GET')
        return Response.json({
          data: items.map((item) => ({
            id: item.router,
            canonical_slug: item.router,
            name: item.model,
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          })),
        })
      return failure ?? Response.json({ choices: [{ message: { content: 'ok' } }] })
    },
  })
  t.after(() => clients.clear())
  await clients.connect({ provider, apiKey: 'example-local-key' })
  await clients.refreshModels(provider)
  const read = async () => (await clients.discover()).find((c) => c.id === provider)
  const select = async () => choose(smart, items, [await read()]).model
  assert.equal(await select(), high)
  failure = new Response(null, { status: 403 })
  await assert.rejects(clients.invoke(request))
  await assert.rejects(select)
  await clients.configureApi(provider, {
    action: 'resume',
    revision: clients.apiSettings(provider).settings.revision,
  })
  assert.equal(await select(), low)
  const denied = await read()
  assert.equal(choose({ ...fixed, policy: 'value', budget: 5 }, items, [denied]).model, low)
  assert.equal(policy.modelAccess(denied, high), 'denied')
  assert.match(policy.chooseModelWithReason(fixed, items, [denied], 'en').reason, /denied/i)
  assert.equal(
    workspaceChoices([denied]).some((s) => s.model === high),
    false,
  )
  failure = undefined
  await clients.invoke(request)
  assert.equal(await select(), high)
  for (const limit of [
    new Response(null, { status: 429 }),
    Response.json({ error: { code: 429 } }),
    new Response('data: {"error":{"code":429}}\n\n'),
  ]) {
    failure = limit
    await assert.rejects(clients.invoke({ ...request, onDelta() {} }))
    assert.ok((await read()).verifiedModels.includes(high))
    await assert.rejects(select)
    const cooling = await read()
    assert.throws(() => choose(smart, [items[1]], [cooling]))
    assert.throws(() => choose(fixed, items, [cooling]))
    t.mock.timers.tick(61000)
    assert.equal(await select(), high)
  }
  await clients.connect({ provider, apiKey: 'example-second-key' })
  assert.equal((await read()).deniedModels?.length ?? 0, 0)
})

test('Ollama checks capabilities by digest, filters non-chat models and keeps unknown ones manual', async (t) => {
  let digest = 'sha256:a'
  const checks = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.endsWith('/tags'))
      return Response.json({
        models: [
          { name: 'embed:only', capabilities: ['embedding'] },
          { name: 'text:7b', digest },
          { name: 'vector:1', digest: 'sha256:b' },
          { name: 'old:7b' },
          { name: 'hosted', remote_host: 'cloud.invalid' },
        ],
      })
    assert.ok(url.endsWith('/show'))
    const { model } = JSON.parse(opts.body)
    checks.push(model)
    return Response.json({
      capabilities: [model === 'text:7b' && digest === 'sha256:a' ? 'completion' : 'embedding'],
    })
  })
  const first = await probeOllama()
  assert.deepEqual(first.verifiedModels, ['text:7b'])
  assert.deepEqual(first.models, ['text:7b', 'old:7b'])
  assert.deepEqual(workspaceChoices([first]), [{ provider: 'ollama', model: 'text:7b' }])
  assert.deepEqual((await probeOllama()).models, first.models)
  assert.deepEqual(checks.sort(), ['text:7b', 'vector:1'])
  assert.equal(await warmOllama('vector:1'), false)
  await assert.rejects(invoke({ provider: 'ollama', model: 'embed:only', prompt: 'test' }), /本地模型/)
  digest = 'sha256:c'
  assert.deepEqual((await probeOllama()).verifiedModels, [])
  assert.equal(checks.length, 3)
})

test('expired OpenRouter routes are excluded even from the account list, while direct routes remain active', async (t) => {
  const provider = 'openrouter'
  const rows = Array.from({ length: 64 }, (_, i) => ({
    id: 'owner/example-' + (i + 1),
    name: 'Example ' + i,
    canonical_slug: 'owner/example-' + (i + 1),
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    expiration_date: i === 1 ? '2031-01-01' : null,
  }))
  const fetchImpl = async () => Response.json({ data: rows })
  const library = createCatalog({ file: null, now: () => Date.UTC(2031, 0, 2), fetchImpl })
  t.after(() => library.close())
  await library.refresh(true)
  assert.ok(library.retiredRouterModels().includes(items[1].router))
  const clients = createConnections({
    native: { discover: async () => [] },
    retiredRouterModels: library.retiredRouterModels,
    fetchImpl,
  })
  t.after(() => clients.clear())
  await clients.connect({ provider, apiKey: 'example-local-key' })
  await clients.refreshModels(provider)
  const account = (await clients.discover()).find((c) => c.id === provider)
  assert.equal(policy.modelAccess(account, items[1].router), 'retired')
  assert.equal(
    workspaceChoices([account]).some((s) => s.model === items[1].router),
    false,
  )
  assert.equal(choose(slot, items, [account]).model, items[0].router)
  assert.equal(choose(slot, items, [{ id: 'openai', status: 'configured' }]).model, items[1].model)
})
