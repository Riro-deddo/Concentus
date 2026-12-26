import { api } from './data'
import { sensitiveText, scanPrivacy } from '../shared/privacy-review.mjs'
import type { Spec, Run, Result } from './data'
import { recordPrivacyEvent } from './privacyEvents'
import { privacyRevision } from './privacySession'
import { t } from './i18n'

// Only the loopback service knows the session's credentials. Never cache these
// decisions across drafts, connections or windows. No match values come back.
export async function probePrivacy(signal?: AbortSignal) {
  const probe = await api('privacy-check', { probe: true }, signal)
  const status = await probe.json()
  if (
    typeof status.routeStamp !== 'string' ||
    !/^[a-f0-9]{64}$/.test(status.routeStamp) ||
    typeof status.needed !== 'boolean'
  )
    throw Error('Local check unavailable')
  return { routeStamp: status.routeStamp as string, needed: status.needed as boolean }
}
export async function inspectFields(
  fields: string[],
  signal?: AbortSignal,
  fileState?: Awaited<ReturnType<typeof probePrivacy>>,
) {
  const blocked = fields.map((text) => sensitiveText(text))
  const identity = fields.map(() => false)
  const pending = fields.flatMap((value, i) => (value && !blocked[i] ? [i] : []))
  if (!pending.length) return { blocked, identity }
  const status = fileState ?? (await probePrivacy(signal))
  if (!status.needed) return { blocked, identity }
  const res = await api('privacy-check', { fields: pending.map((i) => fields[i]) }, signal)
  const result = await res.json()
  const valid = (flags: unknown): flags is boolean[] =>
    Array.isArray(flags) && flags.length === pending.length && flags.every((v) => typeof v === 'boolean')
  if (!valid(result.blocked) || !valid(result.identity) || status.routeStamp !== result.routeStamp)
    throw Error('Invalid or outdated local privacy check')
  pending.forEach((index, i) => {
    blocked[index] = result.blocked[i]
    identity[index] = result.identity[i]
  })
  return { blocked, identity }
}

export async function blockedFields(fields: string[], signal?: AbortSignal) {
  return (await inspectFields(fields, signal)).blocked
}

export async function safeToStore(text: string) {
  try {
    return !(await blockedFields([text], AbortSignal.timeout(8000)))[0]
  } catch {
    return false
  }
}

// Never carry a partially redacted result forward. A task may repeat an answer
// in assignments, a review trace, handoff notes or new metadata added later.
// Reject the entire text-bearing row, retaining only validated accounting fields.
function withheld(row: Result): Result {
  // A service can shut down before the renderer has saved the final
  // interruption. Drop an unchecked error message entirely. An empty
  // interrupted slot is retryable, never a source of reusable work.
  const diagnosticOnly =
    !row.privacyRemoved &&
    (row.status === 'error' || row.status === 'stopped') &&
    Object.entries(row).every(
      ([key, value]) =>
        key === 'status' ||
        key === 'error' ||
        value == null ||
        typeof value === 'number' ||
        typeof value === 'boolean',
    )
  const saved: Result = diagnosticOnly
    ? { status: 'stopped' }
    : {
        status: 'error',
        privacyRemoved: true,
        error: t(
          '[隐私检查未通过，未保存原文]',
          '[Privacy check incomplete or sensitive. Original not saved.]',
        ),
      }
  for (const key of [
    'elapsedMs',
    'inputTokens',
    'outputTokens',
    'effectiveTokenLimit',
    'reportedUsd',
    'estimatedUsd',
  ] as const) {
    const value = row[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) saved[key] = value
  }
  for (const key of ['attempted', 'carried', 'limitApplied'] as const)
    if (typeof row[key] === 'boolean') saved[key] = row[key]
  return saved
}

export function guardReplies() {
  const checked = new Map<number, { json?: string; saved: Result; revision: string }>()
  return async (snapshot: Run): Promise<Run> => {
    const revision = privacyRevision()
    const results = snapshot.results.slice()
    const pending: { index: number; json: string }[] = []
    for (const [index, row] of snapshot.results.entries()) {
      const last = checked.get(index)
      // A withheld step stays withheld for this run, even after a session
      // change. Never keep its original bytes in the decision cache.
      if (row.privacyRemoved || last?.saved.privacyRemoved) {
        results[index] = withheld({ ...row, privacyRemoved: true })
        continue
      }
      // Rows without text consist entirely of trusted state and accounting.
      if (
        !Object.entries(row).some(
          ([k, v]) => k !== 'status' && (typeof v === 'string' || (v !== null && typeof v === 'object')),
        )
      )
        continue
      const json = JSON.stringify(row)
      if (last?.json === json && last.revision === revision) results[index] = last.saved
      else pending.push({ index, json })
    }
    for (const { index, json } of pending) {
      const row = snapshot.results[index]
      if (!(await safeToStore(json)) || revision !== privacyRevision()) {
        results[index] = withheld(row)
        recordPrivacyEvent('notSaved')
      }
      // Only this active task knows the exact result version checked above.
      checked.set(index, {
        json: results[index] === row ? json : undefined,
        saved: results[index],
        revision,
      })
    }
    if (revision !== privacyRevision())
      for (const [index] of checked) {
        if (!results[index]) continue
        results[index] = withheld(results[index])
        checked.set(index, { saved: results[index], revision })
      }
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
    prompt: blocked.has(spec.prompt) ? marker : clean(spec.thread?.question ?? spec.prompt),
    steps: spec.steps.map((s, i) => {
      const { material, ...step } = s
      // The attachment precedes routed history. A new copy must never carry
      // the appended conversation, even when that conversation looked safe.
      const size = spec.thread?.attachmentLengths?.[i]
      const input = spec.thread?.isolated
        ? Number.isSafeInteger(size) && size! > 0
          ? material?.slice(0, size)
          : undefined
        : material
      return {
        ...step,
        ...(input && { material: material && blocked.has(material) ? marker : clean(input) }),
        ...(s.instruction && { instruction: clean(s.instruction) }),
      }
    }),
  }
  if (spec.sharedMaterial) copy.sharedMaterial = clean(spec.sharedMaterial)
  // An edited prompt is a fresh source. No unredacted display copy of earlier
  // turns may silently reappear in the history or a subsequent follow-up.
  delete copy.thread
  return copy
}
