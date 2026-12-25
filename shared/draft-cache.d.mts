import type { Draft } from '../src/Composer'
export const preferenceKey: string
export function draftCache(
  storage: Storage,
  now?: () => number,
): {
  enabled(): boolean
  setEnabled(on: boolean): boolean
  save(id: string, value: unknown): boolean
  read(id: string): unknown
  drop(id: string): void
  sweep(clear?: boolean): number | undefined
}
export function portableDraft(input: unknown, providers: object): Draft | undefined
