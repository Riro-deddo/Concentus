import { historyKey, type Run } from './data'
import { forgetDraftWrite } from './draftStorage'
import { inspectRetained } from './retainedPrivacy'
import { privacyRevision } from './privacySession'
import {
  changeHistory,
  sameHistory,
  withRunLock,
  HistoryConflict,
  orphanDraftKeys,
  readForPrivacy,
  unreadableHistory,
  unverifiedCopies,
  awaitingLegacyHistory,
  historySize,
} from './historyStore'
import { removeTask, overflowsCheckpoints } from '../shared/task-checkpoint.mjs'
import { exportKind } from '../shared/export-kind.mjs'

const prefix = 'concentus:draft:v1:'
const follow = prefix + 'follow:'
export const areas = ['history', 'checkpoint', 'draft', 'mirror', 'isolated'] as const
export type Area = (typeof areas)[number]
export type Finding = {
  area: Area | 'file'
  risks: string[]
  group?: number
  time?: number
  runId?: string
  draftKey?: string
  orphan?: boolean
  fileKind?: ReturnType<typeof exportKind>
  incomplete?: boolean
}
export type Review = {
  rows: Run[]
  report: Finding[]
  drafts: Map<string, string>
  revision: string
  mirror?: string | null
  skipped: number
}

// Group only explicit, locally verifiable links. Similar wording is not
// evidence that two records came from the same conversation.
function conversations(rows: Run[]) {
  const groups = new Map<string, number>()
  const ids = new Set(rows.map((r) => r.id))
  const neighbors = new Map(rows.map((r) => [r.id, new Set<string>()]))
  for (const r of rows)
    for (const link of [r.thread?.parentId, r.resumedBy]) {
      if (!link || !ids.has(link)) continue
      neighbors.get(link)!.add(r.id)
      neighbors.get(r.id)!.add(link)
    }
  let serial = 0
  for (const r of rows) {
    if (groups.has(r.id)) continue
    serial++
    const pending = new Set([r.id])
    for (const id of pending) {
      groups.set(id, serial)
      for (const next of neighbors.get(id) ?? []) pending.add(next)
    }
  }
  return groups
}

export function pendingDraftCount(rows: Run[]) {
  try {
    return orphanDraftKeys(rows).length
  } catch {
    return undefined
  }
}

export async function scanReview(
  rows: Run[],
  areas: Set<Area>,
  files: File[],
  signal: AbortSignal,
  orphansOnly = false,
) {
  const review: Review = { rows, revision: privacyRevision(), drafts: new Map(), report: [], skipped: 0 }
  const groups = conversations(rows)
  async function add(meta: Omit<Finding, 'risks'>, text: string) {
    signal.throwIfAborted()
    try {
      const risks = await inspectRetained(text, true, signal)
      review.report.push({ ...meta, risks: [...risks] })
    } catch {
      signal.throwIfAborted()
      review.report.push({ ...meta, risks: [], incomplete: true })
    }
  }
  const area = (r: Run) => (r.interrupted && !r.resumedBy ? ('checkpoint' as const) : ('history' as const))
  const selected = rows.filter((r) => areas.has(area(r)))
  // Keep a bounded working set for large archives. Each read verifies the
  // same revision. A single unusually large record is reviewed on its own.
  for (let at = 0; at < selected.length; ) {
    signal.throwIfAborted()
    const start = at
    let bytes = 0
    do {
      bytes += historySize([selected[at++]])
    } while (at < selected.length && bytes < 8 * 1024 * 1024)
    const batch = selected.slice(start, at)
    const stored = await readForPrivacy(rows, new Set(batch.map((r) => r.id)))
    for (const r of batch) {
      await add({ area: area(r), group: groups.get(r.id), runId: r.id, time: r.time }, stored.get(r.id)!)
      stored.delete(r.id)
    }
  }
  if (areas.has('draft')) {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      const id = key.slice(prefix.length)
      if (!(id === 'compose' || id.startsWith('follow:') || id.startsWith('workspace:'))) continue
      const parent = id.startsWith('follow:') ? id.slice('follow:'.length) : undefined
      const orphan = parent !== undefined && !groups.has(parent)
      if (orphansOnly && !orphan) continue
      const raw = localStorage.getItem(key)
      if (raw === null) continue
      review.drafts.set(key, raw)
      await add({ area: 'draft', draftKey: key, orphan, group: parent ? groups.get(parent) : undefined }, raw)
    }
  }
  if (areas.has('mirror')) {
    review.mirror = localStorage.getItem(historyKey)
    if (review.mirror !== null) await add({ area: 'mirror' }, review.mirror)
  }
  if (areas.has('isolated')) {
    for (const item of unreadableHistory()) await add({ area: 'isolated' }, JSON.stringify(item))
  }
  for (const file of files) {
    signal.throwIfAborted()
    if (file.size > 64 * 1024 * 1024) {
      review.skipped++
      continue
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      const fileKind = exportKind(file.name, text)
      if (!fileKind) {
        review.skipped++
        continue
      }
      await add({ area: 'file', fileKind }, text)
    } catch {
      signal.throwIfAborted()
      review.skipped++
    }
  }
  if (review.revision !== privacyRevision()) throw new HistoryConflict()
  return review
}

