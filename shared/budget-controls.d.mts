export type BudgetLimits = { calls?: number; outputTokens?: number; usd?: number }
export type BudgetSummary = {
  calls: number
  reservedUsd: number
  unpricedCalls: number
  reportedUsd?: number
  estimatedUsd?: number
  reportedCalls?: number
  estimatedCalls?: number
}
export class BudgetError extends Error {}
export function validateLimits(raw: unknown, language?: string): BudgetLimits | undefined
export function validateRoutes(
  limits: BudgetLimits | undefined,
  steps: readonly { provider: string; model?: string }[],
  language?: string,
): void
