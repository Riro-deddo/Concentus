import { decodeHistory, historyKey, type Run } from './data'
import { mergeArchive } from '../shared/task-checkpoint.mjs'
import { forgetDraftWrite } from './draftStorage'
import {
  composeKey,
  draftPrefix,
  followPrefix,
  draftKind,
  composerParents,
  detachedDraft,
  orphanDraftKeys,
  readReceipt,
  draftCounts,
  type DraftKind,
  type DraftPlan,
  type Receipt,
} from './cleanupDrafts'

// A DOM storage read can see a new value before a second WebKit process can
// recover it. Only publish a checkpoint after the database transaction commits.
// This database has the same profile and origin boundary as the old history.
const store = 'history'
const key = 'current'
const revisionKey = 'concentus:history:revision'
// Cross-store deletion cannot be atomic. Never persist prompts, source
// record identifiers, filenames or credentials in a cleanup receipt.
const cleanupKey = 'cleanup-pending:v1'
let pendingCleanup: Receipt | undefined
export const awaitingCleanup = () => pendingCleanup
let database: Promise<IDBDatabase> | undefined
let committed: Run[] | undefined
let isolated: unknown[] = []
let pendingLegacy = false
export const awaitingLegacyHistory = () => pendingLegacy
export const unreadableHistory = () => isolated
// Diagnostics may inspect counts from a failed migration, but must never
// attempt migration, open a task or read the legacy localStorage mirror.
export function cachedCounts() {
  return {
    records: committed?.length ?? 0,
    isolated: isolated.length,
    pending: committed?.filter((r) => r.interrupted && !r.resumedBy).length ?? 0,
    ...(pendingLegacy && { pendingLegacy: true }),
  }
}
let notifications: BroadcastChannel | undefined
type Edit = (runs: Run[]) => Run[]
export class HistoryConflict extends Error {}

function connect(): Promise<IDBDatabase> {
  if (database) return database
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('concentus-history', 1)
    let expired = false
    const timer = setTimeout(fail, 6000)
    function fail() {
      expired = true
      clearTimeout(timer)
      reject(Error('History unavailable'))
    }
    open.onblocked = open.onerror = fail
    open.onupgradeneeded = () => {
      if (expired) open.transaction?.abort()
      else open.result.createObjectStore(store)
    }
    open.onsuccess = () => {
      clearTimeout(timer)
      const db = open.result
      if (expired) return db.close()
      db.onclose = db.onversionchange = () => {
        db.close()
        if (database === pending) database = undefined
      }
      resolve(db)
    }
  })
  database = pending
  void pending.catch(() => {
    if (database === pending) database = undefined
  })
  return pending
}

// Reuse the open connection, or retry after an unavailable startup profile.
// This does not publish a checkpoint or replace the transaction at dispatch.
export async function prepareHistory() {
  await connect()
}

// In older webviews, serialize localStorage's synchronous compare-and-save
// across tabs using one empty transaction. No draft data goes into history.
export async function withDraftTransaction(commit: () => void) {
  const db = await connect()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite')
    tx.objectStore(store).get('draft-write-guard').onsuccess = () => {
      try {
        commit()
      } catch (error) {
        reject(error)
      }
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new HistoryConflict())
  })
}

// Without Web Locks a second window can mistake a running checkpoint for a
// crashed task. Compare and reserve the owner in one IndexedDB transaction,
// before advancing a parent or deleting anything. No task content goes here.
async function lease(owner: string, action: 'acquire' | 'renew' | 'release') {
  const db = await connect()
  return new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite')
    const table = tx.objectStore(store)
    const name = 'run-owner:v1'
    const request = table.get(name)
    let granted = false
    request.onsuccess = () => {
      const previous = request.result
      const now = Date.now()
      if (action === 'acquire') {
        if (previous?.until > now && previous.until <= now + 90000) return
      } else if (previous?.owner !== owner) return
      if (action === 'release') table.delete(name)
      else table.put({ owner, until: now + (document.hidden ? 90000 : 20000) }, name)
      granted = true
    }
    tx.oncomplete = () => resolve(granted)
    tx.onabort = () => reject(tx.error ?? Error('Task coordination unavailable'))
  })
}

