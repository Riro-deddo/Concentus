import { cachedCounts, type HistoryIndex } from './historyStore'

export type StorageHealth = {
  status: 'ok' | 'attention' | 'unavailable'
  records: number
  isolated: number
  pending: number
  pendingLegacy?: boolean
  usage?: number
  quota?: number
}

// The only value we read is the history index. Check the presence of chunks
// by key, including on profiles that have not yet migrated. Never run a scan
// through changeHistory(), which may repair rows or update the mirror.
function inspect(book: HistoryIndex | undefined, keys: IDBValidKey[]): StorageHealth {
  const cached = cachedCounts()
  if (!book) {
    return {
      ...cached,
      status: keys.length || cached.records || cached.isolated || cached.pendingLegacy ? 'attention' : 'ok',
    }
  }
  const unreadable = keys.includes('unreadable')
  const savedCount = book.isolated ?? cached.isolated
  const isolated = unreadable && Number.isSafeInteger(savedCount) && savedCount >= 0 ? savedCount : 0
  const bodies = new Set(keys.filter((k) => typeof k === 'string' && k.startsWith('task:')))
  const rows = book.rows
  const ids = new Set(rows.map((row) => row.head.id))
  let warn =
    book.pendingLegacy || unreadable || !!isolated || keys.includes('current') || ids.size !== rows.length
  let pending = 0
  for (const { head, version, parts } of rows) {
    if (head.interrupted && !head.resumedBy) pending++
    if (head.resumedBy && !ids.has(head.resumedBy)) warn = true
    if (!Number.isSafeInteger(parts) || parts < 1 || parts > 2048) {
      warn = true
      continue
    }
    for (let i = 0; i < parts; i++) if (!bodies.delete('task:' + version + ':' + i)) warn = true
  }
  return {
    records: rows.length,
    isolated,
    pending,
    ...(book.pendingLegacy && { pendingLegacy: true }),
    status: warn || bodies.size || pending >= 16 ? 'attention' : 'ok',
  }
}

async function readIndex(): Promise<StorageHealth> {
  const source = indexedDB
  const name = 'concentus-history'
  if (source.databases && !(await source.databases()).some((db) => db.name === name)) throw Error()
  return new Promise((resolve, reject) => {
    const request = source.open(name)
    request.onblocked = request.onerror = () => reject()
    // Older WebKit has no databases() method. Abort a would-be creation.
    request.onupgradeneeded = () => request.transaction?.abort()
    request.onsuccess = () => {
      const db = request.result
      try {
        const tx = db.transaction('history', 'readonly')
        const store = tx.objectStore('history')
        const index = store.get('index:v2')
        const keys = store.getAllKeys()
        tx.onabort = () => reject()
        tx.oncomplete = () => {
          try {
            resolve(inspect(index.result, keys.result))
          } catch {
            reject()
          }
        }
      } catch {
        reject()
      } finally {
        db.close()
      }
    }
  })
}

export async function storageHealth(): Promise<StorageHealth> {
  const fallback: StorageHealth = { ...cachedCounts(), status: 'unavailable' }
  let timer: number | undefined
  const timeout = new Promise<undefined>((resolve) => {
    timer = window.setTimeout(() => resolve(undefined), 3000)
  })
  const estimate = async () => {
    try {
      return await navigator.storage?.estimate()
    } catch {
      return undefined
    }
  }
  try {
    const [indexed, capacity] = await Promise.all([
      Promise.race([readIndex().catch(() => fallback), timeout]),
      Promise.race([estimate(), timeout]),
    ])
    const result = indexed ?? fallback
    try {
      void localStorage.length
    } catch {
      if (result.status === 'ok') result.status = 'attention'
    }
    const { usage, quota } = capacity ?? {}
    if (usage !== undefined && Number.isFinite(usage) && usage >= 0) result.usage = usage
    if (quota !== undefined && Number.isFinite(quota) && quota >= 0) {
      result.quota = quota
      if (result.status === 'ok' && (result.usage ?? 0) >= quota * 0.9) result.status = 'attention'
    }
    return result
  } finally {
    clearTimeout(timer)
  }
}
