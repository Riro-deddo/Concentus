import type { Draft } from '../src/Composer'
import type { RoutingContext } from './model-performance.mjs'
type Plan = {
  backup?: string
  extraAnalysis?: boolean
  level: 'direct' | 'review' | 'complex'
  selected: string[]
  limited: boolean
  pinned: number
  base: number
  maxCalls: number
}
export function autoPlan(
  draft: Pick<Draft, 'prompt' | 'selected' | 'materials'> & Partial<Pick<Draft, 'turns' | 'demo'>>,
  context?: RoutingContext,
): Plan
export function pickLead(
  draft: Pick<Draft, 'prompt' | 'selected' | 'lead' | 'blind'>,
  context?: RoutingContext,
): string | undefined
export function autoDescription(plan: Plan, t: (zh: string, en: string) => string): string