export async function withRunLock<T>(action: () => T | Promise<T>): Promise<T> {
  if (navigator.locks)
    return navigator.locks.request('concentus:run', { ifAvailable: true }, async (lock) => {
      if (!lock) throw new HistoryConflict()
      return action()
    })
  const owner = crypto.randomUUID()
  if (!(await lease(owner, 'acquire'))) throw new HistoryConflict()
  // Allow for background timer throttling, but never let a crashed owner
  // block a later session forever. A late release cannot delete a new lease.
  const renew = () => void lease(owner, 'renew').catch(() => {})
  const timer = window.setInterval(renew, 5000)
  document.addEventListener('visibilitychange', renew)
  try {
    return await action()
  } finally {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', renew)
    await lease(owner, 'release').catch(() => {})
  }
}

// Independent jobs can share the history guard. Deletion and cleanup still
// require the exclusive guard. Claim both the checkpoint and its successor
// before a second tab can offer to recover a live task.
export async function withTaskLock(id: string, parent: string | undefined, run: () => Promise<void>) {
  if (navigator.locks) {
    const keys = [id, ...(parent ? [parent] : [])].sort()
    const enter = (i: number): Promise<void> =>
      navigator.locks.request('concentus:job:' + keys[i], { ifAvailable: true }, async (lock) => {
        if (!lock) throw new HistoryConflict()
        if (i + 1 < keys.length) await enter(i + 1)
        else await run()
      })
    return navigator.locks.request('concentus:run', { ifAvailable: true, mode: 'shared' }, async (lock) => {
      if (!lock) throw new HistoryConflict()
      await enter(0)
    })
  }
  // Older WebViews keep a single writer window. Hold its IndexedDB lease
  // until the last local task has flushed, even if the first is stopped.
  if (owned) return owned(run)
  await withRunLock(async () => {
    const pool = new Set<Promise<void>>()
    const admit = async (task: () => Promise<void>) => {
      const job = Promise.resolve().then(task)
      pool.add(job)
      try {
        await job
      } finally {
        pool.delete(job)
      }
    }
    owned = admit
    try {
      await admit(run)
    } finally {
      while (pool.size) await Promise.allSettled([...pool])
      owned = undefined
    }
  })
}
let owned: ((job: () => Promise<void>) => Promise<void>) | undefined

function unpack(raw: unknown) {
  if (typeof raw !== 'string') return decodeHistory(raw)
  try {
    return decodeHistory(JSON.parse(raw))
  } catch {
    return { valid: [], rejected: [raw] }
  }
}
function legacy() {
  return unpack(localStorage.getItem(historyKey) ?? '[]')
}

// When the database is blocked we can still rescue the mirror. Keep the
// original broken records available separately and never write these repairs.
function readOnlyMirror() {
  const { valid, rejected } = legacy()
  const rows = recoverLinks(valid, rejected, true)
  return { rows, rejected }
}

export function readHistory(): Run[] {
  if (committed) return committed
  try {
    const { rows, rejected } = readOnlyMirror()
    isolated = rejected
    return rows
  } catch {
    return []
  }
}

function mirror(raw: string) {
  try {
    if (localStorage.getItem(historyKey) !== raw) localStorage.setItem(historyKey, raw)
  } catch {
    // Quota for the compatibility copy can be smaller than IndexedDB's.
    // In particular, do not leave a stale continuation in an older client.
    try {
      localStorage.removeItem(historyKey)
    } catch {
      /* storage disabled */
    }
  }
}

