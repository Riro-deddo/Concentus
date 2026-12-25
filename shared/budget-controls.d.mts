import type { Spec } from '../src/data'

export type BudgetLimits = { calls?: number; outputTokens?: number; usd?: number }
export type BudgetSummary = {
  relayLimits?: number[]
  calls: number
  reservedUsd: number
  exposureUsd?: number
  unpricedCalls: number
  reportedUsd?: number
  estimatedUsd?: number
  reportedCalls?: number
  estimatedCalls?: number
}
export class BudgetError extends Error {}
export function relayOutputLimit(
  requested: number,
  rate?: { context?: number | null; outputLimit?: number | null },
): number
export function validateLimits(raw: unknown, language?: string): BudgetLimits | undefined
export function budgetSteps(spec: Spec): Spec['steps']
export function validateRoutes(
  limits: BudgetLimits | undefined,
  steps: readonly { provider: string; model?: string }[],
  language?: string,
): void
