import type { Run } from './data'
import {
  awaitingLegacyHistory,
  changeHistory,
  unverifiedCopies,
  HistoryConflict,
  readHistory,
  retentionKey,
  sameHistory,
  withRunLock,
} from './historyStore'

export const periods = [0, 7, 30, 90, 365]
export const receiptKey = 'concentus:history:cleanup:v1'

export function retentionDays() {
  try {
    const raw = localStorage.getItem(retentionKey)
    return periods.find((days) => String(days) === raw) ?? 0
  } catch {
    return 0
  }
}

export function saveRetention(days: number) {
  if (!periods.includes(days)) throw new Error()
  if (days === 0) localStorage.removeItem(retentionKey)
  else localStorage.setItem(retentionKey, String(days))
  if (days !== retentionDays()) throw new Error()
}

// A chain is eligible only after the final step has finished and the entire
// chain has expired. Never orphan a newer checkpoint or an unsaved answer.
export function cleanableHistory(runs: Run[], protectedId?: string, days = 0) {
  const cutoff = Date.now() - days * 86400000
  const keep = new Set<string>()
  // Editing a previous task from the composer keeps a reference, not a
  // duplicate of its thread. Expiration must not silently detach that draft.
  const draft = days ? JSON.parse(localStorage.getItem('concentus:draft:v1:compose') ?? 'null')?.value : null
  if (draft?.context === 'thread' && typeof draft.source === 'string') keep.add(draft.source)
  for (const r of runs) {
    if (
      (r.interrupted && !r.resumedBy) ||
      r.id === protectedId ||
      (days &&
        (!(r.time > 0 && r.time <= cutoff) ||
          localStorage.getItem('concentus:draft:v1:follow:' + r.id) !== null))
    )
      keep.add(r.id)
  }
  const ids = new Set(runs.map((r) => r.id))
  for (let i = 0; i < runs.length; i++) {
    const size = keep.size
    for (const r of runs)
      if (r.resumedBy) {
        if (!ids.has(r.resumedBy) || keep.has(r.resumedBy)) keep.add(r.id)
        if (keep.has(r.id)) keep.add(r.resumedBy)
      }
    if (size === keep.size) break
  }
  return new Set(runs.filter((r) => !keep.has(r.id)).map((r) => r.id))
}

export function cleanupReceipt() {
  try {
    const [removed, kept, unchecked] = JSON.parse(localStorage.getItem(receiptKey) ?? '[]')
    if ([removed, kept, unchecked].every((n) => Number.isSafeInteger(n) && n >= 0))
      return { removed: removed as number, kept: kept as number, unchecked: unchecked as number }
  } catch {
    // Never render unvalidated browser store values.
  }
}

export async function pruneExpired(protectedId?: () => string | undefined) {
  const days = retentionDays()
  if (!days || awaitingLegacyHistory()) return
  const preview = readHistory()
  if (!cleanableHistory(preview, protectedId?.(), days).size) return
  const rows = await withRunLock(() =>
    changeHistory(
      (all) => {
        if (retentionDays() !== days || !sameHistory(preview, all)) throw new HistoryConflict()
        const candidates = cleanableHistory(all, protectedId?.(), days)
        if (!candidates.size) throw new HistoryConflict()
        return all.filter((r) => !candidates.has(r.id))
      },
      false,
      [],
      'cleanup',
    ),
  )
  try {
    localStorage.setItem(
      receiptKey,
      JSON.stringify([preview.length - rows.length, rows.length, unverifiedCopies(rows)]),
    )
    window.dispatchEvent(new Event('concentus:cleanup-receipt'))
  } catch {
    // The transaction has committed. A receipt is optional.
  }
  return rows
}
