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
const prefix = 'concentus:draft:v1:'
function raw(id: string) {
  try {
    return localStorage.getItem(prefix + id)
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
type Pending = { cancel: () => void; flush: () => Promise<void> }
const writes = new Map<string, Pending>()

function cancelWrite(id: string) {
  writes.get(id)?.cancel()
  writes.delete(id)
}
export function forgetDraftWrite(id: string) {
  cancelWrite(id)
  revisions.delete(id)
}
export async function flushDrafts() {
  while (writes.size) await Promise.all([...writes.values()].map((job) => job.flush()))
}
export function saveCheckedDraft(id: string, value: unknown) {
  cancelWrite(id)
  if (!draftsEnabled()) return
  const previous = raw(id)
  const control = new AbortController()
  let running: Promise<void> | undefined
  const job: Pending = {
    cancel() {
      window.clearTimeout(timer)
      control.abort()
    },
    flush() {
      window.clearTimeout(timer)
      return (running ??= check())
    },
  }
  async function check() {
    let blocked: boolean | undefined
    try {
      const { blockedFields } = await import('./privacyGate')
      if (control.signal.aborted) return
      blocked = (
        await blockedFields(
          [JSON.stringify(value)],
          AbortSignal.any([control.signal, AbortSignal.timeout(8000)]),
        )
      )[0]
    } catch {
      // Keep the last verified revision if the service is unavailable.
    }
    if (writes.get(id) !== job) return
    writes.delete(id)
    if (previous !== raw(id) || !draftsEnabled()) return
    if (blocked === false) saveLocalDraft(id, value)
    else {
      if (blocked) releaseDraft(id)
      void import('./privacyEvents').then((m) => m.recordPrivacyEvent('notSaved')).catch(() => {})
      window.dispatchEvent(new Event('concentus:draft-private'))
    }
  }
  const timer = window.setTimeout(() => void job.flush(), 300)
  writes.set(id, job)
}
export function releaseDraft(id: string) {
  cancelWrite(id)
  if (revisions.has(id) && raw(id) === revisions.get(id)) cache()?.drop(id)
  revisions.delete(id)
}
// Associate a submitted draft with the interrupted run, never the other way
// around: backups, execution requests and history contain no draft metadata.
// Editing the draft replaces the whole envelope and breaks this association.
export function submittedDraft(id: string, task: string, source?: string) {
  if (!draftsEnabled()) return
  try {
    const candidates = source
      ? Object.keys(localStorage)
          .filter((key) => key === prefix + 'compose' || key.startsWith(prefix + 'follow:'))
          .map((key) => key.slice(prefix.length))
      : [id]
    for (const key of candidates) {
      const before = raw(key)
      if (!before || (!source && revisions.get(key) !== before)) continue
      let record
      try {
        record = JSON.parse(before)
      } catch {
        continue
      }
      if (!(record?.expires > Date.now()) || (source && record.submitted !== source)) continue
      const marked = JSON.stringify({ ...record, submitted: task })
      if (raw(key) !== before) return
      localStorage.setItem(prefix + key, marked)
      if (revisions.get(key) === before) revisions.set(key, marked)
      return () => {
        if (raw(key) !== marked) return
        cache()?.drop(key)
        if (revisions.get(key) === marked) revisions.delete(key)
        return key
      }
    }
  } catch {
    // Draft tracking is optional. Preserve the original when storage is full.
  }
}
export function dropLocalDraft(id: string) {
  cancelWrite(id)
  cache()?.drop(id)
}
export function saveLocalDraft(id: string, value: unknown) {
  const local = cache()
  if (!local?.enabled()) return false
  if (local.save(id, value)) {
    if (tracked(id)) revisions.set(id, raw(id))
    if (!expiry) refreshDrafts()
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
  if (!on) clearDrafts()
  window.dispatchEvent(new Event('concentus:draft-preference'))
  return true
}
function subscribe(onChange: () => void) {
  const sync = (e: StorageEvent) => {
    if (e.key === preferenceKey || e.key === null) {
      if (!draftsEnabled()) clearDrafts()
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
let expiry = 0
function clearDrafts() {
  for (const job of writes.values()) job.cancel()
  writes.clear()
  revisions.clear()
  window.clearTimeout(expiry)
  expiry = 0
  window.dispatchEvent(new Event('concentus:drafts-cleared'))
}
function refreshDrafts() {
  window.clearTimeout(expiry)
  expiry = 0
  try {
    const next = cache()?.sweep()
    for (const key of revisions.keys()) if (raw(key) === null) revisions.delete(key)
    if (next !== undefined)
      expiry = window.setTimeout(refreshDrafts, Math.min(7 * 86400000, Math.max(1, next - Date.now())))
  } catch {
    // Retry on return when local storage is available.
  }
}
refreshDrafts()
window.addEventListener('blur', () => void flushDrafts())
window.addEventListener('focus', refreshDrafts)
window.addEventListener('pageshow', refreshDrafts)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshDrafts()
  else void flushDrafts()
})
