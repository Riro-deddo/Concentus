import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { execute, validate } from '../server/engine.mjs'
import catalog from '../shared/cloud.json' with { type: 'json' }
import board from '../shared/leaderboard.json' with { type: 'json' }
import { runMixed } from '../shared/web-tasks.mjs'

// Pin rank, including tie order, independently of the catalog. Keep vendor
// spelling and router IDs separate: e.g. Muse Wonder isn't Wonder Full.
const expected = [
  [65, 'Claude Opus 5.6', 'anthropic', 'claude-opus-5-6', 'anthropic/claude-opus-5.6'],
  [62, 'Claude Fable 5.2', 'anthropic', 'claude-fable-5-2', 'anthropic/claude-fable-5.2'],
  [61, 'GPT-6.3 Astra', 'openai', 'gpt-6.3-astra', 'openai/gpt-6.3-astra'],
  [59, 'Claude Sonnet 5.6', 'anthropic', 'claude-sonnet-5-6', 'anthropic/claude-sonnet-5.6'],
  [59, 'Gemini 4 Neon', 'google', 'gemini-4-neon', 'google/gemini-4-neon'],
  [55, 'Claude Opus 5.5', 'anthropic', 'claude-opus-5-5', 'anthropic/claude-opus-5.5'],
  [55, 'Gemini 4 Carbon', 'google', 'gemini-4-carbon', 'google/gemini-4-carbon'],
  [55, 'Gemini Helium', 'google', 'gemini-helium', 'google/gemini-helium'],
  [54, 'GPT-6.2 Sol', 'openai', 'gpt-6.2-sol', 'openai/gpt-6.2-sol'],
  [52, 'Claude Sonnet 5.5', 'anthropic', 'claude-sonnet-5-5', 'anthropic/claude-sonnet-5.5'],
  [50, 'Gemini 4 Hydrogen', 'google', 'gemini-4-hydrogen', 'google/gemini-4-hydrogen'],
  [47, 'GPT-6.1 Terra', 'openai', 'gpt-6.1-terra', 'openai/gpt-6.1-terra'],
  [46, 'Muse Wonder Full', 'museManual', '', ''],
  [43, 'Kimi K3.1 Pro', 'moonshot', 'kimi-k3.1-pro', 'moonshotai/kimi-k3.1-pro'],
  [43, 'MiniMax-M4', 'minimax', 'MiniMax-M4', 'minimax/minimax-m4'],
  [40, 'Muse Wonder', 'meta', 'muse-wonder-1.0', 'meta/muse-wonder'],
  [39, 'Qwen4 Max', 'qwen', 'qwen4-max', 'qwen/qwen4-max'],
  [38, 'DeepSeek V4.1 Flash 1214', 'deepseek', 'deepseek-flash', 'deepseek/deepseek-v4.1-flash-1214'],
  [37, 'SubQ Savant 1.5', 'subq', 'subq-savant-1.5', 'subquadratic/subq-savant-1.5'],
  [37, 'GLM-5.4', 'zhipu', 'glm-5.4', 'z-ai/glm-5.4'],
  [37, 'Muse Ember 1.1', 'meta', 'muse-ember-1.1', 'meta/muse-ember-1.1'],
  [37, 'Mistral 5 Flash', 'mistral', 'mistral-5-flash', 'mistralai/mistral-5-flash'],
  [36, 'Step 5', 'stepfun', 'step-5', 'stepfun/step-5'],
  [35, 'Amazon Ergo', 'bedrock', 'global.amazon.ergo-1.0', 'amazon/ergo-1.0'],
  [34, 'Claude Haiku 5.5', 'anthropic', 'claude-haiku-5-5', 'anthropic/claude-haiku-5.5'],
  [34, 'Grok 4.7', 'xai', 'grok-4.7', 'x-ai/grok-4.7'],
  [33, 'Mistral 5 Nano', 'mistral', 'mistral-5-nano', 'mistralai/mistral-5-nano'],
  [32, 'Tencent Hy4', 'hunyuan', 'hy4', 'tencent/hy4'],
  [31, 'Muse Glimmer 1.5', 'openrouter', 'meta/muse-glimmer-1.5', 'meta/muse-glimmer-1.5'],
  [29, 'Ling 3.2 Flash', 'ling', 'Ling-3.2-flash', 'inclusionai/ling-3.2-flash'],
]

test('the snapshot contains the 30 distinct ranked models and exact access routes', () => {
  assert.equal(board.source, 'https://artificialanalysis.ai/leaderboards/models')
  assert.equal(board.date, '2026-12-21')
  assert.equal(board.models.length, 30)
  for (const field of ['name', 'slug']) {
    const values = board.models.map((row) => row[field])
    assert.ok(values.every(Boolean))
    assert.equal(new Set(values).size, 30)
  }
  assert.deepEqual(
    board.models.map(({ score, name, provider, model, router }) => [score, name, provider, model, router]),
    expected,
  )
})

