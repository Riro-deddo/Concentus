import { createHash } from 'node:crypto'
import {
  BudgetError,
  budgetSteps,
  relayOutputLimit,
  validateLimits,
  validateRoutes,
} from '../shared/budget-controls.mjs'
import { translator } from '../shared/language.mjs'
import { connectionPlan } from '../shared/connection-plan.mjs'
import { createApiDispatch } from './api-dispatch.mjs'

export { BudgetError }

// Account in whole nanodollars. Round each charge up independently, including
// sub-cent prices, and compare as integers rather than summing floats.
const dollars = (units) => Number(units) / 1e9
function charge(tokens, price) {
  const [decimal, exp = 0] = String(price).split('e')
  const places = (decimal.split('.')[1]?.length ?? 0) - Number(exp) - 3
  const units = BigInt(decimal.replace('.', '')) * BigInt(tokens)
  if (places <= 0) return units * 10n ** BigInt(-places)
  const scale = 10n ** BigInt(places)
  return (units + scale - 1n) / scale
}
function validRate(rate, model) {
  return (
    !!rate &&
    rate.model === model &&
    Number.isSafeInteger(rate.context) &&
    rate.context > 0 &&
    [rate.inputPrice, rate.outputPrice].every((n) => Number.isFinite(n) && n >= 0 && n <= 1e12) &&
    (rate.outputLimit == null || (Number.isSafeInteger(rate.outputLimit) && rate.outputLimit > 0))
  )
}

// An implicit connection or relay cap still depends on a catalog snapshot,
// even when the user did not set a monetary budget.
export function catalogOffer(rate) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        rate?.model,
        rate?.context,
        rate?.inputPrice,
        rate?.outputPrice,
        rate?.outputLimit,
        rate?.expires,
      ]),
    )
    .digest('hex')
}

export function reviewedQuote(quote, pins, language) {
  if (!pins) return quote
  return (model) => {
    const rate = quote?.(model)
    if (!Object.hasOwn(pins, model) || pins[model] !== catalogOffer(rate))
      throw new BudgetError(
        translator(language)(
          '模型报价或输出上限已变化，请重新核对后再发送。',
          'The model price or cap changed. Review it before sending again.',
        ),
      )
    return rate
  }
}

