import { scanPrivacy } from '../shared/privacy-review.mjs'
import { containsConnectionKey } from './api.mjs'

// No API credentials, endpoints, callback data, drafts or generated prompts
// are part of either schema. Never spread a live model, job or turn here.
export const libraryKey = 'concentus:pages:library:v1'
const encoder = new TextEncoder()
const maxBytes = 2 * 1024 * 1024
const maxEntries = 100
const manual = new Set(['deepseekWeb', 'moonshotWeb', 'doubaoWeb'])
const modes = new Set(['single', 'compare', 'team', 'relay', 'auto'])
const stages = new Set(['answer', 'lead', 'member', 'review', 'relay'])
const fail = (code) => {
  throw new Error(code)
}

function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('invalid')
  return value
}
function text(value, max) {
  if (typeof value !== 'string' || value.includes('\0') || !value.trim()) fail('invalid')
  if (value.length > max) fail('size')
  if (
    containsConnectionKey(value) ||
    scanPrivacy(value).some((flag) => ['credential', 'path', 'network'].includes(flag)) ||
    /\b(?:authorization|code_verifier|access_token|refresh_token|api[_ -]?key|client_secret|password|cookie)\b["']?\s*[:=]\s*\S/i.test(
      value,
    ) ||
    /https?:\/\/[^\s"'<>]+(?:\/(?:v1\/)?(?:chat\/completions|responses)(?:[/?#]|$)|[?&](?:code|key|auth|token|signature)=)/i.test(
      value,
    )
  )
    fail('private')
  return value
}

function savedSetup(source) {
  if (!source || !modes.has(source.mode) || !Array.isArray(source.ids)) fail('invalid')
  const count = integer(source.ids.length, 1, 64)
  if (
    (source.mode === 'single' && count !== 1) ||
    (count < 2 && source.mode !== 'single' && source.mode !== 'auto')
  )
    fail('invalid')
  const ids = source.ids.map((id) => {
    text(id, 512)
    if (!manual.has(id) && (!/^api:[a-f0-9]{16}:[\w.+@~:/-]+$/i.test(id) || id.includes('//')))
      fail('private')
    return id
  })
  if (new Set(ids).size !== count) fail('invalid')
  const result = { mode: source.mode, ids, limit: integer(source.limit, 256, 32768) }
  for (const role of ['lead', 'reviewer'])
    if (source[role] !== undefined) result[role] = integer(source[role], 0, count - 1)
  if (source.maxCalls !== undefined) result.maxCalls = integer(source.maxCalls, 1, 512)
  if (source.maxTokens !== undefined) result.maxTokens = integer(source.maxTokens, 1, 16777216)
  return result
}

function history(job) {
  const setup = savedSetup(job)
  setup.prompt = text(job.prompt, 12000)
  if (!['zh', 'en'].includes(job.lang) || !Array.isArray(job.turns) || job.turns.length > 512) fail('invalid')
  const turns = job.turns.map((turn) => {
    if (!turn || !setup.ids.includes(turn.id) || !stages.has(turn.stage) || turn.submit) fail('invalid')
    return {
      index: integer(turn.index, 0, 511),
      id: turn.id,
      stage: turn.stage,
      reply: text(turn.reply, 64000),
    }
  })
  if (!turns.length && !job.final) fail('invalid')
  const result = { setup, kind: 'history', lang: job.lang, turns }
  if (job.final) result.final = text(job.final, maxBytes)
  return result
}

function restore(value) {
  if (!Array.isArray(value) || value.length > maxEntries) fail('invalid')
  return value.map((item) => {
    const id = text(item.id, 36)
    if (!/^[\da-f-]{36}$/.test(id)) fail('invalid')
    const time = integer(item.time, 0, 8640000000000000)
    if (item.kind === 'preset')
      return { id, time, kind: 'preset', name: text(item.name, 60), setup: savedSetup(item.setup) }
    if (item.kind !== 'history') fail('invalid')
    return { id, time, ...history({ ...item.setup, lang: item.lang, turns: item.turns, final: item.final }) }
  })
}

// One versioned envelope per browser. The KDF parameters are part of this
// version, never controlled by a stored record. Each write gets a fresh IV.
function encode(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(s)
}
function decode(s) {
  return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0))
}
async function derive(password, salt) {
  const imported = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt },
    imported,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
