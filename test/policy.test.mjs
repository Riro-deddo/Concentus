import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseModel } from '../shared/policy.mjs'

const today = '2026-12-21'
const ready = (id) => ({ id, status: 'ready' })
const accounts = ['openai', 'anthropic', 'deepseek', 'openrouter'].map(ready)
const slot = { id: 'row', provider: 'openai', model: 'example-2.0', instruction: '检查答案' }
const base = {
  provider: 'openai',
  model: slot.model,
  router: 'openai/example-2.0',
  created: 10,
  score: 50,
  inputPrice: 0.1,
  outputPrice: 0.2,
  expires: null,
  retired: false,
}
const choose = (policy, items, clients = accounts, overrides = {}) =>
  chooseModel({ ...slot, policy, ...overrides }, items, clients, today)
const step = (provider, model) => ({ provider, model, instruction: slot.instruction })
const offer = (model, created) => ({ ...base, model, router: 'openai/' + model, created })

test('fixed is the default and exposes no policy fields in the task sent for confirmation', () => {
  assert.deepEqual(chooseModel({ ...slot, budget: 3 }, [], []), step(slot.provider, slot.model))
  assert.deepEqual(choose('fixed', [], [], { provider: 'museManual', model: '' }), step('museManual', ''))
  assert.throws(() => choose('unexpected', [base]), /策略/)
})

test('latest follows only newer releases of the same provider, publisher, tier and offer', () => {
  const items = [
    base,
    offer('example-1.9', 100),
    offer('example-2.1-mini', 99),
    offer('example-2.1-pro', 98),
    offer('example-2.1-nano', 97),
    offer('example-2.1-preview', 96),
    offer('example-2.1', 21),
    offer('example-2.2', 22),
    { ...offer('example-3.0', 23), provider: 'anthropic', router: 'anthropic/example-3.0' },
    offer('example-4.0', 9),
  ]
  assert.deepEqual(choose('latest', items), step('openai', 'example-2.2'))
  assert.deepEqual(
    choose('latest', [...items, offer('example-2.3:tee', 101), offer('example-2.3:free', 102)], accounts, {
      provider: 'openrouter',
      model: base.router,
    }),
    step('openrouter', 'openai/example-2.2'),
  )
  assert.equal(
    choose('latest', items, [{ ...ready('openai'), accountModels: ['example-2.1'] }]).model,
    'example-2.1',
  )
  assert.throws(() => choose('latest', items, [{ ...ready('openai'), accountModels: [] }]), /同系列/)
})

test('latest handles calendar snapshots without downgrading to a late listing', () => {
  const pinned = 'example-5-2026-02-12'
  for (const older of ['example-5-2025-09-01', 'example-5-20260122', 'example-5-2026-02-30']) {
    const items = [offer(pinned, 1), offer(older, 3)]
    assert.equal(choose('latest', items, accounts, { model: pinned }).model, pinned)
  }
  const newer = 'example-5-2027-01-01'
  const items = [offer(pinned, 1), offer(newer, 2), offer('example-5-2026-12-23', 3)]
  assert.equal(choose('latest', items, accounts, { model: pinned }).model, newer)
  const short = 'deepseek-v4.1-flash-1214'
  const stale = 'deepseek-v4.1-flash-1017'
  assert.equal(choose('latest', [offer(short, 1), offer(stale, 2)], accounts, { model: short }).model, short)
})

test('latest keeps ambiguous families, missing creation dates, and model sizes pinned', () => {
  for (const [from, to, expected, created = 10] of [
    ['claude-opus-5-5', 'claude-opus-5-6', 'claude-opus-5-6'],
    ['qwen4-max', 'qwen5-max', 'qwen5-max'],
    ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214', 'deepseek-v4.1-flash-1214'],
    ['test-3-7b', 'test-4-70b', 'test-3-7b'],
    ['test-7b', 'test-70b', 'test-7b'],
    ['test-4096', 'test-8192', 'test-4096'],
    ['foo', 'foo-v2', 'foo'],
    ['test-1', 'test-2', 'test-1', 0],
  ])
    assert.equal(
      choose('latest', [offer(from, created), offer(to, 11)], accounts, { model: from }).model,
      expected,
    )
})

