import type { Result, Run } from '../src/data'
export type CheckpointPart = { text: string; handoff?: { progress: string; next: string }; limited?: true }
export function validateResume(
  resume: CheckpointPart[],
  mode: string,
  tokenLimit: number | undefined,
  count: number,
): CheckpointPart[]
export function relayParts(run: Run): CheckpointPart[]
export function joinedRelay(parts: CheckpointPart[]): {
  content: string
  separator: string
  progress: Array<{ step: number; limited?: boolean; progress?: string; next?: string }>
}
export function carriedResults(parts: CheckpointPart[], language?: string): Result[]
export function relaySnapshot(run: Run): Run | undefined
