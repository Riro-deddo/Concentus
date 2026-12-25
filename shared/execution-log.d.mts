import type { Run, Result, Step } from '../src/data'
export type ExecutionTotals = {
  runs: number
  attempts: number
  unknown: number
  reportedUsd: number
  estimatedUsd: number
  partial: boolean
}
export function called(run: Run, row: Result, step: Step): boolean
export function discussionTotals(run: Run): { published: number; passed: number; blocked: number }
export function validTotals(value: unknown): value is ExecutionTotals
export function runTotals(run: Run, rows: Step[]): ExecutionTotals
export function cumulativeTotals(current: ExecutionTotals, previous?: ExecutionTotals): ExecutionTotals