// Manifests and bodies live in the original store. A single strict transaction
// owns the index, new body chunks and retired keys. An abort keeps the entire
// previous generation (including a legacy single-key database) intact.
const indexKey = 'index:v2'
const partChars = 2 * 1024 * 1024
const mirrorLimit = 256 * 1024
// Keep version and ordered JSON chunks readable by 0.30.3 after a rollback.
// Generation invalidates readers when a checkpoint replaced only some chunks.
type Entry = { head: Run; version: string; generation?: string; parts: number; bytes: number }
export type HistoryIndex = { revision: string; rows: Entry[]; isolated?: number; pendingLegacy?: boolean }
type Need = 'all' | string[]
type Operation = 'cleanup' | 'reconcile' | 'restore'
const unchecked = new WeakMap<Run[], number>()
export const unverifiedCopies = (rows: Run[]) => unchecked.get(rows)
export const historyCleanupVerified = (rows: Run[]) => unverifiedCopies(rows) === 0
const summaries = new WeakSet<Run>()
const entries = new WeakMap<Run, Entry>()
const versions = new WeakMap<Run[], string>()
const repairs = new WeakMap<Run[], string>()
export const isSummary = (r: Run) => summaries.has(r)
export function repairedPreview(rows: Run[], preview: Run[]) {
  return repairs.has(rows) && repairs.get(rows) === versions.get(preview)
}
export const legacyBackup = (rows: Run[]) => !versions.has(rows)
export async function backupHistory(preview: Run[]): Promise<Run[]> {
  if (versions.has(preview)) return changeHistory(undefined, false, 'all')
  // With IndexedDB blocked from the start, only the visible, possibly
  // incomplete compatibility copy can be checked twice and exported.
  if (!database && !committed) return readOnlyMirror().rows
  // When migration hit quota, do not attempt it again while trying to
  // rescue the old data. Re-read the same source under an IDB read lock.
  const db = await connect()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store)
    const table = tx.objectStore(store)
    const prior = table.get(key)
    const index = table.get(indexKey)
    tx.onabort = () => reject(tx.error)
    tx.oncomplete = () => {
      try {
        if (index.result !== undefined) throw new HistoryConflict()
        const source = prior.result === undefined ? legacy() : unpack(prior.result)
        resolve(recoverLinks(source.valid, []))
      } catch (error) {
        reject(error)
      }
    }
  })
}
export async function backupIsCurrent(rows: Run[]) {
  // Versioned records can be compared using the index alone.
  return sameHistory(rows, versions.has(rows) ? await changeHistory() : await backupHistory(rows))
}

// Scanning must not run migration, rewrite an old mirror or repair history.
// Read only the selected bodies and verify their generation against the list
// the user saw. Never expose this raw text to the rendering layer.
export async function readForPrivacy(preview: Run[], ids: Set<string>) {
  const db = await connect()
  return new Promise<Map<string, string>>((resolve, reject) => {
    const tx = db.transaction(store, 'readonly')
    const table = tx.objectStore(store)
    const index = table.get(indexKey)
    const chunks = new Map<string, string[]>()
    index.onsuccess = () => {
      const book = index.result as HistoryIndex | undefined
      if (!book || book.revision !== versions.get(preview)) return tx.abort()
      for (const entry of book.rows) {
        const id = entry.head.id
        if (!ids.has(id)) continue
        if (!Number.isSafeInteger(entry.parts) || entry.parts < 1 || entry.parts > 2048) return tx.abort()
        const fields = [JSON.stringify(entry.head), '\n']
        chunks.set(id, fields)
        for (let i = 0; i < entry.parts; i++) {
          const request = table.get(bodyKey(entry, i))
          request.onsuccess = () => {
            if (typeof request.result !== 'string') return tx.abort()
            fields.push(request.result)
          }
        }
      }
    }
    tx.oncomplete = () => {
      if (chunks.size !== ids.size) return reject(new HistoryConflict())
      resolve(new Map([...chunks].map(([id, parts]) => [id, parts.join('')])))
    }
    tx.onabort = () => reject(new HistoryConflict())
  })
}
export function historySize(rows: Run[]) {
  return rows.reduce(
    (sum, r) => sum + (entries.get(r)?.bytes ?? new Blob([JSON.stringify(r)]).size),
    2 + Math.max(0, rows.length - 1),
  )
}
export function sameHistory(a: Run[], b: Run[]) {
  const rev = versions.get(a)
  return (
    a === b || (rev ? rev === versions.get(b) : !versions.has(b) && JSON.stringify(a) === JSON.stringify(b))
  )
}
function sameEntry(a?: Entry, b?: Entry) {
  return !!a && !!b && a.version === b.version && a.generation === b.generation
}
export function sameRun(a: Run, b: Run) {
  return a === b || sameEntry(entries.get(a), entries.get(b))
}
function overview(rows: Run[], need: Need) {
  const result = rows.map((run) => {
    const row = entries.get(run)
    if (!row || isSummary(run) || (need !== 'all' && need.includes(run.id))) return run
    entries.set(row.head, row)
    summaries.add(row.head)
    return row.head
  })
  const rev = versions.get(rows)
  if (rev) versions.set(result, rev)
  return result
}

