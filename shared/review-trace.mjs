// The reviewer may append a separate, optional envelope. It cannot supply
// a participant identity, a link, a vote, or a successful verification status.
const open = '<concentus-review>'
const close = '</concentus-review>'

export function reviewInstructions(prompt, t) {
  if (prompt.includes(open)) return ''
  return t(
    '在完整答复之后另起最后一行附上独立的审阅记录，系统会将它与答复分离。格式为 <concentus-review>[{"kind":"adopt","reason":"采纳的具体原因","quote":"逐字原文"}]</concentus-review>。最多 5 项。kind 可选 adopt（采纳）、dispute（分歧）、open（待核实）。每项引用一份发言中连续且独有的 6–180 字。reason 不超过 240 字。不要声称运行了测试。无可靠引文就省略记录。',
    'After the complete answer add a separate last line for the app to detach: <concentus-review>[{"kind":"adopt","reason":"why this matters","quote":"exact passage"}]</concentus-review>. Up to 5 entries. Use adopt, dispute or open (unverified). Quote 6–180 unique consecutive characters verbatim from one contribution per entry. Limit each reason to 240 characters. Never claim you ran tests. Omit the record if no reliable quotes exist.',
  )
}

// Withhold a marker even across streaming chunks. The final event always
// replaces this preview, including any trailing newline held in the buffer.
export function answerPreview(send) {
  let tail = '',
    ended = false,
    first = true
  return (chunk) => {
    if (ended) return
    const text = tail + chunk
    const at = (first ? /^[ \t]*<concentus-review>/ : null)?.test(text)
      ? 0
      : text.search(/\r?\n[ \t]*<concentus-review>/)
    if (at >= 0) {
      ended = true
      const body = text.slice(0, at).replace(/\r$/, '')
      if (body) send(body)
      return
    }
    const start = text.lastIndexOf('\n')
    const suffix = text.slice(start + 1)
    let cut =
      (start >= 0 || first) && suffix.length < 64 && open.startsWith(suffix.trimStart())
        ? Math.max(0, start)
        : text.length
    if (cut && text[cut - 1] === '\r') cut--
    tail = text.slice(cut)
    if (cut) {
      first = false
      send(text.slice(0, cut))
    }
  }
}

function valid(entry) {
  return (
    entry &&
    ['adopt', 'dispute', 'open'].includes(entry.kind) &&
    typeof entry.reason === 'string' &&
    entry.reason.length <= 240 &&
    entry.reason.trim() &&
    typeof entry.quote === 'string' &&
    entry.quote.length <= 180 &&
    entry.quote.trim().length >= 6
  )
}

// Only text present in what the reviewer was sent can support a decision.
// Repeated quotes cannot unambiguously identify a source.
export function reviewResult(text, prompt, excerpts) {
  const body = text.trimEnd()
  const at = body.lastIndexOf('\n')
  const line = body.slice(at + 1).trimStart()
  if (!line.startsWith(open) || prompt.includes(open)) return { output: text }
  const raw = line.slice(open.length).trim()
  if (!raw.startsWith('[') || (raw.includes(close) && !raw.endsWith(close))) return { output: text }
  const output = at < 0 ? '' : body.slice(0, at).replace(/\r$/, '')
  if (raw.length > 16000 || !raw.endsWith(close)) return { output }
  try {
    const items = JSON.parse(raw.slice(0, -close.length))
    if (!Array.isArray(items) || items.length > 5) return { output }
    const trace = items.filter(
      (entry) =>
        valid(entry) && excerpts.filter((s) => typeof s === 'string' && s.includes(entry.quote)).length === 1,
    )
    if (trace.length) return { output, trace }
  } catch {
    /* Malformed reviewer notes must never break a usable answer. */
  }
  return { output }
}

export function verifiedTrace(trace, rows, assign = false) {
  if (!Array.isArray(trace) || trace.length > 5) return []
  const accepted = []
  for (const item of trace) {
    if (!valid(item)) continue
    const { quote, kind, reason } = item
    if (accepted.some((entry) => entry.quote === quote)) continue
    let index
    for (let i = 1; i < rows.length - 1; i++) {
      const row = rows[i]
      if (row?.status !== 'done' || typeof row.output !== 'string' || !row.output.includes(quote)) continue
      if (index !== undefined || row.output.indexOf(quote) !== row.output.lastIndexOf(quote)) {
        index = undefined
        break
      }
      index = i
    }
    if (index !== undefined && (assign || item.index === index))
      accepted.push({ kind, reason: reason.trim(), quote, index })
  }
  return accepted
}
