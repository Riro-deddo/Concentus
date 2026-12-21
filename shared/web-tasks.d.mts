import type { Result, Spec, stream } from '../src/data'

export function exceedsLegacyCapacity(spec: Spec): boolean
export function runMixed(
  spec: Spec,
  signal: AbortSignal,
  update: (index: number, result: Result) => void,
  request: typeof stream,
  handoff: (index: number, prompt: string) => Promise<string | null>,
  supportsDiscussions?: boolean,
  supportsLanguage?: boolean,
): Promise<void>