function headline(run: Run): Run {
  const { thread, results, ...base } = run
  return {
    ...base,
    // Summaries must not keep a finished writer's large step cache alive.
    steps: [...run.steps],
    ...(thread && {
      thread: { question: thread.question, turns: [], ...(thread.parentId && { parentId: thread.parentId }) },
    }),
    results: results.map(({ status, final, note, privacyRemoved }) => ({
      status,
      final,
      ...(note && { note: '…' }),
      ...(privacyRemoved && { privacyRemoved: true }),
    })),
  }
}
function bodyKey(record: Entry, i: number) {
  return 'task:' + record.version + ':' + i
}
type Piece = { raw: string; bytes: number }
type Write = { row: Entry; results: Run['results']; segments: Piece[][] }
// Every checkpoint of the same in-flight task keeps its steps array.
// A new page, a new task or an aborted transaction cannot reuse a stale write.
const writes = new WeakMap<Run['steps'], Write>()
function splitBody(raw: string) {
  const pieces: Piece[] = []
  let at = 0
  while (at < raw.length) {
    let end = at + partChars
    if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1])) end--
    const part = raw.slice(at, end)
    pieces.push({ raw: part, bytes: new Blob([part]).size })
    at = end
  }
  return pieces
}
function unchangedStep(previous: Run['results'][number], next: Run['results'][number]) {
  const keys = Object.keys(next) as (keyof typeof next)[]
  return keys.length === Object.keys(previous).length && keys.every((k) => previous[k] === next[k])
}
function encodeRun(run: Run, previous?: Write) {
  if (run.results.length === 1) return [splitBody(JSON.stringify([run]))]
  // Keep each result on its own boundary. Preserve field order because a
  // continuation compares the exact saved JSON with the confirmed task.
  const keys = Object.keys(run) as (keyof Run)[]
  const at = keys.indexOf('results')
  const fields = (names: (keyof Run)[]) =>
    JSON.stringify(Object.fromEntries(names.map((key) => [key, run[key]]))).slice(1, -1)
  const prefix = fields(keys.slice(0, at))
  const suffix = fields(keys.slice(at + 1))
  const parts = [
    splitBody('[{' + (prefix ? prefix + ',' : '') + '"results":['),
    ...run.results.map((step, i) => {
      if (previous?.results[i] && unchangedStep(previous.results[i], step)) return previous.segments[i + 1]
      return splitBody((i ? ',' : '') + JSON.stringify(step))
    }),
    splitBody(']' + (suffix ? ',' + suffix : '') + '}]'),
  ]
  // Legacy readers cap part counts regardless of the number of models.
  return parts.reduce((n, part) => n + part.length, 0) > 2048 ? [splitBody(JSON.stringify([run]))] : parts
}
function saveRow(table: IDBObjectStore, run: Run, old?: Entry) {
  if (isSummary(run)) throw new HistoryConflict()
  const cached = writes.get(run.steps)
  const previous = sameEntry(cached?.row, old) ? cached : undefined
  const segments = encodeRun(run, previous)
  const pieces = segments.flat()
  const prior = previous?.segments.flat()
  const row = {
    head: headline(run),
    version: previous?.row.version ?? crypto.randomUUID(),
    generation: crypto.randomUUID(),
    parts: pieces.length,
    bytes: pieces.reduce((n, part) => n + part.bytes, 0) - 2,
  }
  if (row.parts > 2048) throw Error('Task too large')
  for (const [i, part] of pieces.entries()) {
    if (prior?.[i]?.raw !== part.raw) table.put(part.raw, bodyKey(row, i))
  }
  if (previous) {
    for (let i = row.parts; i < previous.row.parts; i++) table.delete(bodyKey(row, i))
  } else if (old) removeBody(table, old)
  // The final completed step is immediately followed by a final checkpoint.
  // Reuse its body for that last commit as well.
  if ((run.interrupted || previous?.row.head.interrupted) && !run.resumedBy && segments.length > 1)
    writes.set(run.steps, { row, results: run.results, segments })
  else writes.delete(run.steps)
  entries.set(run, row)
  return row
}
function removeBody(table: IDBObjectStore, row: Entry) {
  if (Number.isSafeInteger(row.parts) && row.parts <= 2048)
    for (let i = 0; i < row.parts; i++) table.delete(bodyKey(row, i))
}

// Called while holding the same run lock as a restore or cleanup. A late
// acknowledgement from an old window cannot cancel a more recent receipt.
function closeReceipt(db: IDBDatabase, nonce: string, remaining?: Receipt) {
  return new Promise<boolean>((resolve) => {
    const tx = db.transaction(store, 'readwrite', { durability: 'strict' })
    const table = tx.objectStore(store)
    const check = table.get(cleanupKey)
    let matched = false
    check.onsuccess = () => {
      if (readReceipt(check.result)?.nonce === nonce) {
        if (remaining) table.put(remaining, cleanupKey)
        else table.delete(cleanupKey)
        matched = true
      }
    }
    tx.oncomplete = () => resolve(matched)
    tx.onabort = () => resolve(false)
  })
}

