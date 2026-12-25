import type { Draft } from '../src/Composer'
type Plan = {
  level: 'direct' | 'review' | 'complex'
  selected: string[]
  limited: boolean
  pinned: number
  base: number
  maxCalls: number
}
export function autoPlan(draft: Pick<Draft, 'prompt' | 'selected' | 'materials'>): Plan
export function autoDescription(plan: Plan, t: (zh: string, en: string) => string): string
