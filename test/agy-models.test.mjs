import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAgyModels } from '../shared/agy-models.mjs'

const flash = { id: 'gemini-3.7-flash-high', label: 'Gemini 3.7 Flash (High)' }
const envelope = (models) => ({ status: 'SUCCESS', command: { name: 'models', data: { models } } })

test('agy reads only the successful models command data and preserves exact IDs in order', () => {
  const next = { id: 'future-2-fast', label: 'Future Fast' }
  const value = { ...envelope([flash, next, flash]), response: 'unrelated output' }
  assert.deepEqual(parseAgyModels(JSON.stringify(value)), [flash.id, next.id])
})

test('agy accepts complete tab or aligned model rows and never converts labels into model IDs', () => {
  const row = flash.id + '\t' + flash.label
  const neon = 'gemini-4-neon-high            Gemini Neon (High)'
  const orchestrator = 'gemini-pro-orchestrator       Orchestrator (Carbon)'
  assert.deepEqual(parseAgyModels([row, neon, row, orchestrator, ''].join('\r\n')), [
    flash.id,
    'gemini-4-neon-high',
    'gemini-pro-orchestrator',
  ])
})

test('agy rejects errors, agent output, untyped arrays and partial or unexpected model records', () => {
  const ok = envelope([flash])
  for (const message of [
    { ...ok, status: 'ERROR' },
    { ...ok, error: 'auth failed' },
    { ...ok, command: { ...ok.command, name: 'agents' } },
    { status: 'SUCCESS', response: 'gemini-3.7-flash-high\tGemini 3.7 Flash (High)' },
    [flash],
    { models: [flash] },
    envelope([flash, null]),
    envelope([{ ...flash, available: false }]),
    envelope([{ ...flash, id: '--help' }]),
    envelope([{ ...flash, id: 'x'.repeat(129) }]),
    envelope([{ ...flash, label: '' }]),
    envelope([{ ...flash, label: '\x1b[31mGemini' }]),
  ])
    assert.deepEqual(parseAgyModels(JSON.stringify(message)), [])
})

test('agy fails closed on help text, mixed diagnostics, malformed columns and truncated output', () => {
  const row = flash.id + '\t' + flash.label
  for (const message of [
    null,
    '',
    42,
    'Error: Please sign in',
    'ID\tLABEL',
    'models\tList available models',
    flash.id,
    flash.id + ' ' + flash.label,
    'gemini-3.7-flash-high\tClaude',
    row + '\tquota',
    row + '\nWarning: partial list',
    'Loading...\n' + row,
    JSON.stringify(envelope([flash])).slice(0, -1),
    '\n'.repeat(1024 * 1024) + row,
  ])
    assert.deepEqual(parseAgyModels(message), [])
})
