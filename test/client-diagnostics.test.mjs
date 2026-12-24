import assert from 'node:assert/strict'
import test from 'node:test'
import { loginChecks } from '../shared/client-diagnostics.mjs'

const base = { id: 'codex', status: 'login', cliInstalled: true, browserLogin: 'waiting' }
const inspect = (row, terminal) => loginChecks({ ...base, ...row }, 'en', terminal)
const states = (row, terminal) => inspect(row, terminal).map((check) => check.state)

test('diagnostics never equate a browser launch, CLI exit or login with exact model access', () => {
  assert.deepEqual(states({}), ['ok', 'pending', 'pending', 'idle'])
  assert.deepEqual(states({ browserError: 'open' }), ['ok', 'issue', 'pending', 'idle'])
  assert.deepEqual(states({ browserLogin: 'verifying' }), ['ok', 'ok', 'pending', 'idle'])
  assert.deepEqual(states({ browserLogin: 'failed', browserError: 'unverified' }), [
    'ok',
    'ok',
    'issue',
    'idle',
  ])
  assert.deepEqual(states({ status: 'ready' }), ['ok', 'ok', 'ok', 'idle'])
  assert.deepEqual(states({ status: 'ready', verifiedModels: ['alpha'] }), ['ok', 'ok', 'ok', 'ok'])
  assert.deepEqual(states({ status: 'missing', cliInstalled: false, desktopInstalled: true }), [
    'issue',
    'idle',
    'idle',
    'idle',
  ])
})

test('terminal handoff is not a callback and subscription checks do not authorize an old model', () => {
  const cli = { id: 'gemini', status: 'installed', browserLogin: undefined }
  assert.deepEqual(states(cli, 'failed'), ['ok', 'issue', 'idle', 'idle'])
  assert.deepEqual(states(cli, 'window'), ['ok', 'ok', 'idle', 'idle'])
  assert.deepEqual(states({ ...cli, verifiedModels: ['example'] }, 'terminal'), ['ok', 'ok', 'idle', 'ok'])
  const qwen = { ...cli, id: 'qwencli', qwenBlocked: true, verifiedModels: ['previous'] }
  assert.deepEqual(states({ ...qwen, qwenLogin: 'offline' }), ['ok', 'idle', 'idle', 'idle'])
  assert.deepEqual(states({ ...qwen, qwenLogin: 'starting', qwenModelCheck: true }), [
    'ok',
    'ok',
    'ok',
    'pending',
  ])
  assert.deepEqual(states({ ...qwen, qwenLogin: 'failed', qwenError: 'subscription' }), [
    'ok',
    'ok',
    'ok',
    'issue',
  ])
})

test('Qwen diagnostics distinguish a connection loss from an expired session and a missing subscription', () => {
  const row = {
    id: 'qwencli',
    status: 'installed',
    qwenBlocked: true,
    qwenLogin: 'failed',
    qwenModelCheck: true,
    qwenError: 'network',
  }
  const en = loginChecks(row, 'en')
  assert.match(en[3].text, /reconnect.+refresh/i)
  assert.doesNotMatch(en[3].text, /subscription|plan/i)
  assert.match(loginChecks(row, 'zh')[3].text, /联网.+刷新/)
  for (const qwenError of ['expired', 'denied']) {
    const rejected = loginChecks({ ...row, qwenError }, 'en')
    assert.equal(rejected[2].state, 'issue')
    assert.match(rejected[2].text, new RegExp(qwenError))
  }
  assert.match(loginChecks({ ...row, qwenError: 'subscription' }, 'en')[3].text, /plan/)
})

test('diagnostics localize fixed messages and never propagate arbitrary CLI output or account identifiers', () => {
  const row = {
    ...base,
    status: 'ready',
    detail: 'private',
    name: 'private',
    url: 'https://private',
    verifiedModels: ['private-model'],
    email: 'private@example.org',
    browserError: 'private',
  }
  const zh = JSON.stringify(loginChecks(row, 'zh'))
  const en = JSON.stringify(loginChecks(row, 'en'))
  assert.match(zh, /型号/)
  assert.match(en, /model/i)
  assert.doesNotMatch(en, /[\u4e00-\u9fff]/)
  assert.doesNotMatch(zh + en, /private|https:|@/)
})
