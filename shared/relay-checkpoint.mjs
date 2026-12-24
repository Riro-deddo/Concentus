import { notices } from './run-messages.mjs'

// A checkpoint carries user-visible text only. Never trust history with routing,
// authorization, system prompts, current usage counters or assignment metadata.
const invalid = '接力存档无效或过大，请从历史记录导出正文。'

function cleanHandoff(value) {
  if (
    !value ||
    ![value.progress, value.next].every((x) => typeof x === 'string' && x.trim() && x.length <= 1000)
  )
    throw Error(invalid)
  return { progress: value.progress, next: value.next }
}

export function validateResume(resume, mode, tokenLimit, count) {
  if (resume === undefined) return
  if (mode !== 'relay' || !tokenLimit || !Array.isArray(resume) || !resume.length || resume.length >= count)
    throw Error(invalid)
  const parts = resume.map((item) => {
    if (typeof item?.text !== 'string') throw Error(invalid)
    if (item.handoff !== undefined) return { text: item.text, handoff: cleanHandoff(item.handoff) }
    return { text: item.text, ...(!item.text && item.limited === true && { limited: true }) }
  })
  if (
    (!parts.some((p) => p.text.trim()) && !parts.every((p) => p.handoff || p.limited)) ||
    new TextEncoder().encode(JSON.stringify(parts)).length > 2 * 1024 * 1024
  )
    throw Error(invalid)
  return parts
}

export function joinedRelay(parts = []) {
  let content = '',
    separator = ''
  for (const { text, handoff } of parts) {
    if (!text) continue
    content += separator + text
    separator = handoff ? '\n\n' : ''
  }
  const progress = parts.map(({ handoff }, i) => ({ step: i + 1, ...(handoff ?? { limited: true }) }))
  return { content, separator, progress }
}

// Releases through 0.13 stored the last handoff as a bilingual system note.
function oldHandoff(note) {
  if (typeof note !== 'string') return
  for (const i of [0, 1]) {
    if (!note.startsWith(notices.progress[i])) continue
    const body = note.slice(notices.progress[i].length)
    const split = body.indexOf(notices.next[i])
    if (split <= 0) continue
    let next = body.slice(split + notices.next[i].length)
    if (next.endsWith(notices.shortHandoff[i])) next = next.slice(0, -notices.shortHandoff[i].length)
    if (next) return { progress: body.slice(0, split), next }
  }
}

export function relayParts(run) {
  if (run.mode !== 'relay' || !run.tokenLimit || run.results.some((r) => r?.final)) return []
  const parts = []
  for (const row of run.results) {
    const exhausted =
      row?.status === 'error' && (row.exhausted === true || notices.exhausted.includes(row.error))
    if (!exhausted && !(row?.status === 'done' && row.continued)) break
    if (typeof row.output !== 'string') break
    let text = row.output
    if (exhausted) {
      // Only the last, exhausted row holds the full draft, including earlier parts.
      const { content, separator } = joinedRelay(parts)
      if (text === content) text = ''
      else if (text.startsWith(content + separator)) text = text.slice((content + separator).length)
      else return []
    }
    const handoff = row.handover ?? oldHandoff(row.note)
    try {
      parts.push({ text, ...(handoff !== undefined && { handoff: cleanHandoff(handoff) }) })
    } catch {
      // A corrupt local note must not reach the preview or cause a partial replay.
      return []
    }
    if (exhausted) break
  }
  if (parts.some((p) => p.text.trim())) return parts
  // A model can spend its entire budget before writing a single character.
  // Only keep an empty step with a handoff or an explicit cutoff notice.
  if (parts.some((p, i) => !p.handoff && !notices.emptyCutoff.includes(run.results[i].note))) return []
  return parts.map(({ handoff }) => (handoff ? { text: '', handoff } : { text: '', limited: true }))
}

export function carriedResults(parts, language) {
  const i = language === 'en' ? 1 : 0
  return parts.map(({ text, handoff }) => ({
    status: 'done',
    output: text,
    continued: true,
    carried: true,
    note: handoff
      ? notices.progress[i] + handoff.progress + notices.next[i] + handoff.next
      : text
        ? notices.cutoff[i]
        : notices.emptyCutoff[i],
    ...(handoff && { handover: handoff }),
  }))
}

// Save only fully completed steps. An interrupted web form or an in-flight
// request must never be submitted again automatically after a reload.
export function relaySnapshot(run) {
  if (run.mode !== 'relay' || !run.tokenLimit || run.demo || run.results.some((r) => r.final)) return
  const end = run.results.findIndex((r) => r.status !== 'done' || !r.continued)
  if (end <= 0 || run.results[end - 1].carried) return
  if (relayParts(run).length !== end) return
  return {
    ...run,
    hiddenFromRecent: true,
    results: run.results.map((r, i) => (i < end ? r : { status: 'stopped' })),
  }
}
