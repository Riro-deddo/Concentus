import type { WorkspaceSpeed } from './workspace-speed.mjs'

export type ProjectProgress = {
  time: number
  restoredAt?: number
  status: 'started' | 'stopped' | 'answered' | 'pending' | 'applied' | 'discarded' | 'undone'
  files: number
  models: number
  speed: WorkspaceSpeed
  mode: 'read' | 'review'
}

export type ProjectRecord = { notes: string; last?: ProjectProgress }

export const maxProjectNotes: number
export function memoryKey(projectKey: string): string
export function validNotes(notes: unknown): boolean
export function readMemory(storage: Storage, projectKey: string): ProjectRecord
export function saveMemory(
  storage: Storage,
  projectKey: string,
  changes: { notes: string; previous: string } | { last: ProjectProgress },
): ProjectRecord
export function summaryDraft(notes: string, summary: string): string
