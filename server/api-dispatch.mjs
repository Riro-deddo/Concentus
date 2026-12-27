import { BudgetError } from '../shared/budget-controls.mjs'
import { connectionPlan } from '../shared/connection-plan.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }
import { translator } from '../shared/language.mjs'
import { apiError } from './api-settings.mjs'
import { ConnectionError } from './errors.mjs'

// Workspace receipts and board status are durable. Rebuild notices from
// local error categories only, never from a transport exception's message.
export function apiNotice(error, language) {
  if (error instanceof ConnectionError && typeof error.code === 'string')
    return apiError(error.code, language).message
}

// One ledger per approved task. All models on a given API connection share
// a counter, but CLI, website and account clients never enter this ledger.
export function createApiDispatch(clients, { steps, language, used = {}, onReserve } = {}) {
  const t = translator(language)
  const providers = steps ? new Set(steps.map((step) => step.provider)) : Object.keys(cloud)
  const routes = new Map()
  for (const provider of providers) {
    if (Object.hasOwn(cloud, provider))
      routes.set(provider, {
        revision: clients.connectionRevision?.(provider),
        calls: Object.hasOwn(used, provider) ? used[provider] : 0,
      })
  }

  function limits(provider) {
    const route = routes.get(provider)
    if (!route || route.revision !== clients.connectionRevision?.(provider))
      throw new BudgetError(t('模型连接已变化，请重新确认。', 'The model connection changed. Confirm again.'))
    return clients.apiLimits?.(provider, language) ?? {}
  }

  function ceiling(provider, requested, max) {
    // Applying an additional ceiling must never raise existing defaults.
    if (max === undefined) return requested
    const fallback = provider === 'anthropic' || provider === 'bedrock' ? 8192 : Infinity
    return Math.min(requested ?? fallback, max)
  }
  function available(provider, spent = routes.get(provider)?.calls) {
    if (!routes.has(provider)) return Infinity
    if (!Number.isSafeInteger(spent) || spent < 0) return 0
    try {
      return Math.max(0, (limits(provider).calls ?? Infinity) - spent)
    } catch (error) {
      const notice = apiNotice(error, language)
      if (notice) throw new BudgetError(notice)
      throw error
    }
  }
  function requireCalls(provider, count, left) {
    if (left >= count) return
    const name = cloud[provider].name
    throw new BudgetError(
      t(
        name + ' API 调用上限不足。需要 ' + count + ' 次，剩余 ' + left + ' 次。本次未发送任务。',
        name + ' API call limit exceeded. Required ' + count + ', remaining ' + left + '. No calls sent.',
      ),
    )
  }
  return {
    plan(spec) {
      const plan = connectionPlan(spec, available)
      for (const [provider, { required, left }] of plan.routes) requireCalls(provider, required, left)
      if (plan.reason === 'connection')
        throw new BudgetError(
          t(
            '接力第 ' + (plan.blockedAt + 1) + ' 棒的连接额度不足。请缩短接力或调整限额。本次未发送任务。',
            'Connection allowance runs out at relay step ' +
              (plan.blockedAt + 1) +
              '. Shorten the relay or adjust the limit. No calls sent.',
          ),
        )
      return plan
    },
    // Only use this check for a fixed plan. Optional speakers and conditional
    // reviews are still admitted at dispatch, not counted as required calls.
    preflight(plan, prior = used) {
      const required = new Map()
      for (const { provider } of plan) {
        if (routes.has(provider)) required.set(provider, (required.get(provider) ?? 0) + 1)
      }
      for (const [provider, count] of required) {
        const spent = Object.hasOwn(prior, provider) ? prior[provider] : 0
        requireCalls(provider, count, available(provider, spent))
      }
    },
    outputLimit(provider, requested) {
      if (!Object.hasOwn(cloud, provider)) return requested
      // Relay instructions are built before a step can report an error.
      // Show a refusal at admission, not while rendering a preview.
      try {
        return ceiling(provider, requested, limits(provider).outputTokens)
      } catch {
        return requested
      }
    },
    reserve(provider, requested, step) {
      if (!Object.hasOwn(cloud, provider)) return requested
      const { calls, outputTokens } = limits(provider)
      if (step) clients.checkApiPayload?.({ model: step.model, prompt: step.prompt, language })
      const route = routes.get(provider)
      if (!Number.isSafeInteger(route.calls) || route.calls < 0 || route.calls >= (calls ?? Infinity))
        throw new BudgetError(
          t(
            '已达到本任务的 ' + cloud[provider].name + ' API 调用上限。此步骤未发送，请核对用量和限额。',
            'This task reached its ' +
              cloud[provider].name +
              ' API call limit. This step was not sent. Review usage and limits.',
          ),
        )
      // Synchronous, after every other budget check and before dispatch.
      // Keep a reservation if a submitted request subsequently times out.
      onReserve?.(provider, route.calls + 1)
      route.calls++
      return ceiling(provider, requested, outputTokens)
    },
  }
}
