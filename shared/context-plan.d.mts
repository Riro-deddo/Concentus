import type { Provider } from '../src/data'

export type ContextMember = { provider: Provider; model: string }
export type ContextOptions = {
  mode: 'smart' | 'all'
  localOnly?: string[]
  excluded?: string[]
  assignments?: Record<string, number[]>
  /** Client-side only. normalizeContext maps assignments onto the current lineup. */
  memberKeys?: string[]
}
export type ContextCall = ContextMember & {
  index: number
  phase: 'single' | 'plan' | 'develop' | 'peer' | 'review'
  paths: string[]
  inputTokens: number
}
export type ContextPlan = {
  mode: ContextOptions['mode']
  paths: string[]
  members: (ContextMember & {
    index: number
    paths: string[]
    workPaths: string[]
    reviewer: boolean
    inputTokens: number
    calls: number
  })[]
  inputTokens: number
}
export function contextKey(member: ContextMember): string
export function localMember(member: ContextMember): boolean
export function normalizeContext(
  value: ContextOptions,
  paths: readonly string[],
  steps: readonly ContextMember[],
): ContextOptions
