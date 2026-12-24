import { decodeHistory, historyKey, type Run } from './data'

// A DOM storage read can see a new value before a second WebKit process can
// recover it. Only publish a checkpoint after the database transaction commits.
// This database has the same profile and origin boundary as the old history.
const store = 'history'
const key = 'current'
let database: Promise<IDBDatabase> | undefined
let committed: Run[] | undefined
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

function legacy() {
  return decodeHistory(localStorage.getItem(historyKey) ?? '[]')
}

export function readHistory(): Run[] {
  if (committed) return committed
  try {
    return legacy()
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

async function transact(edit?: Edit): Promise<Run[]> {
  const db = await connect()
  return new Promise((resolve, reject) => {
    // Each writer reads the current head inside the same write transaction.
    // Never overwrite another window's deletion with an earlier UI snapshot.
    const tx = edit ? db.transaction(store, 'readwrite', { durability: 'strict' }) : db.transaction(store)
    const table = tx.objectStore(store)
    const request = table.get(key)
    let raw: string | undefined
    let next: Run[]
    let error: unknown
    const timer = setTimeout(() => {
      try {
        tx.abort()
      } catch {
        /* completion event already queued */
      }
    }, 8000)
    request.onsuccess = () => {
      try {
        raw = request.result
        const before = raw === undefined ? legacy() : decodeHistory(raw, true)
        next = edit ? edit(before) : before
        if (edit) {
          raw = JSON.stringify(next)
          table.put(raw, key)
        }
      } catch (reason) {
        error = reason
        tx.abort()
      }
    }
    tx.onabort = () => {
      clearTimeout(timer)
      reject(error ?? tx.error ?? Error('History write interrupted'))
    }
    tx.oncomplete = () => {
      clearTimeout(timer)
      committed = next
      // Keep an explicit empty array on Clear. A stale browser cache cannot
      // cause a deleted record to be imported as a pre-upgrade history.
      if (raw !== undefined) mirror(raw)
      if (edit) {
        try {
          notifications?.postMessage('committed')
        } catch {
          /* The commit already succeeded. */
        }
      }
      resolve(next)
    }
  })
}

// Serialize async edits and refreshes in this window. IndexedDB serializes
// write transactions across other windows, even when Web Locks is unavailable.
let queue: Promise<void> = Promise.resolve()
let lastSaved = true
export function changeHistory(edit?: Edit) {
  const result = queue.then(() => transact(edit))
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