const parameters = (iv) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode(libraryKey) })
async function seal(entries, key, salt) {
  const data = encoder.encode(JSON.stringify(entries))
  if (data.length > maxBytes || entries.length > maxEntries) fail('size')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt(parameters(iv), key, data)
  return ['1', encode(salt), encode(iv), encode(new Uint8Array(sealed))].join('.')
}

export function readLibrary() {
  try {
    return localStorage.getItem(libraryKey)
  } catch {
    fail('storage')
  }
}

// The encryption step can overlap another tab's change. Compare the exact
// envelope again under a browser lock and never overwrite an unseen revision.
async function commit(before, next, active = () => true) {
  if (!globalThis.navigator?.locks?.request) fail('storage')
  try {
    await navigator.locks.request(libraryKey, () => {
      if (!active()) fail('locked')
      if (readLibrary() !== before) fail('stale')
      if (next === null) localStorage.removeItem(libraryKey)
      else localStorage.setItem(libraryKey, next)
    })
  } catch (error) {
    if (error.message === 'stale' || error.message === 'locked') throw error
    fail(error.name === 'QuotaExceededError' ? 'quota' : 'storage')
  }
}
export async function resetLibrary(snapshot) {
  if (typeof snapshot !== 'string') fail('invalid')
  await commit(snapshot, null)
}

export async function unlockLibrary(password, snapshot) {
  if (typeof password !== 'string' || password.trim().length < 12 || password.length > 512) fail('password')
  if (!globalThis.crypto?.subtle) fail('storage')
  let salt,
    key,
    entries = []
  if (snapshot === null) {
    salt = crypto.getRandomValues(new Uint8Array(16))
    key = await derive(password, salt)
    const fresh = await seal(entries, key, salt)
    await commit(null, fresh)
    snapshot = fresh
  } else {
    try {
      if (typeof snapshot !== 'string' || snapshot.length > maxBytes * 1.4) fail('invalid')
      const parts = snapshot.split('.', 5)
      if (parts.length !== 4 || parts[0] !== '1' || parts[1].length !== 24 || parts[2].length !== 16)
        fail('invalid')
      salt = decode(parts[1])
      const iv = decode(parts[2])
      if (salt.length !== 16 || iv.length !== 12) fail('invalid')
      key = await derive(password, salt)
      const data = await crypto.subtle.decrypt(parameters(iv), key, decode(parts[3]))
      if (data.byteLength > maxBytes) fail('invalid')
      entries = restore(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)))
    } catch {
      fail('unlock')
    }
    if (readLibrary() !== snapshot) fail('stale')
  }
  password = ''
  // Serialize simultaneous completions. A rejected write changes neither the
  // in-memory list nor the encrypted copy and does not poison the next save.
  let tail = Promise.resolve()
  function change(transform) {
    const task = tail.then(async () => {
      if (!key) fail('locked')
      const records = transform(entries)
      const fresh = await seal(records, key, salt)
      await commit(snapshot, fresh, () => !!key)
      if (!key) fail('locked')
      snapshot = fresh
      entries = records
    })
    tail = task.catch(() => {})
    return task
  }
  function add(item) {
    return change((all) => {
      // Re-saving the same completed task after auto-save must not create
      // another copy, and saved presets never contain an unsent draft.
      const previous = all.filter((entry) =>
        item.kind === 'preset'
          ? entry.kind !== 'preset' || entry.name !== item.name
          : entry.kind !== 'history' ||
            entry.final !== item.final ||
            entry.setup.prompt !== item.setup.prompt ||
            JSON.stringify(entry.setup) !== JSON.stringify(item.setup) ||
            entry.lang !== item.lang ||
            JSON.stringify(entry.turns) !== JSON.stringify(item.turns),
      )
      return [{ id: crypto.randomUUID(), time: Date.now(), ...item }, ...previous]
    })
  }
  return {
    get entries() {
      return entries
    },
    async savePreset(name, setup) {
      return add({ kind: 'preset', name: text(name, 60).trim(), setup: savedSetup(setup) })
    },
    async saveTask(job) {
      if (job?.status !== 'done') fail('invalid')
      return add(history(job))
    },
    remove(id) {
      return change((all) => all.filter((item) => item.id !== id))
    },
    clear(kind) {
      return change((all) => all.filter((item) => item.kind !== kind))
    },
    lock() {
      key = undefined
      entries = []
      snapshot = null
    },
  }
}
