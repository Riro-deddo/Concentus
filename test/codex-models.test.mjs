import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCodexModels } from '../server/codex-models.mjs'

function entry(slug, extra) {
  return {
    slug,
    visibility: 'list',
    supported_in_api: true,
    input_modalities: ['text', 'image'],
    available_access_programs: { cyber: ['standard'] },
    ...extra,
  }
}

test('Codex only exposes unique visible text model IDs with explicit access', () => {
  const models = [
    entry('model-a', { description: 'private' }),
    entry('model-a'),
    entry('hidden', { visibility: 'hide' }),
    entry('not-supported', { supported_in_api: false }),
    entry('image-only', { input_modalities: ['image'] }),
    entry('bundled', { available_access_programs: null }),
    entry('unconfirmed', { available_access_programs: { cyber: [] } }),
    entry('restricted', { available_access_programs: { cyber: ['daybreakBlue'] } }),
    entry('model-b', { available_access_programs: { cyber: ['daybreakBlue', 'standard'] } }),
  ]
  assert.deepEqual(parseCodexModels(JSON.stringify({ models })), ['model-a', 'model-b'])
})

test('Codex ignores malformed entries and never infers missing permissions', () => {
  const models = [
    null,
    entry('bad model --arg'),
    entry(['array']),
    entry('unknown', { supported_in_api: 'true' }),
    entry('absent', { available_access_programs: undefined }),
    entry('bad-program', { available_access_programs: { cyber: 'standard' } }),
    entry('bad-modality', { input_modalities: 'text' }),
    entry('unknown-visibility', { visibility: undefined }),
  ]
  assert.deepEqual(parseCodexModels(JSON.stringify({ models })), [])
})

test('Codex rejects invalid, failed, and oversized catalogs', () => {
  const models = [entry('model')]
  for (const output of [
    undefined,
    'private diagnostic',
    'null',
    '{}',
    JSON.stringify({ models: {} }),
    JSON.stringify({ models, error: 'access denied' }),
    JSON.stringify({ models: Array(1001).fill(models[0]) }),
    JSON.stringify({ models, metadata: '测'.repeat(3 * 1024 * 1024) }),
  ]) {
    assert.deepEqual(parseCodexModels(output), [])
  }
})
