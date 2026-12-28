// Browser storage for optional personal gateway connections only. Each row
// holds its own non-exportable CryptoKey and sealed payload. This is NOT an
// isolation boundary against other scripts with access to the same origin.
const table = 'gateways'
const encoder = new TextEncoder()
export const lifetime = 30 * 24 * 60 * 60 * 1000

export function scope() {
  const url = new URL(window.location.href)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw Error()
  return 'concentus:pages:gateways:v1:' + url.origin + url.pathname
}
export async function recordId(name, baseURL) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([name, baseURL])))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}
export function cipher(name, { id, savedAt, iv }) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify([name, id, savedAt])) }
}

// Resolve only after the transaction commits. Never create a database for a
// first visit, a forget action or a user who never opted in.
export function records(name, mode, action, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const open = indexedDB.open(name, 1)
    let tx,
      result,
      missing = false,
      finished = false
    const finish = (ok) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      if (ok) resolve(result)
      else reject(Error('unavailable'))
    }
    const cancel = () => {
      try {
        tx?.abort()
      } catch {}
      finish(false)
    }
    const timeout = setTimeout(cancel, 5000)
    signal?.addEventListener('abort', cancel, { once: true })
    open.onblocked = cancel
    open.onupgradeneeded = () => {
      if (finished || mode !== 'create') {
        missing = true
        open.transaction.abort()
      } else open.result.createObjectStore(table, { keyPath: 'id' })
    }
    open.onerror = (event) => {
      event.preventDefault()
      finish(missing)
    }
    open.onsuccess = () => {
      const db = open.result
      try {
        if (finished) return
        tx = db.transaction(table, mode === 'read' ? 'readonly' : 'readwrite')
        tx.onabort = () => finish(false)
        tx.oncomplete = () => finish(true)
        const request = action(tx.objectStore(table))
        if (request)
          request.onsuccess = () => {
            result = request.result
          }
      } catch {
        cancel()
      } finally {
        db.close()
      }
    }
  })
}
