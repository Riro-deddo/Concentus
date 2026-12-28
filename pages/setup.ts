import type { Draft } from './draft'
import type { Source } from './connections'

// Only saved gateways participate. Keep URLs, model names, credentials and all
// task text out of Web Storage. Resolve the *whole* selection or none of it.
const setupKey = 'concentus.setup.v1:' + location.pathname
export async function hash(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
}
let revision = 0
export function clearSetup() {
  revision++
  try {
    localStorage.removeItem(setupKey)
  } catch {
    /* Web Storage may be disabled. */
  }
}
export async function saveSetup(draft: Draft, sources: Source[]) {
  const { ids, mode, limit, maxTokens, maxCalls, lead, reviewer } = draft
  const generation = ++revision
  if (
    !ids.length ||
    !ids.every((id) =>
      sources.some(
        (s) => s.saved && id.startsWith(s.prefix) && s.conn.models.some((m) => s.prefix + m.id === id),
      ),
    )
  )
    return clearSetup()
  const keys = await Promise.all(ids.map(hash))
  if (generation === revision)
    localStorage.setItem(setupKey, JSON.stringify({ keys, mode, limit, maxTokens, maxCalls, lead, reviewer }))
}
export async function readSetup(sources: Source[]): Promise<Draft | undefined> {
  const raw = localStorage.getItem(setupKey)
  if (!raw || raw.length > 6000) return
  const { keys, mode, limit, maxTokens, maxCalls, lead, reviewer } = JSON.parse(raw)
  const valid = (n: unknown, min: number, max: number) =>
    n === undefined || (typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max)
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    keys.length > 64 ||
    new Set(keys).size !== keys.length ||
    !keys.every((k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)) ||
    !['single', 'auto', 'team', 'compare', 'relay'].includes(mode) ||
    (mode === 'single' && keys.length !== 1) ||
    ![256, 512, 1024, 2048, 4096, 8192, 16384, 32768].includes(limit) ||
    !valid(maxTokens, 256, 16777216) ||
    !valid(maxCalls, 1, 512) ||
    !valid(lead, 0, keys.length - 1) ||
    !valid(reviewer, 0, keys.length - 1)
  )
    return
  const found = new Map<string, string>()
  for (const { conn, prefix, saved } of sources) {
    if (!saved) continue
    for (let i = 0; i < conn.models.length; i += 100) {
      await Promise.all(
        conn.models.slice(i, i + 100).map(async (m) => {
          const id = prefix + m.id
          const key = await hash(id)
          if (keys.includes(key)) found.set(key, id)
        }),
      )
      if (found.size === keys.length)
        return {
          ids: keys.map((k) => found.get(k)!),
          mode,
          limit,
          maxCalls,
          maxTokens,
          lead,
          reviewer,
          prompt: '',
        }
    }
  }
}
