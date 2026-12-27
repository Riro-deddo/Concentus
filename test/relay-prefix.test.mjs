import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionPlan } from '../shared/connection-plan.mjs'
import { catalogOffer, createTaskBudget, prepareTaskBudget, reviewedQuote } from '../server/task-budget.mjs'
import { createApiDispatch } from '../server/api-dispatch.mjs'
import { execute, validate } from '../server/engine.mjs'

const first = { provider: 'openrouter', model: 'example/text' }
const second = { provider: 'openrouter', model: 'example/fast' }
const last = { provider: 'ollama', model: 'qwen:8b' }
const relay = { mode: 'relay', steps: [first, second, last], prompt: 'Short note', tokenLimit: 1024 }
const quote = (model) => ({
  model,
  context: 10000,
  inputPrice: 1,
  outputPrice: 2,
  outputLimit: model === first.model ? 512 : 768,
})

test('catalog snapshots protect both implicit caps and explicit per-model budget previews', () => {
  let rate = quote(first.model)
  const live = (model) => (model === first.model ? rate : quote(model))
  const pinned = reviewedQuote(live, { [first.model]: catalogOffer(rate) }, 'en')
  const spec = validate({ ...relay, limits: { usd: 1 } })
  const before = prepareTaskBudget(spec, { quote: live })
  assert.equal(pinned(first.model).outputLimit, 512)
  assert.deepEqual(
    before.plannedPolicies.map((p) => p.outputLimit),
    before.preview.relayLimits,
  )
  for (const outputLimit of [1024, 300]) {
    rate = { ...rate, outputLimit }
    assert.throws(() => pinned(first.model), /changed/)
    const next = prepareTaskBudget(spec, { quote: live })
    assert.notEqual(next.stamp, before.stamp)
    assert.equal(next.plannedPolicies[0].outputLimit, outputLimit)
    assert.deepEqual(
      next.plannedPolicies.map((p) => p.outputLimit),
      next.preview.relayLimits,
    )
  }
  rate = { ...quote(first.model), inputPrice: 2 }
  const updated = prepareTaskBudget(spec, { quote: live })
  assert.equal(before.plannedPolicies[0].rate.inputPrice, 1)
  assert.equal(updated.plannedPolicies[0].rate.inputPrice, 2)
  assert.notEqual(updated.stamp, before.stamp)
  assert.throws(() => pinned(first.model), /changed/)
  rate = undefined
  assert.throws(() => pinned(first.model), /changed/)
})

test('an unreachable leg blocks every later handoff across connections, even when the last model is free', () => {
  const one = (id) => (id === first.provider ? 1 : Infinity)
  for (const limits of [undefined, { calls: 2 }, { usd: 0.05 }]) {
    const spec = validate({ ...relay, limits })
    const result = connectionPlan(spec, one)
    assert.equal(result.blockedAt, 1)
    assert.equal(result.reason, 'connection')
    assert.equal(result.maximum, 1)
    assert.equal(result.routes.get('ollama').capacity, 0)
    assert.throws(() => prepareTaskBudget(spec, { apiLimits: () => ({ calls: 1 }), quote }), /第 2 棒/)
    const reordered = connectionPlan({ ...spec, steps: [first, last, second] }, one)
    assert.equal(reordered.maximum, 2)
    assert.equal(reordered.blockedAt, 2)
    assert.equal(reordered.routes.get('ollama').capacity, 1)
  }
  const empty = connectionPlan(relay, () => 0)
  assert.equal(empty.maximum, 0)
  assert.equal(empty.blockedAt, 0)
  const trimmed = connectionPlan({ ...relay, limits: { calls: 1 } })
  assert.equal(trimmed.reason, 'calls')
  assert.equal(trimmed.maximum, 1)
})

test('sequential reservation uses exact nanodollars, excludes restored legs and preserves boundary equality', () => {
  const spec = validate({ ...relay, limits: { usd: 0.011024 } })
  const costs = createTaskBudget({ ...spec, quote }).policies()
  const result = connectionPlan(spec, undefined, costs)
  assert.equal(result.maximum, 1)
  assert.equal(result.reason, 'usd')
  assert.equal(result.fullUsd, 0.02256)
  assert.equal(result.prefixUsd, 0.011024)
  const resumed = connectionPlan(
    { ...spec, resume: [{ text: 'Saved.' }], limits: { usd: 0.011536 } },
    undefined,
    costs,
  )
  assert.equal(resumed.maximum, 2)
  assert.equal(resumed.fullUsd, 0.011536)
  assert.equal(resumed.prefixUsd, resumed.fullUsd)
  assert.equal(resumed.blockedAt, undefined)
})

test('an explicitly shortened one-leg relay keeps the handoff prompt, output cap and saved partial draft', async () => {
  assert.throws(() => validate({ ...relay, steps: [first] }))
  const spec = validate({ ...relay, steps: [first], relayPrefix: true })
  const requests = [],
    rows = []
  const clients = { apiLimits: () => ({ calls: 1, outputTokens: 2048 }), quote }
  const apiDispatch = createApiDispatch(clients, spec)
  await execute(spec, {
    quote,
    apiDispatch,
    executionDetails: true,
    signal: new AbortController().signal,
    emit: (row) => (rows[row.index] = row),
    invoke: async (req) => {
      requests.push(req)
      return { text: 'A retained fragment.', limited: true, outputTokens: 512 }
    },
  })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].outputLimit, 512)
  assert.match(requests[0].prompt, /512.*435/)
  assert.equal(rows[0].exhausted, true)
  assert.equal(rows[0].output, 'A retained fragment.')
  assert.equal(rows[0].effectiveTokenLimit, 512)
})

test('different models sharing a connection get distinct effective caps on preview, request and receipt', async () => {
  const spec = validate({ mode: 'parallel', prompt: 'Plans', steps: [first, second] })
  const clients = { apiLimits: () => ({ calls: 2, outputTokens: 640 }), quote }
  const apiDispatch = createApiDispatch(clients, spec)
  const policies = createTaskBudget({ ...spec, quote, apiDispatch }).policies()
  assert.deepEqual(
    policies.map((s) => s.source),
    ['catalog', 'connection'],
  )
  assert.deepEqual(
    policies.map((s) => s.outputLimit),
    [512, 640],
  )
  const rows = [],
    seen = new Map()
  await execute(spec, {
    apiDispatch,
    quote,
    signal: new AbortController().signal,
    executionDetails: true,
    emit: (row) => (rows[row.index] = row),
    invoke: async (req) => {
      seen.set(req.model, req.outputLimit)
      return 'Answer'
    },
  })
  for (const [index, step] of spec.steps.entries()) {
    assert.equal(seen.get(step.model), policies[index].outputLimit)
    assert.equal(rows[index].effectiveTokenLimit, policies[index].outputLimit)
  }
})
