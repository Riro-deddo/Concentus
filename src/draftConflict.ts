import { draftPrefix } from './cleanupDrafts'
import { withDraftTransaction } from './historyStore'

// The writer owns the current editor. Preserve the other writer's already
// checked version, including its expiry and any pending submission marker.
// Follow-up copies keep the parent ID for linked deletion, never its answers.
export function protectOtherDraft(id: string, before: string, value: unknown) {
  const record = JSON.parse(before)
  if (record?.expires <= Date.now()) return
  if (!Number.isFinite(record?.expires) || record.value == null) throw Error()
  if (JSON.stringify(record.value) === JSON.stringify(value) && !record.submitted) return
  const workspace = id.startsWith('workspace:')
  const name = workspace ? 'workspace:conflict:' + id.slice(10) + ':' : 'compose:conflict:'
  if (id.startsWith('follow:')) {
    record.value = { draft: record.value, source: id.slice(7), context: 'thread', follow: true }
  }
  const copy = draftPrefix + name + crypto.randomUUID()
  const encoded = JSON.stringify(record)
  localStorage.setItem(copy, encoded)
  if (localStorage.getItem(copy) !== encoded) throw Error()
  return copy
}

export function withDraftLock(commit: () => void) {
  // Serialize the final read/compare/write only, not the asynchronous privacy check.
  if (navigator.locks) return navigator.locks.request('concentus:draft-write', commit)
  return withDraftTransaction(commit)
}
