import { useSyncExternalStore } from 'react'
import { draftCache, preferenceKey } from '../shared/draft-cache.mjs'
import { draftPrefix as prefix } from './cleanupDrafts'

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
    return localStorage.getItem(prefix + id)
  } catch {
    return null
  }
}
export function verifiedDraft(id: string) {
  return !!revisions.get(id) && !writes.has(id) && revisions.get(id) === raw(id) && draftsEnabled()
}
const tracked = (id: string) =>
  id === 'compose' || id.startsWith('compose:') || id.startsWith('follow:') || id.startsWith('workspace:')
let indexed: string[] | undefined
function changed() {
  indexed = undefined
  window.dispatchEvent(new Event('concentus:draft-index'))
}

// Keep the original expiry and checked payload. Never copy another tab's revision,
// or promote a memory-only draft just because the preference has been enabled.
export function moveComposer(from: string, target: string, checkPending: () => void) {
  if (!draftsEnabled()) return
  const before = raw(from)
  if (writes.has(from)) {
    releaseDraft(from)
    checkPending()
  } else if (before && before === revisions.get(from)) {
    try {
      if (raw(target) !== null) throw new Error()
      localStorage.setItem(prefix + target, before)
      revisions.set(target, before)
      releaseDraft(from)
    } catch {
      window.dispatchEvent(new Event('concentus:draft-error'))
    }
  }
}

// The sidebar reads keys only. Opening a row reads the draft through the normal expiry check.
function index() {
  if (indexed) return indexed
  try {
    if (draftsEnabled())
      return (indexed = Object.keys(localStorage)
        .filter(
          (key) =>
            key.startsWith(prefix + 'follow:') ||
            key.startsWith(prefix + 'compose:') ||
            key.startsWith(prefix + 'workspace:conflict:'),
        )
        .map((key) => key.slice(prefix.length)))
  } catch {
    /* Draft storage can be unavailable. */
  }
  return (indexed = [])
}
function watchIndex(sync: () => void) {
  const refresh = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix) || event.key === preferenceKey) changed()
  }
  window.addEventListener('storage', refresh)
  window.addEventListener('concentus:draft-index', sync)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener('concentus:draft-index', sync)
  }
}
export function useDraftIndex(): string[] {
  return useSyncExternalStore(watchIndex, index)
}
export function readLocalDraft<T>(id: string) {
  const before = raw(id)
  const value = cache()?.read(id) as T | undefined
  if (tracked(id)) revisions.set(id, value === undefined ? null : before)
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
  // Linked cleanup removes the record synchronously after cancelling its writer.
  if (indexed?.includes(id)) queueMicrotask(changed)
}
export async function flushDrafts() {
  while (writes.size) await Promise.all([...writes.values()].map((job) => job.flush()))
}
export function saveCheckedDraft(id: string, value: unknown) {
  cancelWrite(id)
  if (!draftsEnabled()) return
  // Use the version loaded into the editor, not whatever another tab wrote
  // before this keystroke. A new or explicitly cleared editor starts empty.
  const baseline = revisions.get(id) ?? null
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
      const [{ blockedFields }, { protectOtherDraft, withDraftLock }] = await Promise.all([
        import('./privacyGate'),
        import('./draftConflict'),
      ])
      if (control.signal.aborted) return
      blocked = (
        await blockedFields(
          [JSON.stringify(value)],
          AbortSignal.any([control.signal, AbortSignal.timeout(8000)]),
        )
      )[0]
      if (blocked === false) {
        await withDraftLock(() => {
          if (writes.get(id) !== job || !draftsEnabled()) return
          const current = raw(id)
          if (!current && previous) return
          const copy = current && current !== baseline && protectOtherDraft(id, current, value)
          if (raw(id) !== current || !draftsEnabled()) {
            if (copy) localStorage.removeItem(copy)
            throw Error()
          }
          writes.delete(id)
          if (saveLocalDraft(id, value)) {
            if (copy) window.dispatchEvent(new Event('concentus:draft-conflict'))
          } else if (copy) localStorage.removeItem(copy)
        })
      }
    } catch {
      // Keep the last verified revision if the service is unavailable.
    }
    if (writes.get(id) !== job) return
    writes.delete(id)
    if (!draftsEnabled()) return
    if (blocked === false) window.dispatchEvent(new Event('concentus:draft-error'))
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
  changed()
}
// Associate a submitted draft with the interrupted run, never the other way
// around: backups, execution requests and history contain no draft metadata.
// Editing the draft replaces the whole envelope and breaks this association.
export function submittedDraft(id: string, task: string, source?: string) {
  if (!draftsEnabled()) return
  try {
    const candidates = source
      ? Object.keys(localStorage)
          .filter(
            (key) =>
              key === prefix + 'compose' ||
              key.startsWith(prefix + 'compose:') ||
              key.startsWith(prefix + 'follow:'),
          )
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
        changed()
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
    else changed()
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
  changed()
  window.dispatchEvent(new Event('concentus:draft-preference'))
  return true
}
function subscribe(onChange: () => void) {
  const sync = (e: StorageEvent) => {
    if (e.key === preferenceKey || e.key === null) {
      // A sleeping tab may process both storage events after saving is on
      // again. Still invalidate writes from before the explicit clear.
      if (e.newValue !== 'yes' || !draftsEnabled()) clearDrafts()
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
    return Object.keys(sessionStorage).some((key) => /^concentus:review(?::[2-8])?$/.test(key))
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
    changed()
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
