import { inspectFields, probePrivacy } from './privacyGate'
import { exportKind } from '../shared/export-kind.mjs'
import { privacyRevision } from './privacySession'
import { scanPrivacy } from '../shared/privacy-review.mjs'

// Keep every request well under the loopback body limit, including escaped
// characters. Session secrets and common markers can straddle a boundary.
const span = 768 * 1024
const overlap = 16384
export async function inspectRetained(text: string, details = false, signal?: AbortSignal) {
  const risks = new Set<string>()
  const revision = privacyRevision()
  for (let start = 0; start < text.length; start += span) {
    signal?.throwIfAborted()
    const chunk = text.slice(Math.max(0, start - overlap), start + span)
    const timer = AbortSignal.timeout(8000)
    const check = await inspectFields([chunk], signal ? AbortSignal.any([timer, signal]) : timer)
    signal?.throwIfAborted()
    if (revision !== privacyRevision()) throw Error('Local privacy settings changed')
    if (check.blocked[0]) risks.add('credential')
    if (details) {
      if (check.identity[0]) risks.add('identity')
      for (const name of scanPrivacy(chunk)) risks.add(name)
    } else if (risks.size) break
  }
  return risks
}
// Named exports and marked Markdown are decoded one slice at a time.
// A renamed JSON file needs full schema recognition before it can be sent
// to the loopback checker. Keep that fallback limited to the current file.
export async function inspectExportFile(file: File, signal: AbortSignal, progress: (bytes: number) => void) {
  if (file.size > 64 * 1024 * 1024) return { skipped: 'size' } as const
  const timeout = () => AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const stamp = privacyRevision()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const risks = new Set<string>()
  const unknown: string[] = []
  let kind = exportKind(file.name, '')
  let state: Awaited<ReturnType<typeof probePrivacy>> | undefined
  let tail = ''
  async function check(part: string) {
    signal.throwIfAborted()
    if (stamp !== privacyRevision()) throw Error()
    state ??= await probePrivacy(timeout())
    const text = tail + part
    const found = await inspectFields([text], timeout(), state)
    if (found.blocked[0]) risks.add('credential')
    if (found.identity[0]) risks.add('identity')
    for (const name of scanPrivacy(text)) risks.add(name)
    tail = text.slice(-overlap)
  }
  for (let start = 0; start < file.size; start += span) {
    signal.throwIfAborted()
    const end = Math.min(start + span, file.size)
    let part: string
    try {
      const bytes = await file.slice(start, end).arrayBuffer()
      part = decoder.decode(bytes, { stream: end < file.size })
    } catch {
      return { skipped: 'read' } as const
    }
    if (!kind && start === 0) {
      kind = exportKind(file.name, part)
      if (!kind && !/^\s*(?:\{|# Concentus · |$)/i.test(part)) return { skipped: 'type' } as const
      // Never treat a truncated JSON prefix as a complete document.
      if (end < file.size && kind !== 'task') kind = undefined
    }
    if (kind) await check(part)
    else unknown.push(part)
    progress(end)
  }
  if (!kind) {
    kind = exportKind(file.name, unknown.join(''))
    if (!kind) return { skipped: 'type' } as const
    for (const part of unknown) await check(part)
  }
  if (state) {
    const after = await probePrivacy(timeout())
    if (stamp !== privacyRevision() || after.routeStamp !== state.routeStamp || after.needed !== state.needed)
      throw Error('Local privacy settings changed')
  }
  return { fileKind: kind, risks: [...risks] }
}
export async function checkExport(values: Iterable<unknown>) {
  const revision = privacyRevision()
  for (const value of values) {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    if ((await inspectRetained(text)).size || privacyRevision() !== revision)
      throw Error('Review locally before exporting')
  }
}
