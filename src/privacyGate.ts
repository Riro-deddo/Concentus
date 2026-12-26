import { api } from './data'
import { sensitiveText, scanPrivacy } from '../shared/privacy-review.mjs'
import type { Spec, Run, Result } from './data'
import { recordPrivacyEvent } from './privacyEvents'
import { t } from './i18n'

// Only the loopback service knows the session's credentials. Never cache these
// decisions across drafts, connections or windows. No match values come back.
export async function blockedFields(fields: string[], signal?: AbortSignal) {
  const local = fields.map((text) => sensitiveText(text))
  const pending = fields.flatMap((v, i) => (v && !local[i] ? [i] : []))
  if (!pending.length) return local
  // With no session values to compare, even the loopback service should not
  // receive drafts, rejected answers or the user's unselected model pool.
  const probe = await api('privacy-check', { probe: true }, signal)
  const { needed } = await probe.json()
  if (needed === false) return local
  if (needed !== true) throw Error('Invalid local privacy state')
  const res = await api('privacy-check', { fields: pending.map((i) => fields[i]) }, signal)
  const { blocked } = await res.json()
  if (
    !Array.isArray(blocked) ||
    blocked.length !== pending.length ||
    blocked.some((v) => typeof v !== 'boolean')
  )
    throw Error('Invalid local privacy check')
  pending.forEach((idx, i) => {
    local[idx] = blocked[i]
  })
  return local
}

export async function safeToStore(text: string) {
  try {
    return !(await blockedFields([text], AbortSignal.timeout(8000)))[0]
  } catch {
    return false
  }
}

// Check completed replies once per changed row, keeping stream fragments and
// private replies out of both the primary storage and the compatibility copy.
export function guardReplies() {
  const checked = new Map<number, { source: Result; saved: Result }>()
  return async (snapshot: Run): Promise<Run> => {
    const results = await Promise.all(
      snapshot.results.map(async (row, index) => {
        if (!row.output && !row.error) return row
        const last = checked.get(index)
        if (last && last.source.output === row.output && last.source.error === row.error)
          return last.source === last.saved
            ? row
            : { ...row, output: last.saved.output, error: last.saved.error }
        let saved = row
        if (!(await safeToStore(JSON.stringify(row)))) {
          const text = t(
            '[隐私检查未通过，未保存原文]',
            '[Privacy check incomplete or sensitive. Original not saved.]',
          )
          saved = { ...row, ...(row.output && { output: text }), ...(row.error && { error: text }) }
          recordPrivacyEvent('notSaved')
        }
        checked.set(index, { source: row, saved })
        return saved
      }),
    )
    return { ...snapshot, results }
  }
}

export function blockMessage() {
  return t(
    '已在本机拦截。请移除凭据或重新检查本地服务，任务未发送。',
    'Blocked locally. Remove credentials or check the local service. Nothing was sent.',
  )
}

// Remove whole credential-bearing fields. Replacing a substring in a multi-line
// key or an escaped attachment would risk retaining the rest of its value.
export function sanitizedCopy(spec: Spec, blocked: ReadonlySet<string>) {
  const marker = t('[已移除]', '[Removed]')
  function clean(value: string) {
    if (blocked.has(value) || sensitiveText(value)) return marker
    return value
      .split(/\r?\n/)
      .map((line) => (scanPrivacy(line).length ? marker : line))
      .join('\n')
  }
  const copy = {
    ...spec,
    prompt: clean(spec.prompt),
    steps: spec.steps.map((s) => ({
      ...s,
      ...(s.material && { material: clean(s.material) }),
      ...(s.instruction && { instruction: clean(s.instruction) }),
    })),
  }
  if (spec.sharedMaterial) copy.sharedMaterial = clean(spec.sharedMaterial)
  // An edited prompt is a fresh source. No unredacted display copy of earlier
  // turns may silently reappear in the history or a subsequent follow-up.
  delete copy.thread
  return copy
}
