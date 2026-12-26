import { inspectFields } from './privacyGate'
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
export async function checkExport(values: Iterable<unknown>) {
  const revision = privacyRevision()
  for (const value of values) {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    if ((await inspectRetained(text)).size || privacyRevision() !== revision)
      throw Error('Review locally before exporting')
  }
}
