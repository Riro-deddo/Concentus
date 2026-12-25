export type ModelRef = { provider: string; model: string }
export type TaskKind = 'writing' | 'structured' | 'math' | 'code' | 'analysis' | 'general'
export type Profile = ModelRef & {
  kind: TaskKind
  attempts: number
  successes: number
  checks: number
  passed: number
  plans: number
  planned: number
  timed: number
  totalMs: number
}
export type Profiles = Profile[]
export type RoutingContext = { models: Record<string, ModelRef>; profiles?: Profiles }
export type Sample = { ok: boolean; elapsedMs?: number; passed?: boolean; planned?: boolean }

export function taskKind(prompt: string): TaskKind
export function cleanProfiles(value: unknown): Profiles
export function recordPerformance(
  profiles: Profiles,
  model: ModelRef,
  prompt: string,
  sample: Sample,
): Profiles
export function rankModels(
  prompt: string,
  ids: string[],
  context: RoutingContext,
  planning?: boolean,
): { id: string; score: number; key: string; backup: boolean }[]
