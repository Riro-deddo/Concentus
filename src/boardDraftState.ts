import { useSyncExternalStore } from 'react'
import { draftChanged } from './draftStorage'

// The board can unmount while an unsent message remains in this window.
// Only the presence flag crosses into the update controls.
let present = false
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function useHasBoardDraft() {
  return useSyncExternalStore(subscribe, () => present)
}
export function setHasBoardDraft(value: boolean) {
  if (present === value) return
  present = value
  if (value) draftChanged()
  for (const listener of listeners) listener()
}
