import { decodeHistory, historyKey, type Run } from './data'

// A DOM storage read can see a new value before a second WebKit process can
// recover it. Only publish a checkpoint after the database transaction commits.
// This database has the same profile and origin boundary as the old history.
const store = 'history'
const key = 'current'
let database: Promise<IDBDatabase> | undefined
let committed: Run[] | undefined
let isolated: unknown[] = []
export const unreadableHistory = () => isolated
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

export function readHistory(): Run[] {
  if (committed) return committed
  try {
    return legacy().valid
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
type Entry = { head: Run; version: string; parts: number; bytes: number }
type Index = { revision: string; rows: Entry[] }
type Need = 'all' | string[]
const summaries = new WeakSet<Run>()
const entries = new WeakMap<Run, Entry>()
const versions = new WeakMap<Run[], string>()
export const isSummary = (r: Run) => summaries.has(r)
export async function backupIsCurrent(rows: Run[]) {
  // Versioned records can be compared using the index alone.
  return sameHistory(rows, await changeHistory(undefined, false, versions.has(rows) ? [] : 'all'))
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
export function sameRun(a: Run, b: Run) {
  const item = entries.get(a)
  return a === b || (!!item && item.version === entries.get(b)?.version)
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
    ...(thread && { thread: { question: thread.question, turns: [] } }),
    results: results.map(({ status, final, note }) => ({ status, final, ...(note && { note: '…' }) })),
  }
}
function bodyKey(record: Entry, i: number) {
  return 'task:' + record.version + ':' + i
}
function saveRow(table: IDBObjectStore, run: Run) {
  if (isSummary(run)) throw new HistoryConflict()
  const raw = JSON.stringify([run])
  const row = {
    head: headline(run),
    version: crypto.randomUUID(),
    parts: Math.ceil(raw.length / partChars),
    bytes: new Blob([raw]).size - 2,
  }
  for (let i = 0; i < row.parts; i++)
    table.put(raw.slice(i * partChars, (i + 1) * partChars), bodyKey(row, i))
  entries.set(run, row)
  return row
}
function removeBody(table: IDBObjectStore, row: Entry) {
  for (let i = 0; i < row.parts; i++) table.delete(bodyKey(row, i))
}

async function transact(edit?: Edit, clearIsolated = false, need: Need = []): Promise<Run[]> {
  const db = await connect()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite', { durability: 'strict' })
    const table = tx.objectStore(store)
    const previous = table.get('unreadable')
    const prior = table.get(key)
    const index = table.get(indexKey)
    let rejected: unknown[] = []
    let next: Run[]
    let changed = false
    let initialized = false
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
        const book = index.result as Index | undefined
        initialized = !!book
        const saved = previous.result
        const original = prior.result
        const before = book?.rows ?? []
        const damaged: unknown[] = []
        const finish = (rows: Run[]) => {
          if (clearIsolated && damaged.length) throw new HistoryConflict()
          if (book) versions.set(rows, book.revision)
          rejected = clearIsolated ? [] : [...(Array.isArray(saved) ? saved : []), ...damaged]
          next = edit ? edit(rows) : rows
          changed = !!edit || original !== undefined || !!damaged.length || (!book && rows.length > 0)
          if (changed) {
            const old = new Map(before.map((row) => [row.head.id, row]))
            const written = next.map((run) => {
              const row = old.get(run.id)
              if (row && entries.get(run)?.version === row.version) {
                old.delete(run.id)
                return row
              }
              return saveRow(table, run)
            })
            for (const row of old.values()) removeBody(table, row)
            if (clearIsolated) table.delete('unreadable')
            else if (damaged.length) table.put(rejected, 'unreadable')
            if (original !== undefined) table.delete(key)
            const revision = crypto.randomUUID()
            versions.set(next, revision)
            table.put({ revision, rows: written }, indexKey)
          }
          total = historySize(next)
        }
        if (!book) {
          const decoded = original === undefined ? legacy() : unpack(original)
          if (!edit && !clearIsolated && original !== undefined) legacyRows = decoded.valid
          damaged.push(...decoded.rejected)
          return finish(decoded.valid)
        }
        // A concurrent write from a pre-migration client must not replace newer work.
        if (original !== undefined) damaged.push(original)
        const cache = new Map((committed ?? []).filter((r) => !isSummary(r)).map((r) => [r.id, r]))
        const small = before.reduce((sum, row) => sum + row.bytes, 0) <= mirrorLimit
        const loaded: Run[] = []
        let pending = 0
        for (const row of before) {
          const id = row.head.id
          if (!small && need !== 'all' && !need.includes(id)) {
            summaries.add(row.head)
            entries.set(row.head, row)
            loaded.push(row.head)
            continue
          }
          const known = cache.get(id)
          if (known && entries.get(known)?.version === row.version) {
            loaded.push(known)
            continue
          }
          const slot = loaded.length
          loaded.length++
          if (!Number.isSafeInteger(row.parts) || row.parts < 1 || row.parts > 2048)
            throw Error('Invalid task index')
          const chunks: string[] = []
          for (let i = 0; i < row.parts; i++) {
            pending++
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
                if (--pending === 0) finish(loaded.filter(Boolean))
              })
          }
        }
        if (!pending) finish(loaded)
      })
    tx.onabort = () => {
      clearTimeout(timer)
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
    tx.oncomplete = () => {
      clearTimeout(timer)
      // Retain the lightweight index, not the content of a previous global search or export.
      committed = total > mirrorLimit ? overview(next, need) : next
      isolated = rejected
      if (initialized || changed) {
        if (total <= mirrorLimit && !next.some(isSummary)) mirror(JSON.stringify(next))
        else
          try {
            localStorage.removeItem(historyKey)
          } catch {
            /* IndexedDB is authoritative */
          }
      }
      if (changed)
        try {
          notifications?.postMessage('committed')
        } catch {
          /* already committed */
        }
      resolve(need === 'all' && !edit ? next : committed)
    }
  })
}

// Serialize async edits and refreshes in this window. IndexedDB serializes
// write transactions across other windows, even when Web Locks is unavailable.
let queue: Promise<void> = Promise.resolve()
let lastSaved = true
export function changeHistory(edit?: Edit, clearIsolated = false, need: Need = []) {
  const result = queue.then(() => transact(edit, clearIsolated, need))
  queue = result.then(
    () => {
      if (edit) lastSaved = true
    },
    (error) => {
      if (edit && !(error instanceof HistoryConflict)) lastSaved = false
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

export function watchHistory(sync: (runs: Run[]) => void) {
  const reload = () => {
    void changeHistory().then(sync, () => {})
  }
  function storage(event: StorageEvent) {
    if (event.key === historyKey || event.key === null) reload()
  }
  try {
    notifications = new BroadcastChannel('concentus:history')
    notifications.onmessage = reload
  } catch {
    /* Storage events also cover browsers without BroadcastChannel. */
  }
  window.addEventListener('storage', storage)
  window.addEventListener('pageshow', reload)
  return () => {
    notifications?.close()
    notifications = undefined
    window.removeEventListener('storage', storage)
    window.removeEventListener('pageshow', reload)
  }
}
