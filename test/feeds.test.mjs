import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAnalysis, parseRouter } from '../server/feeds.mjs'
import { validModel } from '../server/engine.mjs'

const architecture = { input_modalities: ['text', 'image'], output_modalities: ['text'] }
const route = {
  id: 'example/test-1.0',
  name: 'Example: Test 1.0',
  canonical_slug: 'example/test-1.0-20261201',
  architecture,
  endpoints: ['/api/v1/chat/completions'],
  pricing: { prompt: '0.00000007', completion: '0.000004' },
}
const list = (...items) => parseRouter({ data: items })
const measured = (name, slug, value) => ({
  name,
  slug,
  evaluations: { artificial_analysis_intelligence_index: value },
})
const analyze = (...data) => parseAnalysis({ intelligence_index_version: 5.1, data })

test('OpenRouter preserves separate offers and projects text metadata only', () => {
  const data = list(
    {
      ...route,
      endpoints: ['/api/v1/chat/completions', '/api/v1/responses'],
      context_length: 24000,
      top_provider: { context_length: 16000, max_completion_tokens: 4096 },
      created: 1700000000,
      expiration_date: '2028-02-29',
      benchmarks: { artificial_analysis: { intelligence_index: 53.25 } },
      is_open_weight: true,
      description: 'do not store',
      endpoint: 'https://untrusted.invalid',
      apiKey: 'do not store',
    },
    route,
    { ...route, id: route.id + ':free', pricing: { prompt: '0', completion: '0' } },
    { ...route, id: route.id + ':tee', pricing: { prompt: '3e-7' } },
  )
  assert.deepEqual(
    data.map((m) => m.id),
    [route.id, route.id + ':free', route.id + ':tee'],
  )
  assert.ok(data.every((m) => validModel.test(m.id)))
  assert.deepEqual(data[0], {
    id: route.id,
    name: route.name,
    canonical: route.canonical_slug,
    context: 24000,
    outputLimit: 4096,
    inputPrice: 0.07,
    outputPrice: 4,
    created: 1700000000,
    expires: '2028-02-29',
    score: 53.25,
    open: true,
  })
  assert.equal(data[1].inputPrice, 0)
  assert.equal(data[1].outputPrice, 0)
  assert.equal(data[2].inputPrice, 0.3)
  assert.equal(data[2].outputPrice, null)
})

test('aliases, indirect routers, invalid IDs, media and batch endpoints are ineligible for chat', () => {
  for (const override of [
    ...[
      '~lab/latest',
      'lab/model-latest',
      'lab/test:batch',
      'openrouter/free',
      'openrouter/auto',
      'lab/../x',
      'lab/x?foo',
      'lab/x#y',
      'lab/' + 'x'.repeat(125),
    ].map((id) => ({ id })),
    { name: 'Invis\u202eible' },
    { name: 'Hello\nworld' },
    { canonical_slug: 'https://untrusted.invalid' },
    { architecture: null },
    { architecture: { ...architecture, input_modalities: ['audio'] } },
    { architecture: { ...architecture, output_modalities: ['image', 'text'] } },
    { endpoints: ['/api/v1/batches'] },
    { pricing: { prompt: '-1', completion: '-1' } },
  ])
    assert.throws(() => list({ ...route, ...override }), /文本模型/)
})

test('unknown prices and scores are not converted to zeros or usable data', () => {
  for (const value of [
    undefined,
    null,
    false,
    [],
    {},
    '',
    ' ',
    '-2',
    'Infinity',
    'NaN',
    '0x0',
    '0e-9999',
    Infinity,
    NaN,
    -2,
  ]) {
    const [entry] = list({
      ...route,
      pricing: { prompt: value, completion: value },
      benchmarks: { artificial_analysis: { intelligence_index: value } },
      expiration_date: '2027-02-29',
      context_length: -1,
      created: 1700000000000,
      top_provider: { context_length: 128000, max_completion_tokens: 0.2 },
    })
    assert.equal(entry.inputPrice, null)
    assert.equal(entry.outputPrice, null)
    assert.equal(entry.score, null)
    assert.equal(entry.expires, null)
    assert.equal(entry.context, 128000)
    assert.equal(entry.outputLimit, null)
    assert.equal(entry.created, 0)
  }
})

test('Artificial Analysis keeps the highest measurement per slug and stable ties across pages', () => {
  const data = analyze(
    measured('One (Low)', 'one', 11),
    measured('Two Max', 'two', 42),
    measured('One (Max, Default Fallback)', 'one', 42),
    measured('One (Medium)', 'one', 21),
    measured('Third (Vision)', 'third', 0),
    measured('Fourth (Xhigh)', 'fourth', 43.125),
    measured('Not measured', 'no-score', null),
    measured('Invalid', '../invalid', 77),
    null,
  )
  assert.deepEqual(data, {
    version: '5.1',
    models: [
      { name: 'Fourth', slug: 'fourth', score: 43.125, effort: 'Xhigh' },
      { name: 'One', slug: 'one', score: 42, effort: 'Max, Default Fallback' },
      { name: 'Two Max', slug: 'two', score: 42, effort: '' },
      { name: 'Third (Vision)', slug: 'third', score: 0, effort: '' },
    ],
  })
})

test('broken feeds, schema changes, missing versions and empty score sets fail closed', () => {
  for (const bad of [null, {}, { data: null }, { data: [] }, { error: 'bad', data: [route] }]) {
    assert.throws(() => parseRouter(bad))
    assert.throws(() => parseAnalysis(bad))
  }
  for (const value of [null, -1, 101, '45', false, NaN]) {
    assert.throws(() => analyze(measured('One', 'one', value)), /智能指数/)
  }
  for (const version of [null, undefined, '5.1', 0, -1, NaN]) {
    assert.throws(
      () => parseAnalysis({ intelligence_index_version: version, data: [measured('One', 'one', 45)] }),
      /版本/,
    )
  }
})
