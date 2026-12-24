import type { Result, Run, Spec } from '../src/data'
export function taskSnapshot(run: Run): Run
export function retainedHistory(runs: Run[]): Run[]
export function mergeArchive(current: Run[], incoming: Run[]): Run[]
export function overflowsCheckpoints(previous: Run[], next: Run[]): boolean
export function comparisonPlan(run: Run): { remaining: number[]; carried: (Result | undefined)[] } | undefined
export function comparisonRequest(spec: Spec, remaining: number[]): Spec
export function unchangedSource(saved: Run[], source: Run): boolean
export function recordTask(history: Run[], task: Run, sourceId?: string): Run[]
export function removeTask(history: Run[], id: string): Run[]
export function reopensCheckpoint(history: Run[], id: string): boolean