export function prepareRemoval(review: Review, picks: Set<number>, linked: boolean, protectedId?: string) {
  const ids = new Set<string>()
  const drafts = new Map<string, string | null>()
  const groups = conversations(review.rows)
  const selectedGroups = new Set<number>()
  for (const i of picks) {
    const item = review.report[i]
    if (item.runId !== undefined) {
      ids.add(item.runId)
      if (linked && item.group) selectedGroups.add(item.group)
    }
    if (item.draftKey) drafts.set(item.draftKey, review.drafts.get(item.draftKey)!)
  }
  for (const [id, group] of groups) if (selectedGroups.has(group)) ids.add(id)
  for (const id of ids) {
    const key = follow + id
    if (!drafts.has(key)) drafts.set(key, localStorage.getItem(key))
  }
  if (protectedId && ids.has(protectedId)) throw new HistoryConflict()
  const checkpoints = review.rows.filter((r) => ids.has(r.id) && r.interrupted && !r.resumedBy).length
  const mirror = localStorage.getItem(historyKey)
  if (review.mirror !== undefined && review.mirror !== mirror) throw new HistoryConflict()
  const legacy = awaitingLegacyHistory()
  if (legacy && (ids.size || !drafts.size || [...picks].some((i) => !review.report[i].orphan)))
    throw new HistoryConflict()
  return { review, ids, drafts, checkpoints, protectedId, mirror, legacy }
}
export type Removal = ReturnType<typeof prepareRemoval>

export async function executeRemoval(plan: Removal) {
  const { review, ids, drafts, mirror } = plan
  return withRunLock(async () => {
    const check = () => {
      if (
        review.revision !== privacyRevision() ||
        awaitingLegacyHistory() !== plan.legacy ||
        localStorage.getItem(historyKey) !== mirror
      )
        throw new HistoryConflict()
      for (const [key, raw] of drafts) if (localStorage.getItem(key) !== raw) throw new HistoryConflict()
    }
    check()
    if (plan.legacy) {
      // A draft may share an ID with an old record which has not yet been
      // reconciled. Only an explicit draft-only review can unblock this
      // conflict. Never overwrite or acknowledge that legacy snapshot.
      await readForPrivacy(review.rows, new Set())
      check()
      let failed = 0
      for (const [key, raw] of drafts) {
        try {
          if (localStorage.getItem(key) !== raw) {
            failed++
            continue
          }
          forgetDraftWrite(key.slice(prefix.length))
          localStorage.removeItem(key)
          if (localStorage.getItem(key) !== null) failed++
        } catch {
          failed++
        }
      }
      return { rows: review.rows, failed }
    }
    // Removing a continuation can reopen or redirect its predecessor. Load
    // each surviving predecessor in full before removeTask edits its link.
    // Saving a lightweight summary here would lose that parent's answers.
    const parents = review.rows
      .filter((r) => !ids.has(r.id) && r.resumedBy && ids.has(r.resumedBy))
      .map((r) => r.id)
    const next = await changeHistory(
      (all) => {
        check()
        if (!sameHistory(review.rows, all)) throw new HistoryConflict()
        let kept = all
        for (const id of ids) kept = removeTask(kept, id)
        if (overflowsCheckpoints(all, kept)) throw new HistoryConflict()
        return kept
      },
      false,
      parents,
      'cleanup',
      drafts,
    )
    return { rows: next, failed: unverifiedCopies(next) ?? 1 }
  })
}
