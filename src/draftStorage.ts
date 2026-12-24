import { useSyncExternalStore } from 'react'
import { draftCache, preferenceKey } from '../shared/draft-cache.mjs'

function cache() {
  try {
    return draftCache(window.localStorage)
  } catch {
    return undefined
  }
}
export const draftsEnabled = () => cache()?.enabled() ?? false
// An accepted task can finish after a different tab has saved a newer draft.
// Remember the exact local version used here and retire only that version.
const revisions = new Map<string, string | null>()
function raw(id: string) {
  try {
    return localStorage.getItem('concentus:draft:v1:' + id)
  } catch {
    return null
  }
}
const tracked = (id: string) => id === 'compose' || id.startsWith('follow:') || id.startsWith('workspace:')
export function readLocalDraft<T>(id: string) {
  const before = raw(id)
  const value = cache()?.read(id) as T | undefined
  if (tracked(id)) revisions.set(id, before)
  return value
}
export function releaseDraft(id: string) {
  if (revisions.has(id) && raw(id) === revisions.get(id)) cache()?.drop(id)
  revisions.delete(id)
}
export const dropLocalDraft = (id: string) => cache()?.drop(id)
export function saveLocalDraft(id: string, value: unknown) {
  const local = cache()
  if (!local?.enabled()) return false
  if (local.save(id, value)) {
    if (tracked(id)) revisions.set(id, raw(id))
    return true
  }
  window.dispatchEvent(new Event('concentus:draft-error'))
  return false
}
export function draftChanged() {
  document.dispatchEvent(new Event('concentus:draft-change', { bubbles: true }))
}
export function setDraftPreference(on: boolean) {
  if (!cache()?.setEnabled(on)) return false
  if (!on) window.dispatchEvent(new Event('concentus:drafts-cleared'))
  window.dispatchEvent(new Event('concentus:draft-preference'))
  return true
}
function subscribe(onChange: () => void) {
  const sync = (e: StorageEvent) => {
    if (e.key === preferenceKey || e.key === null) {
      if (!draftsEnabled()) window.dispatchEvent(new Event('concentus:drafts-cleared'))
      onChange()
    }
  }
  window.addEventListener('storage', sync)
  window.addEventListener('concentus:draft-preference', onChange)
  return () => {
    window.removeEventListener('storage', sync)
    window.removeEventListener('concentus:draft-preference', onChange)
  }
}
export function useDraftPreference() {
  return useSyncExternalStore(subscribe, draftsEnabled)
}
export function reviewOpen() {
  try {
    return !!sessionStorage.getItem('concentus:review')
  } catch {
    return false
  }
}
try {
  if (draftsEnabled()) cache()?.sweep()
} catch {
  /* Browser storage unavailable */
}
