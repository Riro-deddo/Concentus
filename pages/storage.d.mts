import type { Mode, Lang } from './engine.mjs'
export type SavedSetup = {
  mode: Mode
  ids: string[]
  limit: number
  lead?: number
  reviewer?: number
  maxCalls?: number
  maxTokens?: number
  prompt?: string
}
type SavedTurn = { index: number; id: string; stage: string; reply: string }
type RecordInfo = { id: string; time: number; setup: SavedSetup }
export type Entry = RecordInfo &
  ({ kind: 'preset'; name: string } | { kind: 'history'; lang: Lang; turns: SavedTurn[]; final?: string })
export type LocalLibrary = {
  readonly entries: readonly Entry[]
  savePreset(name: string, setup: SavedSetup): Promise<void>
  saveTask(job: unknown): Promise<void>
  remove(id: string): Promise<void>
  clear(kind: Entry['kind']): Promise<void>
  lock(): void
}
export const libraryKey: string
export function readLibrary(): string | null
export function unlockLibrary(password: string, snapshot: string | null): Promise<LocalLibrary>
export function resetLibrary(snapshot: string): Promise<void>
