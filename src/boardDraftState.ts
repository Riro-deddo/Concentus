import { useSyncExternalStore } from 'react'
import { draftChanged } from './draftStorage'
import type { Message } from './boardState'

export type BoardDraft = {
  demo?: boolean
  to: string
  text: string
  reply?: Pick<Message, 'from' | 'to' | 'id' | 'at'>
  receipt?: { requestId: string; revision: number }
}

// This window owns every unsent board message. Keeping the original address
// avoids implicitly making a private reply public when members change.
const drafts = new Map<string, BoardDraft>()
const listeners = new Set<() => void>()
let keys: readonly string[] = []
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const readBoardDraft = (id: string) => drafts.get(id)
export function useBoardDrafts() {
  return useSyncExternalStore(subscribe, () => keys)
}
export function useBoardDraft(id: string) {
  return useSyncExternalStore(subscribe, () => drafts.get(id))
}
export function writeBoardDraft(id: string, value?: BoardDraft) {
  const existed = drafts.has(id)
  if (value?.text) {
    drafts.set(id, value)
    draftChanged()
  } else if (!drafts.delete(id)) return
  if (existed !== drafts.has(id)) keys = [...drafts.keys()]
  for (const listener of listeners) listener()
}
