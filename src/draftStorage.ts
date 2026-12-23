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
export const readLocalDraft = <T>(id: string) => cache()?.read(id) as T | undefined
export const dropLocalDraft = (id: string) => cache()?.drop(id)
export function saveLocalDraft(id: string, value: unknown) {
  const local = cache()
  if (!local?.enabled()) return false
  if (local.save(id, value)) return true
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