// Only repair the local store. Backups supplied by the user must still pass
// the strict merge checks. A broken link must never dispatch another call.
function brokenLink(rows: Run[]) {
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const row of rows) {
    const visited = new Set<string>()
    for (let node: Run | undefined = row; node?.resumedBy; node = byId.get(node.resumedBy)) {
      if (!byId.has(node.resumedBy) || visited.has(node.id)) return node
      visited.add(node.id)
    }
  }
}
function recoverLinks(rows: Run[], damaged: unknown[], preserveOriginal = false) {
  let broken: Run | undefined
  while ((broken = brokenLink(rows))) {
    const { resumedBy, ...parent } = broken
    const pending = rows.filter((r) => r.interrupted && !r.resumedBy).length
    if (parent.interrupted && pending >= 20) {
      // Keep all currently open checkpoints. Export overflow parents in
      // their entirety alongside the damaged record.
      damaged.push(broken)
      rows = rows.filter((r) => r !== broken)
    } else {
      damaged.push(preserveOriginal ? broken : { id: parent.id, resumedBy })
      rows = rows.map((r) => (r === broken ? parent : r))
    }
  }
  return rows
}

async function transact(
  edit?: Edit,
  clearIsolated = false,
  need: Need = [],
  operation?: Operation,
  approval?: DraftPlan,
): Promise<Run[]> {
  const db = await connect()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite', { durability: 'strict' })
    const table = tx.objectStore(store)
    const previous = table.get('unreadable')
    const receipt = table.get(cleanupKey)
    const prior = table.get(key)
    const index = table.get(indexKey)
    let rejected: unknown[] = []
    let next: Run[]
    let changed = false
    let initialized = false
    let pending = false
    let indexVerified = false
    let removedIds: string[] = []
    let writtenReceipt: Receipt | undefined
    let olderPending = false
    const targets = new Map(approval?.drafts)
    let detach = approval?.detach ?? false
    let recovered: ReturnType<typeof legacy> | undefined
    let legacyRows: Run[] | undefined
    let error: unknown
    let total = 0
    const timer = setTimeout(() => {
      try {
        tx.abort()
      } catch {
        /* already committed */
      }
    }, 30000)
    const guard = (fn: () => void) => {
      try {
        fn()
      } catch (e) {
        error = e
        tx.abort()
      }
    }
    index.onsuccess = () =>
      guard(() => {
        const book = index.result as HistoryIndex | undefined
        initialized = !!book
        const saved = previous.result
        const original = prior.result
        const before = book?.rows ?? []
        const damaged: unknown[] = []
        // No readable mirror does not mean an empty mirror. Keep new tasks
        // in IndexedDB independently until the original can be reconciled.
        pending = !!book?.pendingLegacy
        // Never merge unreviewed records on focus, export or restart. The
        // recovery action is explicit, and conflicting copies are isolated.
        if (pending && operation === 'reconcile' && !edit && !clearIsolated) {
          recovered = legacy()
          pending = false
        }
        const finish = (input: Run[]) => {
          if (pending && (clearIsolated || operation === 'cleanup')) throw new HistoryConflict('legacy')
          let rows = recoverLinks(input, damaged, !book)
          if (recovered) {
            const rescued: unknown[] = []
            const extra = recoverLinks(recovered.valid, rescued, true)
            try {
              rows = mergeArchive(rows, extra)
              damaged.push(...rescued, ...recovered.rejected)
            } catch {
              // Never overwrite, join conflicting chains or evict committed tasks.
              damaged.push(...recovered.valid, ...recovered.rejected)
            }
          }
          if (!book && !edit && !clearIsolated) legacyRows = rows
          if (clearIsolated && damaged.length) throw new HistoryConflict()
          if (book) versions.set(rows, book.revision)
          rejected = clearIsolated ? [] : [...(Array.isArray(saved) ? saved : []), ...damaged]
          next = edit ? edit(rows) : rows
          if (operation === 'restore' || recovered) {
            // Old backups do not contain follow-up drafts. Never silently
            // attach an abandoned local draft just because its ID matches.
            const oldIds = new Set(before.map((r) => r.head.id))
            const editing = new Set(composerParents().values())
            for (const run of next)
              if (
                !oldIds.has(run.id) &&
                (editing.has(run.id) || localStorage.getItem(followPrefix + run.id) !== null)
              )
                throw new HistoryConflict('orphan')
          }
          changed =
            !!edit || !!recovered || original !== undefined || !!damaged.length || (!book && rows.length > 0)
          if (changed) {
            const old = new Map(before.map((row) => [row.head.id, row]))
            const written = next.map((run) => {
              const row = old.get(run.id)
              old.delete(run.id)
              if (row && sameEntry(entries.get(run), row)) return row
              return saveRow(table, run, row)
            })
            for (const row of old.values()) removeBody(table, row)
            if (clearIsolated) table.delete('unreadable')
            else if (damaged.length) table.put(rejected, 'unreadable')
            if (original !== undefined) table.delete(key)
            const revision = crypto.randomUUID()
            versions.set(next, revision)
            if (book && damaged.length && !edit) repairs.set(next, book.revision)
            table.put(
              { revision, rows: written, isolated: rejected.length, ...(pending && { pendingLegacy: true }) },
              indexKey,
            )
            removedIds = [...old.keys()]
            if (operation === 'cleanup') {
              const prior = readReceipt(receipt.result)
              const retry = approval?.retry
              if (retry && retry.nonce !== prior?.nonce) throw new HistoryConflict()
              // A new cleanup must not silently retire a pending receipt.
              // Only a recheck of the previous categories may do so.
              olderPending = !!prior && !retry
              const affected = new Set<DraftKind>(prior?.kinds)
              for (const id of removedIds) {
                const key = followPrefix + id
                if (!targets.has(key)) targets.set(key, localStorage.getItem(key))
              }
              if (removedIds.length) {
                for (const [key, parent] of composerParents()) {
                  if (targets.has(key) || !removedIds.includes(parent)) continue
                  if (approval) throw new HistoryConflict()
                  if (key === composeKey) detach = true
                  targets.set(key, localStorage.getItem(key))
                }
              }
              for (const [name, raw] of targets) {
                const kind = draftKind(name)
                if (kind && raw !== null) affected.add(kind)
              }
              const counts = draftCounts([...targets].flatMap(([name, raw]) => (raw === null ? [] : [name])))
              writtenReceipt = {
                nonce: crypto.randomUUID(),
                kinds: [...affected],
                counts: { ...prior?.counts, ...counts },
              }
              table.put(writtenReceipt, cleanupKey)
              // Check the committed index and absence of retired body
              // chunks without loading another full copy of the archive.
              const check = table.get(indexKey)
              const keys = table.getAllKeys()
              keys.onsuccess = () =>
                guard(() => {
                  const bodies = new Set(
                    keys.result.filter((k) => typeof k === 'string' && k.startsWith('task:')),
                  )
                  for (const row of written)
                    for (let i = 0; i < row.parts; i++) if (!bodies.delete(bodyKey(row, i))) throw Error()
                  indexVerified =
                    !bodies.size &&
                    check.result?.revision === revision &&
                    (!clearIsolated || !keys.result.includes('unreadable'))
                })
            }
          }
          total = historySize(next)
        }
        if (!book) {
          let decoded
          if (original !== undefined) decoded = unpack(original)
          else {
            try {
              decoded = legacy()
            } catch {
              pending = true
              return finish([])
            }
          }
          damaged.push(...decoded.rejected)
          return finish(decoded.valid)
        }
        // A concurrent write from a pre-migration client must not replace newer work.
        if (original !== undefined) damaged.push(original)
        const cache = new Map((committed ?? []).filter((r) => !isSummary(r)).map((r) => [r.id, r]))
        const small = before.reduce((sum, row) => sum + row.bytes, 0) <= mirrorLimit
        const readRows = (full: boolean) => {
          const loaded: Run[] = []
          let remaining = 0
          const beforeLoad = damaged.length
          function done() {
            const valid = loaded.filter(Boolean)
            if (!full && valid.some(isSummary) && brokenLink(valid)) {
              // Hydrate before editing a parent or isolating an overflow.
              // This second pass is only needed for damaged local chains.
              damaged.length = beforeLoad
              readRows(true)
            } else finish(valid)
          }
          for (const row of before) {
            const id = row.head.id
            if (!full && need !== 'all' && !need.includes(id)) {
              summaries.add(row.head)
              entries.set(row.head, row)
              loaded.push(row.head)
              continue
            }
            const known = cache.get(id)
            if (known && sameEntry(entries.get(known), row)) {
              loaded.push(known)
              continue
            }
            const slot = loaded.length
            loaded.length++
            if (!Number.isSafeInteger(row.parts) || row.parts < 1 || row.parts > 2048) {
              damaged.push(row)
              continue
            }
            const chunks: string[] = []
            for (let i = 0; i < row.parts; i++) {
              remaining++
              const read = table.get(bodyKey(row, i))
              read.onsuccess = () =>
                guard(() => {
                  chunks[i] = read.result
                  if (i === row.parts - 1) {
                    const raw = chunks.join('')
                    const decoded = unpack(raw)
                    const run = decoded.valid[0]
                    if (
                      decoded.valid.length === 1 &&
                      !decoded.rejected.length &&
                      run.id === id &&
                      chunks.every((s) => typeof s === 'string')
                    ) {
                      entries.set(run, row)
                      loaded[slot] = run
                    } else damaged.push({ id, raw })
                  }
                  if (--remaining === 0) done()
                })
            }
          }
          if (!remaining) done()
        }
        readRows(small || need === 'all' || !!recovered)
      })
    tx.onabort = () => {
      clearTimeout(timer)
      // An aborted reconciliation preserves the pending flag and the
      // original legacy copy. Only the explicit retry reports the error.
      // A full disk can block migration even though the old database is readable.
      // Keep the original visible and exportable, never acknowledge an aborted write.
      if (legacyRows) {
        versions.delete(legacyRows)
        for (const run of legacyRows) entries.delete(run)
        if (!committed) {
          committed = legacyRows
          isolated = rejected
        }
        if (need === 'all') return resolve(legacyRows)
      }
      reject(error ?? tx.error ?? Error('History write interrupted'))
    }
    tx.oncomplete = async () => {
      clearTimeout(timer)
      // Retain the lightweight index, not the content of a previous global search or export.
      committed = total > mirrorLimit ? overview(next, need) : next
      isolated = rejected
      pendingLegacy = pending
      pendingCleanup = writtenReceipt ?? readReceipt(receipt.result)
      if (!pending && (initialized || changed)) {
        const raw = total <= mirrorLimit && !next.some(isSummary) ? JSON.stringify(next) : null
        let uncertain = Number(!indexVerified)
        try {
          if (raw === null) localStorage.removeItem(historyKey)
          else mirror(raw)
          if (operation === 'cleanup') {
            const copy = localStorage.getItem(historyKey)
            if (copy !== raw && copy !== null) uncertain++
          }
        } catch {
          uncertain++
        }
        if (operation === 'cleanup' || removedIds.length) {
          // Include explicitly approved drafts in the same cleanup receipt.
          // A changed value belongs to the editor and must not be removed.
          if (!writtenReceipt) {
            for (const id of removedIds) targets.set(followPrefix + id, null)
            for (const [key, parent] of composerParents())
              if (key !== composeKey && removedIds.includes(parent)) targets.set(key, null)
          }
          const failedDrafts = new Set<string>()
          for (const [key, expected] of targets) {
            try {
              const existing = localStorage.getItem(key)
              if (writtenReceipt && expected !== existing) {
                failedDrafts.add(key)
                continue
              }
              forgetDraftWrite(key.slice(draftPrefix.length))
              if (existing === null) continue
              const replacement = detach && key === composeKey ? detachedDraft(existing) : null
              if (replacement === null) localStorage.removeItem(key)
              else localStorage.setItem(key, replacement)
              if (localStorage.getItem(key) !== replacement) failedDrafts.add(key)
            } catch {
              failedDrafts.add(key)
            }
          }
          if (operation === 'cleanup') {
            try {
              for (const name of orphanDraftKeys(next)) failedDrafts.add(name)
              if (olderPending) uncertain++
              const retry = approval?.retry
              if (retry) {
                // A different window can create a draft between the IDB
                // commit and the final check. It is never a reviewed item.
                for (const name of Object.keys(localStorage)) {
                  const kind = draftKind(name)
                  if (
                    kind &&
                    writtenReceipt?.kinds.includes(kind) &&
                    !targets.has(name) &&
                    localStorage.getItem(name) !== retry.reviewed.get(name)
                  )
                    failedDrafts.add(name)
                }
              }
              uncertain += failedDrafts.size
              if (!olderPending && writtenReceipt) {
                const counts = draftCounts(failedDrafts)
                const remaining = uncertain
                  ? { nonce: writtenReceipt.nonce, kinds: Object.keys(counts) as DraftKind[], counts }
                  : undefined
                if (await closeReceipt(db, writtenReceipt.nonce, remaining)) pendingCleanup = remaining
                else uncertain++
              }
            } catch {
              uncertain++
            }
            unchecked.set(committed, uncertain)
            window.dispatchEvent(new Event('concentus:cleanup-status'))
          }
        }
      }
      if (changed) {
        // A large history has no body mirror. The independent revision
        // still produces a storage event when BroadcastChannel is missing.
        try {
          localStorage.setItem(revisionKey, versions.get(next)!)
        } catch {
          /* focus checks also work without localStorage */
        }
        try {
          notifications?.postMessage('committed')
        } catch {
          /* already committed */
        }
      }
      if (repairs.has(next)) window.dispatchEvent(new Event('concentus:history-repaired'))
      resolve(need === 'all' && !edit ? next : committed)
    }
  })
}

