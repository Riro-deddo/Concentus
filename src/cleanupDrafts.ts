// Share the same origin check between cleanup, expiry and archive imports.
// Only the random receipt and affected classes survive a failed transaction.
// In-memory plans carry the exact versions that the user actually reviewed.
export const draftPrefix = 'concentus:draft:v1:'
export const composeKey = draftPrefix + 'compose'
export const followPrefix = draftPrefix + 'follow:'
const kinds = ['compose', 'follow', 'workspace'] as const
export type DraftKind = (typeof kinds)[number]
export type Counts = Partial<Record<DraftKind, number>>
export type Receipt = { nonce: string; kinds: DraftKind[]; counts: Counts }
export function draftCounts(keys: Iterable<string>) {
  const counts: Counts = {}
  for (const key of keys) {
    const kind = draftKind(key)
    if (kind) counts[kind] = (counts[kind] ?? 0) + 1
  }
  return counts
}
export type DraftPlan = {
  drafts: ReadonlyMap<string, string | null>
  detach: boolean
  retry?: { nonce?: string; reviewed: ReadonlyMap<string, string> }
}
export function draftKind(key: string): DraftKind | undefined {
  if (key === composeKey || key.startsWith(composeKey + ':')) return 'compose'
  if (key.startsWith(followPrefix)) return 'follow'
  if (key.startsWith(draftPrefix + 'workspace:')) return 'workspace'
}
export function readReceipt(value: unknown): Receipt | undefined {
  if (value == null) return
  if (
    typeof value === 'object' &&
    'nonce' in value &&
    typeof value.nonce === 'string' &&
    'kinds' in value &&
    Array.isArray(value.kinds) &&
    value.kinds.every((k) => kinds.includes(k))
  ) {
    const counts: Counts = {}
    if ('counts' in value && value.counts && typeof value.counts === 'object')
      for (const kind of kinds) {
        const count = (value.counts as Counts)[kind]
        if (count && Number.isSafeInteger(count) && count > 0) counts[kind] = count
      }
    return { nonce: value.nonce, kinds: value.kinds, counts }
  }
  // v0.33.10 stored a single random identifier without draft categories.
  return { nonce: typeof value === 'string' ? value : '', kinds: [...kinds], counts: {} }
}
export function draftParent(key: string, raw: string | null) {
  if (key.startsWith(followPrefix)) return key.slice(followPrefix.length)
  if (draftKind(key) !== 'compose' || !raw) return
  try {
    const value = JSON.parse(raw)?.value
    if (value?.context === 'thread' && typeof value.source === 'string') return value.source as string
  } catch {
    // An unreadable draft cannot attach to an imported task.
  }
}
export function detachedDraft(raw: string) {
  const record = JSON.parse(raw)
  delete record.submitted
  delete record.value.source
  delete record.value.follow
  record.value.context = 'independent'
  if (record.value.draft) {
    delete record.value.draft.answerSelection
    delete record.value.draft.excludedRounds
    delete record.value.draft.keepShared
    delete record.value.draft.shareAnswers
  }
  return JSON.stringify(record)
}
export function composerParents() {
  const parents = new Map<string, string>()
  for (const key of Object.keys(localStorage)) {
    if (draftKind(key) !== 'compose') continue
    const parent = draftParent(key, localStorage.getItem(key))
    if (parent) parents.set(key, parent)
  }
  return parents
}
export function orphanDraftKeys(rows: { id: string }[]) {
  const ids = new Set(rows.map((r) => r.id))
  return Object.keys(localStorage).filter((key) => {
    const parent = draftParent(key, draftKind(key) === 'compose' ? localStorage.getItem(key) : null)
    return parent !== undefined && !ids.has(parent)
  })
}