export function createTaskBudget(spec) {
  const { limits: raw, steps, language, invoke, quote, tokenLimit } = spec
  const t = translator(language)
  const limits = validateLimits(raw, language)
  const remaining = budgetSteps(spec)
  const revisions = new Map(remaining.map(({ provider }) => [provider, spec.connectionRevision?.(provider)]))
  validateRoutes(limits, remaining, language)
  const cap = limits?.usd === undefined ? undefined : BigInt(Math.round(limits.usd * 1e6)) * 1000n
  const perCall = Math.min(limits?.outputTokens ?? Infinity, tokenLimit ?? Infinity)
  const allowed = new Set(remaining.map((step) => JSON.stringify([step.provider, step.model])))
  const receipts = new Map()
  let calls = 0,
    reserved = 0n,
    overage = 0n,
    estimated = 0n,
    estimatedCalls = 0,
    local = 0

  // The aggregate reservation alone cannot distinguish an input-price increase
  // offset by an output-price decrease, or two models exchanging rates.
  const offers = new Map()
  function fingerprint() {
    return createHash('sha256')
      .update(JSON.stringify([[...offers], [...revisions]]))
      .digest('hex')
  }
  function price(step, planning = false, apiDispatch = spec.apiDispatch) {
    if (!step || !allowed.has(JSON.stringify([step.provider, step.model])))
      throw new BudgetError(
        t('模型与预算计划不符，请重新确认。', 'The model changed. Confirm the budget again.'),
      )
    const rate = step.provider === 'openrouter' ? quote?.(step.model) : undefined
    const known = validRate(rate, step.model)
    const strict = cap !== undefined && step.provider === 'openrouter'
    if (strict && !known)
      throw new BudgetError(
        t(
          step.model + ' 没有可核实的完整文本报价。请刷新模型库，或改用支持预算的模型。',
          'No verified text rate for ' + step.model + '. Refresh the catalog or choose a supported model.',
        ),
      )
    const defaulted = strict && !Number.isFinite(perCall)
    let limit = defaulted ? 4096 : perCall
    const requested = limit
    if (apiDispatch)
      limit = apiDispatch.outputLimit(step.provider, Number.isFinite(limit) ? limit : undefined) ?? Infinity
    const connected = limit
    if (strict || (Number.isFinite(limit) && rate?.model === step.model))
      limit = relayOutputLimit(limit, rate)
    if (step.provider === 'openrouter') {
      const offer = JSON.stringify([
        rate?.model,
        rate?.context,
        rate?.inputPrice,
        rate?.outputPrice,
        rate?.outputLimit,
        rate?.expires,
        limit,
      ])
      if (offers.has(step.model) && offers.get(step.model) !== offer)
        throw new BudgetError(
          t(
            '模型报价或输出上限已改变，请重新确认预算。',
            'Model prices or output limits changed. Review the budget again.',
          ),
        )
      if (planning) offers.set(step.model, offer)
    }
    // A character estimate cannot bound tokenizer overhead. Reserve the
    // entire advertised input window and cap the actual response upstream.
    const reserve = strict ? charge(rate.context, rate.inputPrice) + charge(limit, rate.outputPrice) : 0n
    return {
      local: step.provider === 'ollama',
      rate: known ? rate : undefined,
      strict,
      reserve,
      source:
        limit < connected
          ? 'catalog'
          : limit < requested
            ? 'connection'
            : defaulted
              ? 'default'
              : tokenLimit && tokenLimit === requested
                ? 'relay'
                : 'task',
      outputLimit: Number.isFinite(limit) ? limit : undefined,
    }
  }

  function check(total, amount) {
    if (total > (limits?.calls ?? Infinity))
      throw new BudgetError(
        t(
          '需要最多 ' + total + ' 次调用，超过设定的 ' + limits.calls + ' 次。请减少步骤或提高上限。',
          'The plan needs up to ' +
            total +
            ' calls, above your limit of ' +
            limits.calls +
            '. Reduce the plan or raise the limit.',
        ),
      )
    if (cap !== undefined && amount > cap)
      throw new BudgetError(
        t(
          '按完整上下文及输出上限需预留 $' + dollars(amount) + '，超过 $' + limits.usd + ' 的预算。',
          'Reserving the full context and output cap requires $' +
            dollars(amount) +
            ', above the $' +
            limits.usd +
            ' limit.',
        ),
      )
  }

  const plannedPolicies = []
  function describe({ outputLimit, source, reserve, rate }) {
    return {
      ...(outputLimit && { outputLimit, source }),
      nano: String(reserve),
      ...(rate && {
        rate: {
          router: rate.model,
          inputPrice: rate.inputPrice,
          outputPrice: rate.outputPrice,
          context: rate.context,
        },
      }),
    }
  }
  function preflight(plan, optional = [], slots = 0, routes) {
    const row = ({ index }) => {
      const entry = price(steps[index], true)
      plannedPolicies[index] = describe(entry)
      return entry
    }
    const required = plan.map(row)
    // Live speakers are chosen dynamically. Any remaining speaker could
    // take a turn, so budget for the most expensive permitted subset.
    if (slots > 0) {
      const left = new Map()
      for (const [id, route] of routes ?? []) left.set(id, route.capacity)
      required.push(
        ...optional
          .filter(({ index }) => left.get(steps[index].provider) !== 0)
          .map((call) => ({ ...row(call), provider: steps[call.index].provider }))
          .sort((a, b) => (a.reserve > b.reserve ? -1 : a.reserve < b.reserve ? 1 : 0))
          .filter(({ provider }) => {
            const remaining = left.get(provider) ?? Infinity
            if (!remaining) return false
            left.set(provider, remaining - 1)
            return true
          })
          .slice(0, slots),
      )
    }
    const amount = required.reduce((sum, entry) => sum + entry.reserve, reserved)
    check(calls + required.length, amount)
    return {
      calls: calls + required.length,
      reservedUsd: dollars(amount),
      ...(tokenLimit && { relayLimits: required.map((entry) => entry.outputLimit) }),
      unpricedCalls: required.filter((entry) => !entry.local && !entry.strict).length,
    }
  }

  function summary() {
    let reported = 0
    for (const value of receipts.values()) reported += value
    const reportedCalls = receipts.size
    return {
      calls,
      reservedUsd: dollars(reserved),
      ...(overage > 0n && { exposureUsd: dollars(reserved + overage) }),
      unpricedCalls: calls - local - reportedCalls - estimatedCalls,
      ...(reportedCalls && { reportedCalls, reportedUsd: reported }),
      ...(estimatedCalls && { estimatedCalls, estimatedUsd: dollars(estimated) }),
    }
  }

  async function run(step, onReserved, onBilled, apiDispatch = spec.apiDispatch) {
    step.signal?.throwIfAborted()
    if (revisions.get(step.provider) !== spec.connectionRevision?.(step.provider))
      throw new BudgetError(
        t('模型连接已变更，请重新确认。', 'The connection changed. Review the plan again.'),
      )
    const { rate, strict, reserve, local: isLocal, outputLimit: planned } = price(step, false, apiDispatch)
    if (tokenLimit && step.tokenLimit !== undefined && step.tokenLimit !== planned)
      throw new BudgetError(
        t(
          '模型输出上限已改变，请重新确认接力预算。',
          'Model output limits changed. Review the relay budget again.',
        ),
      )
    // Preserve every unsettled reservation. An unusually large bill for one
    // request must not borrow another request's allowance, including on failure.
    if (strict && overage > 0n && reserved + overage + reserve > cap)
      throw new BudgetError(
        t(
          '已知费用超过原预留，继续调用将超出任务预算。此步骤未发送，请核对服务商账单。',
          'Costs exceeded the original reservation. This request would exceed your budget and was not sent. Check the provider bill.',
        ),
      )
    check(calls + 1, reserved + reserve)
    const outputLimit = apiDispatch ? apiDispatch.reserve(step.provider, planned, step) : planned
    // Synchronous admission before the first await. Keep reservations even
    // on timeout or cancellation: the provider may have accepted the request.
    calls++
    const requestId = calls
    reserved += reserve
    if (isLocal) local++
    onReserved?.(summary(), outputLimit)
    let cost, input, output
    let covered = reserve
    // A usage event may arrive before the stream closes or repeat in a
    // trailer. Account for the peak once, before another slot can open.
    function cover(amount) {
      if (strict && amount > covered) {
        overage += amount - covered
        covered = amount
      }
    }
    try {
      const { provider, model, prompt, language, signal, onDelta, onUsage } = step
      return await invoke({
        provider,
        model,
        prompt,
        signal,
        ...(language && { language }),
        ...(typeof onDelta === 'function' && { onDelta }),
        ...(typeof onUsage === 'function' && { onUsage }),
        ...(outputLimit !== undefined && { outputLimit, ...(tokenLimit && { tokenLimit: outputLimit }) }),
        ...(strict && { maxPrice: { prompt: rate.inputPrice, completion: rate.outputPrice, request: 0 } }),
        ...(step.provider === 'openrouter' && {
          onCost(value) {
            if (Number.isFinite(value) && value >= 0 && value <= 1000000 && value !== cost) {
              // A provider may repeat or revise the same request's total.
              // Make the updated amount visible even while the stream is open.
              receipts.set(requestId, value)
              cost = value
              // Convert exact decimal dollars to whole nanodollars.
              if (strict) cover(charge(1_000_000, value))
              onBilled?.({ reportedUsd: cost })
            }
          },
          onUsage(usage) {
            if (Number.isSafeInteger(usage?.inputTokens) && usage.inputTokens >= 0) input = usage.inputTokens
            if (Number.isSafeInteger(usage?.outputTokens) && usage.outputTokens >= 0)
              output = usage.outputTokens
            step.onUsage?.(usage)
          },
        }),
      })
    } finally {
      if (cost === undefined && rate && input !== undefined && output !== undefined) {
        const amount = charge(input, rate.inputPrice) + charge(output, rate.outputPrice)
        cover(amount)
        estimated += amount
        estimatedCalls++
        onBilled?.({ estimatedUsd: dollars(amount) })
      }
    }
  }

  // An unexpected provider overcharge can invalidate even a fully priced
  // plan. Suspend optional paid replies first. The final review must still
  // pass the hard budget check against all reservations and known overages.
  function allowReply(provider) {
    return provider !== 'openrouter' || !overage
  }
  function policies() {
    return remaining.map((step) => {
      return describe(price(step, true))
    })
  }
  return { preflight, invoke: run, summary, fingerprint, allowReply, policies, plannedPolicies }
}

export function prepareTaskBudget(spec, clients, apiDispatch) {
  const { steps, team, resume } = spec
  if (!spec.demo && !apiDispatch && clients.apiLimits)
    apiDispatch = createApiDispatch(clients, { language: spec.language, steps })
  const plan = !spec.demo && apiDispatch?.plan?.(spec)
  if (spec.limits === undefined) return
  const budget = createTaskBudget({
    ...spec,
    invoke: clients.invoke,
    quote: clients.quote,
    connectionRevision: clients.connectionRevision,
    apiDispatch,
  })
  function approval(preview) {
    const stamp = createHash('sha256')
      .update(JSON.stringify([spec, preview, budget.fingerprint()]))
      .digest('hex')
    return { ...budget, preview, stamp }
  }
  if (!team) {
    const preview = budget.preflight(steps.map((_, index) => ({ index })).slice(resume?.length ?? 0))
    return approval(preview)
  }
  const { required, optional, slots, routes } = plan || connectionPlan(spec)
  const preview = budget.preflight(required, optional, slots, routes)
  return approval(preview)
}