test('smart honors account model visibility, ignores manual/unmapped routes and requires client login', () => {
  const unknown = { score: 99, model: 'unknown', router: 'unknown/item' }
  const items = [
    base,
    { ...unknown, provider: null },
    { ...unknown, provider: 'museManual' },
    { ...unknown, provider: 'deepseekWeb' },
    { ...base, model: 'not-available', router: 'openai/restricted', score: 75 },
    { ...base, model: 'no-score', score: null },
  ]
  assert.deepEqual(
    choose('smart', items, [
      { ...ready('openai'), status: 'configured', accountModels: [slot.model] },
      { ...ready('openrouter'), accountModels: [base.router] },
      ready('museManual'),
      ready('deepseekWeb'),
      { id: 'codex', status: 'installed' },
    ]),
    step('openai', slot.model),
  )
  assert.deepEqual(choose('smart', [base], [ready('codex')]), step('codex', base.model))
  assert.throws(
    () =>
      choose('smart', items, [
        { id: 'codex', status: 'installed' },
        { id: 'openai', status: 'login' },
      ]),
    /没有可用/,
  )
})

test('equal scores retain the exact caller selection and otherwise prefer direct API over a proxy', () => {
  const same = { ...base, provider: 'anthropic', model: 'another', router: 'anthropic/another' }
  assert.deepEqual(choose('smart', [same, base]), step('openai', slot.model))
  assert.deepEqual(
    choose('smart', [same, base], accounts, { provider: 'openrouter', model: base.router }),
    step('openrouter', base.router),
  )
  assert.deepEqual(
    choose('smart', [{ ...base, provider: 'openrouter', model: base.router }, same]),
    step('anthropic', same.model),
  )
  assert.deepEqual(choose('smart', [base, { ...same, score: 51 }]), step('anthropic', same.model))
})

test('retirement and expiration block OpenRouter offers only, including the expiration date itself', () => {
  for (const change of [{ retired: true }, { expires: today }, { expires: '2026-12-20' }]) {
    const item = { ...base, ...change }
    assert.deepEqual(choose('smart', [item]), step('openai', slot.model))
    assert.throws(() => choose('smart', [item], [ready('openrouter')]), /没有可用/)
    assert.throws(
      () => choose('latest', [item], accounts, { provider: 'openrouter', model: base.router }),
      /同系列/,
    )
  }
  assert.deepEqual(
    choose('smart', [{ ...base, expires: '2026-12-22' }], [ready('openrouter')]),
    step('openrouter', base.router),
  )
})

test('domestic selects a configured domestic API only and never falls back to an international proxy', () => {
  const local = { ...base, provider: 'deepseek', model: 'flash', router: 'deepseek/flash', score: 40 }
  assert.deepEqual(choose('domestic', [base, local]), step('deepseek', 'flash'))
  assert.throws(() => choose('domestic', [base, local], [ready('openrouter'), ready('openai')]), /国内/)
})

test('value requires both prices and a valid cap, then prefers higher score and lower combined cost', () => {
  const cheap = { ...base, provider: 'openrouter', model: 'lab/cheap', router: '', inputPrice: 0.05 }
  const free = { ...base, router: 'lab/free', inputPrice: 0, outputPrice: 0, score: 41 }
  const items = [
    base,
    free,
    { ...base, router: 'lab/unknown', score: 98, inputPrice: null },
    { ...base, router: 'lab/negative', score: 93, outputPrice: -1 },
    { ...base, router: 'lab/expensive', score: 80, inputPrice: 2 },
  ]
  const evaluate = (budget, rows = items, clients = accounts) => choose('value', rows, clients, { budget })
  assert.deepEqual(evaluate(0.3), step('openrouter', base.router))
  assert.deepEqual(evaluate(0.3, [...items, cheap]), step('openrouter', cheap.model))
  assert.deepEqual(evaluate(0), step('openrouter', free.router))
  assert.throws(() => evaluate(0, [base]), /限价/)
  assert.throws(() => evaluate(10, items, [ready('openai')]), /OpenRouter/)
  for (const bad of [null, -1, undefined, NaN, Infinity, '5']) assert.throws(() => evaluate(bad), /上限/)
})