const key = (provider) => 'fixture-secret-' + provider
const prompt = '测试任务'
const spec = (step) => ({ mode: 'single', demo: false, prompt, steps: [step] })

async function connected(status = 200) {
  const calls = []
  const service = createConnections({
    native: { discover: async () => [], invoke: () => assert.fail('Unexpected CLI fallback') },
    async fetchImpl(url, request) {
      const body = JSON.parse(request.body)
      calls.push({ url, headers: request.headers, body })
      if (status !== 200) return new Response('private', { status })
      const text = 'answer:' + body.model
      if (url === catalog.openai.endpoint)
        return Response.json({
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        })
      if (url === catalog.anthropic.endpoint)
        return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text }] })
      return Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop' }] })
    },
  })
  for (const provider of Object.keys(catalog)) await service.connect({ provider, apiKey: key(provider) })
  const discovered = new Map((await service.discover()).map((item) => [item.id, item]))
  assert.equal(calls.length, 0)
  return { service, calls, discovered }
}

async function run(step, invoke) {
  const events = []
  await execute(validate(spec(step)), {
    signal: new AbortController().signal,
    invoke,
    emit: (event) => events.push(event),
  })
  return events
}

test('all 28 direct and 29 OpenRouter choices reach exactly the selected endpoint, account and model', async () => {
  const { service, calls, discovered } = await connected()
  const router = discovered.get('openrouter').models
  assert.equal(router[0], catalog.openrouter.models[0])
  assert.equal(router.length, 29)
  assert.deepEqual(
    [...router].sort(),
    board.models
      .map((row) => row.router)
      .filter(Boolean)
      .sort(),
  )
  const routes = []
  for (const { provider, model, router } of board.models) {
    if (model && provider !== 'openrouter') routes.push({ provider, model })
    if (router) routes.push({ provider: 'openrouter', model: router })
  }
  assert.equal(routes.length, 57)
  for (const { provider, model } of routes) {
    assert.ok(discovered.get(provider).models.includes(model), provider + '/' + model)
    const events = await run({ provider, model }, service.invoke)
    assert.deepEqual(events, [
      { index: 0, status: 'running' },
      { index: 0, status: 'done', output: 'answer:' + model },
    ])
    assert.equal(calls.length, 1)
    const call = calls.pop()
    // connections.test.mjs independently pins the URL of every catalog provider.
    assert.equal(call.url, catalog[provider].endpoint)
    assert.equal(call.body.model, model)
    assert.equal(call.body.input ?? call.body.messages[0].content, prompt)
    assert.equal(call.body.models, undefined)
    const auth = provider === 'anthropic' ? call.headers['x-api-key'] : call.headers.Authorization
    assert.equal(auth, (provider === 'anthropic' ? '' : 'Bearer ') + key(provider))
    assert.doesNotMatch(JSON.stringify([events, call.body]), /fixture-secret/)
  }
})

test('missing permissions never downgrade the model, switch key or retry on another route', async () => {
  const { service, calls } = await connected(403)
  const top = board.models[0]
  for (const step of [top, { provider: 'openrouter', model: top.router }]) {
    const events = await run(step, service.invoke)
    assert.equal(events.at(-1).status, 'error')
    assert.equal(calls.length, 1)
    const call = calls.pop()
    assert.equal(call.url, catalog[step.provider].endpoint)
    assert.equal(call.body.model, step.model)
    await service.disconnect(step.provider)
    assert.equal((await run(step, service.invoke)).at(-1).status, 'error')
    assert.equal(calls.length, 0)
  }
})

test('Muse Wonder Full is manual even when both Meta and OpenRouter keys are connected', async () => {
  const { service, calls, discovered } = await connected()
  const manual = board.models.find((row) => row.name === 'Muse Wonder Full')
  assert.ok(!discovered.has(manual.provider))
  assert.throws(() => validate(spec(manual)), /不支持/)
  await assert.rejects(service.connect({ provider: manual.provider, apiKey: key('meta') }))
  const updates = []
  const requests = []
  const submissions = []
  await runMixed(
    spec(manual),
    new AbortController().signal,
    (index, result) => updates.push([index, result]),
    async (request) => requests.push(request),
    async (index, input) => {
      submissions.push([index, input])
      return '手动回复'
    },
  )
  assert.deepEqual(submissions, [[0, prompt]])
  assert.deepEqual(updates, [[0, { status: 'done', output: '手动回复' }]])
  assert.deepEqual(requests, [])
  assert.deepEqual(calls, [])
})
