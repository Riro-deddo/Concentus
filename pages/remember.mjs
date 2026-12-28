import { canRemember, createConnection, persistConnection, validateBaseURL } from './api.mjs'
import { cipher, lifetime, recordId, records, scope } from './device.mjs'
export { canRemember }

// Serialize user actions so a slower encryption cannot undo a later disconnect.
let pending = Promise.resolve()
function ordered(action) {
  const next = pending.then(action).catch((error) => {
    throw Error(error?.message === 'unsupported' ? 'unsupported' : 'unavailable')
  })
  pending = next.catch(() => {})
  return next
}

export function remember(connection) {
  return ordered(() => persistConnection(connection))
}
export function forget(baseURL) {
  return ordered(async () => {
    const name = scope()
    const id = await recordId(name, validateBaseURL(baseURL))
    await records(name, 'write', (store) => store.delete(id))
  })
}
export function forgetAll() {
  return ordered(async () => {
    await records(scope(), 'write', (store) => store.clear())
  })
}

// A tab may have saved a fresh authorization while we inspected an old row.
function discard(name, row) {
  return records(name, 'write', (store) => {
    const lookup = store.get(row.id)
    lookup.onsuccess = () => {
      const current = lookup.result
      if (current && current.savedAt === row.savedAt && String(current.iv) === String(row.iv))
        store.delete(row.id)
    }
  })
}

async function openConnection(name, row, lang) {
  const { deviceKey, data, iv, savedAt, id } = row
  if (
    !Number.isSafeInteger(savedAt) ||
    savedAt < 0 ||
    savedAt > Date.now() ||
    !/^[a-f0-9]{64}$/.test(id) ||
    !(data instanceof ArrayBuffer) ||
    data.byteLength > 4096 ||
    !(iv instanceof Uint8Array) ||
    iv.byteLength !== 12 ||
    deviceKey?.extractable !== false ||
    deviceKey.algorithm?.name !== 'AES-GCM' ||
    deviceKey.algorithm?.length !== 256
  )
    throw Error()
  if (Date.now() - savedAt >= lifetime) return
  const bytes = new Uint8Array(await crypto.subtle.decrypt(cipher(name, row), deviceKey, data))
  try {
    const { baseURL, label, token } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (
      !canRemember(baseURL, token) ||
      validateBaseURL(baseURL) !== baseURL ||
      (await recordId(name, baseURL)) !== id ||
      scope() !== name
    )
      throw Error()
    return createConnection({ kind: 'gateway', lang, baseURL, label, key: token })
  } finally {
    bytes.fill(0)
  }
}

// Restoration never invokes refresh or chat. A corrupt row cannot prevent
// restoration of another gateway, and warning callbacks receive no secrets.
export function restore(lang, onWarning) {
  return ordered(async () => {
    const connections = []
    let warning = false
    try {
      const name = scope()
      const rows = await records(name, 'read', (store) => store.getAll())
      for (const row of rows ?? []) {
        try {
          const connection = await openConnection(name, row, lang)
          if (connection) {
            connections.push(connection)
            continue
          }
        } catch {
          warning = true
        }
        await discard(name, row).catch(() => {
          warning = true
        })
      }
    } catch {
      warning = true
    }
    if (warning) {
      try {
        onWarning?.()
      } catch {}
    }
    return connections
  })
}
