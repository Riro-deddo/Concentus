import { translator } from './language.mjs'
import { localTag } from './model-id.mjs'
import { teamRemaining } from './remaining-steps.mjs'
import web from './web.json' with { type: 'json' }

export class BudgetError extends Error {
  name = 'BudgetError'
}

export function validateLimits(raw, language) {
  if (raw === undefined) return
  const t = translator(language)
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Object.keys(raw).length ||
    Object.keys(raw).some((k) => !['calls', 'outputTokens', 'usd'].includes(k))
  )
    throw new BudgetError(t('任务预算格式无效。', 'Invalid task budget.'))
  const clean = {}
  if (Object.hasOwn(raw, 'calls')) {
    if (!Number.isSafeInteger(raw.calls) || raw.calls < 1 || raw.calls > 100000)
      throw new BudgetError(
        t('调用上限应为 1 至 100000 的整数。', 'Use a whole number of calls between 1 and 100,000.'),
      )
    clean.calls = raw.calls
  }
  if (Object.hasOwn(raw, 'outputTokens')) {
    if (!Number.isSafeInteger(raw.outputTokens) || raw.outputTokens < 1 || raw.outputTokens > 32768)
      throw new BudgetError(
        t(
          '每次输出上限应为 1 至 32768 个 Token 的整数。',
          'Use a whole number of output tokens from 1 to 32,768.',
        ),
      )
    clean.outputTokens = raw.outputTokens
  }
  if (Object.hasOwn(raw, 'usd')) {
    if (
      !Number.isFinite(raw.usd) ||
      raw.usd < 0 ||
      raw.usd > 1000000 ||
      Number(raw.usd.toFixed(6)) !== raw.usd
    )
      throw new BudgetError(
        t('金额应为 0 至 1000000 美元，最多六位小数。', 'Enter USD 0 to 1,000,000 with up to six decimals.'),
      )
    clean.usd = raw.usd
  }
  return clean
}

const capped = new Set(['openrouter', 'ollama', 'openai', 'anthropic', 'bedrock'])

// Match the actual per-request ceiling before constructing handoff prompts.
// Missing or malformed catalog entries must never raise the user's budget.
export function relayOutputLimit(requested, rate) {
  const valid = (n) => (Number.isSafeInteger(n) && n > 0 ? n : Infinity)
  return Math.min(requested, valid(rate?.outputLimit), valid(rate?.context))
}

// Use the same potential routes for the client preview, server validation and
// admission. A saved proposal can still have replies or be the final reviewer.
export function budgetSteps({ steps, team, resume, resumeTeam, limits, language }) {
  if (!team || !resumeTeam) return steps.slice(resume?.length ?? 0)
  const remaining = teamRemaining({ steps, team, limits, language }, resumeTeam)
  const eligible = new Set([team.reviewer])
  for (const index of remaining.slice(0, -1)) eligible.add((index - 1) % steps.length)
  return steps.filter((_, index) => eligible.has(index))
}

export function validateRoutes(limits, steps, language) {
  if (!limits) return
  const t = translator(language)
  for (const { provider, model } of steps) {
    if (Object.hasOwn(web, provider))
      throw new BudgetError(
        t(
          '网页版无法执行任务预算，请改用 API 或客户端。',
          'Website calls cannot enforce a task budget. Use an API or a client.',
        ),
      )
    if (provider === 'ollama' && !localTag(model))
      throw new BudgetError(
        t('预算仅支持已下载的 Ollama 本地模型。', 'Only downloaded local Ollama models support budgets.'),
      )
    if (limits.usd !== undefined && provider !== 'openrouter' && provider !== 'ollama')
      throw new BudgetError(
        t(
          provider + ' 无法保证美元上限。请选择可核价的 OpenRouter 文本模型或本地 Ollama，或清空金额。',
          provider +
            ' cannot guarantee a USD limit. Use a priced OpenRouter text model or local Ollama, or clear the USD limit.',
        ),
      )
    if (limits.outputTokens !== undefined && !capped.has(provider))
      throw new BudgetError(
        t(
          provider + ' 不支持强制限制输出 Token，可仅设调用次数。',
          provider + ' cannot enforce an output token limit. Use a call limit only.',
        ),
      )
  }
}
