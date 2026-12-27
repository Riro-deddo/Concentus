import { historyKey, type Run } from './data'
import { forgetDraftWrite } from './draftStorage'
import { inspectRetained, inspectExportFile } from './retainedPrivacy'
import {
  composeKey,
  composerParents,
  draftKind,
  draftParent,
  draftPrefix,
  followPrefix,
  orphanDraftKeys,
  detachedDraft,
  type DraftKind,
} from './cleanupDrafts'
import { privacyRevision } from './privacySession'
import {
  changeHistory,
  sameHistory,
  withRunLock,
  HistoryConflict,
  awaitingCleanup,
  readForPrivacy,
  unreadableHistory,
  unverifiedCopies,
  awaitingLegacyHistory,
  historySize,
} from './historyStore'
import { removeTask, overflowsCheckpoints } from '../shared/task-checkpoint.mjs'
import { exportKind } from '../shared/export-kind.mjs'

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
  fileNumber?: number
  skipped?: 'type' | 'read' | 'size'
  draftKind?: DraftKind
  incomplete?: boolean
}
export type Review = {
  rows: Run[]
  report: Finding[]
  drafts: Map<string, string>
  revision: string
  mirror?: string | null
  skipped: number
  retry?: { nonce?: string }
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
  retry = false,
  progress?: (index: number, bytes: number) => void,
) {
  const review: Review = { rows, revision: privacyRevision(), drafts: new Map(), report: [], skipped: 0 }
  const receipt = retry ? awaitingCleanup() : undefined
  if (retry) review.retry = { nonce: receipt?.nonce }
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
      const kind = draftKind(key)
      if (!kind) continue
      const raw = localStorage.getItem(key)
      if (raw === null) continue
      const parent = draftParent(key, raw)
      const orphan = parent !== undefined && !groups.has(parent)
      if (retry && !orphan && (awaitingLegacyHistory() || !receipt?.kinds.includes(kind))) continue
      review.drafts.set(key, raw)
      await add(
        {
          area: 'draft',
          draftKey: key,
          draftKind: kind,
          orphan,
          group: parent ? groups.get(parent) : undefined,
        },
        raw,
      )
    }
  }
  if (areas.has('mirror')) {
    review.mirror = localStorage.getItem(historyKey)
    if (review.mirror !== null) await add({ area: 'mirror' }, review.mirror)
  }
  if (areas.has('isolated')) {
    for (const item of unreadableHistory()) await add({ area: 'isolated' }, JSON.stringify(item))
  }
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted()
    const fileNumber = index + 1
    progress?.(index, 0)
    try {
      const checked = await inspectExportFile(file, signal, (bytes) => progress?.(index, bytes))
      if (checked.skipped) review.skipped++
      review.report.push({ area: 'file', fileNumber, risks: [], ...checked })
    } catch {
      signal.throwIfAborted()
      review.report.push({ area: 'file', fileNumber, risks: [], incomplete: true })
    }
  }
  signal.throwIfAborted()
  if (review.revision !== privacyRevision()) throw new HistoryConflict()
  return review
}

function modelRemoval(rows: Run[], ids: Set<string>) {
  let kept = rows
  for (const id of ids) kept = removeTask(kept, id)
  const changedParents = kept.filter((r) =>
    rows.some((original) => original.id === r.id && original.resumedBy && ids.has(original.resumedBy)),
  )
  return {
    kept,
    overflow: overflowsCheckpoints(rows, kept),
    reopened: changedParents.filter((r) => r.interrupted && !r.resumedBy).length,
    redirected: changedParents.filter((r) => r.resumedBy).length,
    pending: kept.filter((r) => r.interrupted && !r.resumedBy).length,
  }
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
    const key = followPrefix + id
    if (!drafts.has(key)) drafts.set(key, localStorage.getItem(key))
  }
  let detach =
    !!review.retry &&
    [...picks].some((i) => review.report[i].draftKey === composeKey && review.report[i].orphan)
  if (ids.size) {
    for (const [key, source] of composerParents()) {
      if (drafts.has(key) || !ids.has(source)) continue
      const original = localStorage.getItem(key)
      if (review.drafts.has(key) && review.drafts.get(key) !== original)
        throw new HistoryConflict()
      drafts.set(key, original)
      if (key === composeKey) detach = true
    }
  }
  if (protectedId && ids.has(protectedId)) throw new HistoryConflict()
  const checkpoints = review.rows.filter((r) => ids.has(r.id) && r.interrupted && !r.resumedBy).length
  const mirror = localStorage.getItem(historyKey)
  if (review.mirror !== undefined && review.mirror !== mirror) throw new HistoryConflict()
  const legacy = awaitingLegacyHistory()
  if (legacy && (ids.size || !drafts.size || [...picks].some((i) => !review.report[i].orphan)))
    throw new HistoryConflict()
  const { overflow, reopened, redirected, pending } = modelRemoval(review.rows, ids)
  const keep = review.retry ? [...review.drafts.keys()].filter((k) => !drafts.has(k)).length : 0
  return {
    review,
    ids,
    drafts,
    mayDetach: detach,
    detach,
    checkpoints,
    protectedId,
    mirror,
    legacy,
    overflow,
    reopened,
    redirected,
    pending,
    keep,
  }
}
export type Removal = ReturnType<typeof prepareRemoval>

export async function executeRemoval(plan: Removal) {
  const { review, ids, drafts, mirror } = plan
  if (plan.overflow) throw new HistoryConflict()
  return withRunLock(async () => {
    const check = () => {
      if (
        review.revision !== privacyRevision() ||
        awaitingLegacyHistory() !== plan.legacy ||
        localStorage.getItem(historyKey) !== mirror
      )
        throw new HistoryConflict()
      for (const [key, raw] of drafts) if (localStorage.getItem(key) !== raw) throw new HistoryConflict()
      if (review.retry)
        for (const [key, raw] of review.drafts)
          if (localStorage.getItem(key) !== raw) throw new HistoryConflict()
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
          forgetDraftWrite(key.slice(draftPrefix.length))
          const replacement = key === composeKey && plan.detach && raw ? detachedDraft(raw) : null
          if (replacement === null) localStorage.removeItem(key)
          else localStorage.setItem(key, replacement)
          if (localStorage.getItem(key) !== replacement) failed++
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
        const { kept, overflow } = modelRemoval(all, ids)
        if (overflow) throw new HistoryConflict()
        return kept
      },
      false,
      parents,
      'cleanup',
      {
        drafts,
        detach: plan.detach,
        retry: review.retry && { nonce: review.retry.nonce, reviewed: review.drafts },
      },
    )
    return { rows: next, failed: unverifiedCopies(next) ?? 1 }
  })
}