// Serialize async edits and refreshes in this window. IndexedDB serializes
// write transactions across other windows, even when Web Locks is unavailable.
let queue: Promise<void> = Promise.resolve()
let lastSaved = true
export function changeHistory(
  edit?: Edit,
  clearIsolated = false,
  need: Need = [],
  operation?: Operation,
  approval?: DraftPlan,
) {
  const result = queue.then(() => transact(edit, clearIsolated, need, operation, approval))
  queue = result.then(
    () => {
      if (edit && !operation) lastSaved = true
    },
    (error) => {
      if (edit && !operation && !(error instanceof HistoryConflict)) lastSaved = false
    },
  )
  return result
}
export async function flushHistory() {
  let tail
  do {
    tail = queue
    await tail
  } while (tail !== queue)
  return lastSaved
}

// The user explicitly discarded the unsaved result. Failed writes must
// still block a quit until this acknowledgement or a successful retry.
export function discardUnsavedHistory() {
  lastSaved = true
}

export const retentionKey = 'concentus:history:retention:v1'
export function watchHistory(sync: (runs: Run[]) => void, protectedId?: () => string | undefined) {
  const repaired = () => sync(readHistory())
  let closed = false
  let refreshing = false
  let again = false
  let pruning = false
  function expire() {
    try {
      if (
        closed ||
        document.hidden ||
        pruning ||
        pendingLegacy ||
        !lastSaved ||
        !localStorage.getItem(retentionKey)
      )
        return
    } catch {
      return
    }
    pruning = true
    void import('./historyExpiry')
      .then(async ({ pruneExpired }) => {
        if (closed || !lastSaved) return
        const rows = await pruneExpired(protectedId)
        if (rows && !closed) sync(rows)
      })
      .catch(() => {})
      .finally(() => {
        pruning = false
      })
  }
  const reload = () => {
    if (closed) return
    if (refreshing) {
      again = true
      return
    }
    refreshing = true
    void changeHistory()
      .then(
        (rows) => {
          if (!closed) sync(rows)
        },
        () => {},
      )
      .finally(() => {
        refreshing = false
        if (again) {
          again = false
          reload()
        }
      })
  }
  function storage(event: StorageEvent) {
    if (event.key === retentionKey) expire()
    if (event.key === revisionKey && event.newValue === (committed && versions.get(committed))) return
    if (event.key === revisionKey || event.key === historyKey || event.key === null) reload()
  }
  async function foreground() {
    if (document.hidden || refreshing) return
    expire()
    if (!database) {
      if (committed) reload()
      return
    }
    try {
      const db = await database
      const request = db.transaction(store).objectStore(store).get(indexKey)
      request.onsuccess = () => {
        if (request.result?.revision !== (committed && versions.get(committed))) reload()
      }
    } catch {
      // Reopen on the next explicit history operation if the DB was closed.
    }
  }
  try {
    notifications = new BroadcastChannel('concentus:history')
    notifications.onmessage = reload
  } catch {
    /* Storage events also cover browsers without BroadcastChannel. */
  }
  window.addEventListener('storage', storage)
  window.addEventListener('concentus:history-repaired', repaired)
  window.addEventListener('pageshow', reload)
  window.addEventListener('focus', foreground)
  document.addEventListener('visibilitychange', foreground)
  const timer = window.setInterval(expire, 3600000)
  expire()
  return () => {
    closed = true
    window.clearInterval(timer)
    notifications?.close()
    notifications = undefined
    window.removeEventListener('storage', storage)
    window.removeEventListener('concentus:history-repaired', repaired)
    window.removeEventListener('pageshow', reload)
    window.removeEventListener('focus', foreground)
    document.removeEventListener('visibilitychange', foreground)
  }
}
