import assert from 'node:assert/strict'
import test from 'node:test'
import { publisherKey } from '../shared/publisher.mjs'
import routes from '../shared/routes.json' with { type: 'json' }
import { parseAnalysis } from '../server/feeds.mjs'
import { assemble } from '../server/library.mjs'

const via = (provider, model) => publisherKey({ provider, model })

test('every curated catalog entry keeps its publisher across direct and OpenRouter steps', () => {
  for (const row of routes.models) {
    const key = publisherKey(row)
    assert.ok(key && key !== 'openrouter', row.name)
    assert.equal(via(row.provider, row.model), key, row.name)
    if (row.router) assert.equal(via('openrouter', row.router), key, row.name)
  }
})

test('a future version and each offer use the publisher namespace, without changing the route', () => {
  for (const [owner, key] of Object.entries({
    'meta-llama': 'meta',
    'x-ai': 'xai',
    'z-ai': 'zhipu',
    mistralai: 'mistral',
    moonshotai: 'moonshot',
    'bytedance-seed': 'bytedance',
    'prime-intellect': 'primeintellect',
    'ibm-granite': 'ibm',
    inclusionai: 'ling',
    subquadratic: 'subq',
    thinkingmachines: 'thinkingmachines',
    deepseek: 'deepseek',
    Qwen: 'qwen',
    nvidia: 'nvidia',
    baichuan: 'baichuan',
  })) {
    for (const variant of ['', ':free', ':tee']) {
      const model = owner + '/future-9000' + variant
      const step = Object.freeze({ provider: 'openrouter', model })
      assert.equal(publisherKey(step), key)
      assert.equal(publisherKey({ provider: 'openrouter', router: model, model, creator: 'unrelated' }), key)
    }
  }
})

test('a new publisher or a fine-tune does not inherit the base model or the gateway logo', () => {
  assert.equal(via('openrouter', 'tngtech/deepseek-r1t2-chimera'), 'tngtech')
  assert.equal(via('openrouter', 'sao10k/llama-3'), 'sao10k')
  assert.equal(via('openrouter', 'new-studio/gpt-99:free'), 'newstudio')
  assert.equal(via('openrouter', 'cognitivecomputations/dolphin-mistral-24b-venice-edition'), 'venice')
})

test('model ids from local runners and aggregator accounts support aliases and bare families', () => {
  assert.equal(via('siliconflow', 'deepseek-ai/DeepSeek-V3.2'), 'deepseek')
  assert.equal(via('siliconflow', 'Qwen/Qwen3.6-27B'), 'qwen')
  assert.equal(via('siliconflow', 'zai-org/GLM-8'), 'zhipu')
  assert.equal(via('ollama', 'llama3.2:8b'), 'meta')
  assert.equal(via('ollama', 'library/qwen4:latest'), 'qwen')
  assert.equal(via('openwebui', 'gpt-oss:20b'), 'openai')
  assert.equal(via('bedrock', 'us.anthropic.claude-7-v1:0'), 'anthropic')
  assert.equal(via('codex', 'gpt-future'), 'openai')
})

test('a scored but unrouted model may show its creator without acquiring a route', () => {
  const aa = parseAnalysis({
    intelligence_index_version: 5.1,
    data: [
      {
        name: 'Example Model',
        slug: 'example-99',
        model_creator: { name: 'Moonshot AI' },
        evaluations: { artificial_analysis_intelligence_index: 75 },
      },
    ],
  })
  const [model] = assemble(null, aa, '2030-01-01')
  assert.equal(publisherKey(model), 'moonshot')
  assert.equal(model.provider, null)
  assert.equal(model.router, '')
  assert.equal(publisherKey({ provider: null, model: '', slug: 'gemini-99' }), 'google')
})
