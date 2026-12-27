import type { Run } from '../src/data'
import type { TraceEntry } from './review-trace.mjs'

export type Citation = TraceEntry & {
  origins: number[]
  counterOrigins: number[]
  uncertainAttribution?: boolean
  basisOrigins: number[]
  matches: number[]
  references: { id: number; text: string; indices: number[] }[]
}

export type Stage = {
  type: 'draft' | 'round' | 'blind' | 'live' | 'quiet' | 'review'
  number?: number
  seen?: number
  count: number
  changes: {
    before: string
    after: string
    beforeOrigins: number[]
    afterIndex: number
    triggerOrigins: number[]
    reason: string
    quote?: string
  }[]
  notes: { index: number; text: string }[]
  excerpts: { id: number; index: number; text: string }[]
}

export type Evidence = {
  drafts: number
  routes: number
  sources: number
  promptIds?: number[]
  passages: number
  unknownSources: boolean
  stages: Stage[]
  items: Citation[]
}

export function evidenceReport(run: Run): Evidence | undefined
export function statementPosition(text: string, quote: string, opposite?: string): number
