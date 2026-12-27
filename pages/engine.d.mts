export type Mode = 'single' | 'compare' | 'relay' | 'team' | 'auto'
export type Lang = 'zh' | 'en'
export type SiteId = 'deepseekWeb' | 'doubaoWeb' | 'moonshotWeb'
export type Step = {
  index: number
  id: string
  prompt: string
  stage: 'answer' | 'lead' | 'member' | 'review' | 'relay'
  forward?: boolean
  cross?: boolean
}
export type Spec = {
  mode: Mode
  ids: string[]
  prompt: string
  lang: Lang
  limit: number
  lead?: number
  reviewer?: number
  maxCalls?: number
  maxTokens?: number
}
export type Plan = {
  ids: string[]
  mode: Exclude<Mode, 'auto'>
  lead: number
  reviewer: number
  calls: number
  apiCalls: number
  level?: 'direct' | 'review' | 'complex'
}
export type Usage = {
  calls: number
  input: number
  output: number
  estimated: boolean
  cost?: number
}
export type CallOptions = { signal: AbortSignal; maxTokens: number; onDelta: (delta: string) => void }
export type CallResult = {
  text: string
  inputTokens?: number
  outputTokens?: number
  cost?: number
  limited?: boolean
}
export type Hooks = {
  approved?: readonly string[]
  call?: (step: Step, options: CallOptions) => Promise<CallResult>
  confirmPrivate?: (step: Step) => boolean | Promise<boolean>
  confirmManual?: (step: Step, reply: string, to: string[]) => boolean | Promise<boolean>
  notes?: (step: Step) => string
  onUsage?: (usage: Usage) => void
  onDelta?: (step: Step, delta: string) => void
}
export const sites: readonly { id: SiteId; name: string; url: string }[]
export function inspect(text: string): 'secret' | 'private' | ''
export function planTask(spec: Spec): Plan
export function budgetError(spec: Spec, plan?: Plan): string
export function runTask(
  spec: Spec,
  signal: AbortSignal,
  onStep: (step: Step) => Promise<string>,
  hooks?: Hooks,
): Promise<string | undefined>
