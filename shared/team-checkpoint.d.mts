import type { Run, Spec } from '../src/data'

export const maxTeamBytes: number
export function skippedAfterQuietRound(row: Run['results'][number]): boolean
export const autoScope: [string, string]

export type TeamCheckpoint = {
  rows: {
    index: number
    output: string
    shortened?: true
    alias?: string
    sequence?: number
    replyTo?: number
    seenThrough?: number
  }[]
  tasks?: string[]
  fallback?: boolean
  quiet?: { index: number; seenThrough: number; duplicateOf?: number; legacyDuplicate?: true }[]
  reviewOnly?: boolean
}

export function teamCheckpoint(run: Run, onOversize?: () => void): TeamCheckpoint | undefined
export function validateTeamCheckpoint(checkpoint: unknown, spec: Spec): TeamCheckpoint | undefined
export function teamRemaining(spec: Spec, checkpoint: TeamCheckpoint): number[]
export function assignmentText(tasks: string[]): string
