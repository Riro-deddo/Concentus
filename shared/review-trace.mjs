import { blindContext, discussionContext, excerpt } from './discussion-context.mjs'
import { translator } from './language.mjs'
import { matchesSource, statementPosition } from './passages.mjs'

// The reviewer may append a separate, optional envelope. It cannot supply
// a participant identity, a link, a vote, or a successful verification status.
const open = '<concentus-review>'
const close = '</concentus-review>'

export function reviewInstructions(prompt, t, independent = false) {
  if (prompt.includes(open)) return ''
  if (independent)
    return t(
      '完整答复后另起最后一行附上可分离的公开审阅记录。格式为 <concentus-review>[{"kind":"dispute","reason":"关键分歧或调整原因","quote":"触发检验的发言原文","counter":"另一方的相反主张","before":"此前的主张","after":"修订后的主张","basis":"发言者逐字引用的附件正文"}]</concentus-review>。优先记录每轮影响结论的修正和仍未解决的分歧，最多 12 项。kind 用 adopt（采纳）、dispute（分歧）、open（待核实）。reason 最多 240 字。quote、counter、before、basis 均须逐字摘自可见发言，每段 6 到 180 字，basis 至少 12 字。after 须逐字摘自后续发言或最终答复。只有确认存在具体修订时才同时写 before 和 after。仅 kind、quote、reason 必填。无可靠引用时省略，不编造测试、来源、修正或共识。',
      'After the complete answer append a detachable public review on a new final line. Use <concentus-review>[{"kind":"dispute","reason":"why the conclusion changed","quote":"passage that prompted review","counter":"opposing statement","before":"prior claim","after":"revised claim","basis":"attachment passage quoted by the speaker"}]</concentus-review>. Prioritize material changes from each round and unresolved disputes, up to 12 entries. Use adopt, dispute or open (unverified). Limit reason to 240 characters. Copy quote, counter, before and basis verbatim from visible contributions, 6–180 characters each, at least 12 for basis. Copy after exactly from a subsequent contribution or the final answer. Pair before and after only for actual changes. Only kind, quote and reason are required. Omit unsupported entries. Never invent tests, sources, corrections or consensus.',
    )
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

function passage(value, min = 6) {
  return typeof value === 'string' && value.length <= 180 && value.trim().length >= min
}

// Keep only literal text from the packet. Position, identity, support counts
// and test outcomes are never supplied by the reviewer.
function readEntry(item, contains, finalText) {
  if (!valid(item) || !contains(item.quote)) return
  const { kind, quote, reason, counter, before, after, basis } = item
  const result = { kind, quote, reason: reason.trim() }
  if (passage(counter) && quote !== counter && contains(counter)) result.counter = counter
  if (passage(basis, 12) && contains(basis)) result.basis = basis
  if (
    passage(before) &&
    passage(after) &&
    before.trim() !== after.trim() &&
    contains(before) &&
    (contains(after) || statementPosition(finalText, after) >= 0)
  )
    Object.assign(result, { before, after })
  return result
}

// Legacy records allow a unique attribution only. In independent mode
// retain matching first answers even if multiple people used the same text.
export function reviewResult(text, prompt, excerpts, independent = false) {
  const body = text.trimEnd()
  // Some reviewers pretty-print the JSON. Only detach a marker at the start
  // of its own line, never an inline example or text before a later paragraph.
  const marker = independent ? body.lastIndexOf(open) : body.length
  const at = body.lastIndexOf('\n', marker)
  const line = body.slice(at + 1).trimStart()
  if (!line.startsWith(open) || prompt.includes(open)) return { output: text }
  const raw = line.slice(open.length).trim()
  if (!raw.startsWith('[') || (raw.includes(close) && !raw.endsWith(close))) return { output: text }
  const output = at < 0 ? '' : body.slice(0, at).replace(/\r$/, '')
  if (raw.length > 16000 || !raw.endsWith(close)) return { output }
  try {
    const items = JSON.parse(raw.slice(0, -close.length))
    if (!Array.isArray(items) || items.length > (independent ? 12 : 5)) return { output }
    const contains = (value) => excerpts.some((s) => typeof s === 'string' && s.includes(value))
    const trace = independent
      ? items.map((item) => readEntry(item, contains, output)).filter(Boolean)
      : items.filter(
          (entry) =>
            valid(entry) &&
            excerpts.filter((s) => typeof s === 'string' && statementPosition(s, entry.quote) >= 0).length ===
              1,
        )
    if (trace.length) return { output, trace }
  } catch {
    /* Malformed reviewer notes must never break a usable answer. */
  }
  return { output }
}

// Reconstruct the same clipped text on replay. A matching passage outside
// the visible excerpt must not count as an additional supporting source.
export function visibleSources(rows, spec, replay = true) {
  const { team, steps, language } = spec
  const count = steps.length
  const t = translator(language)
  const first = rows[0]
  if (first?.status !== 'done' || !count || !team || rows.length !== count * (team.rounds + 1) + 2) return []
  let cap, checkpointCap
  if (team.blind && typeof first.output === 'string') {
    cap = blindContext(first.output, count, t).cap
  } else if (
    Array.isArray(first.tasks) &&
    first.tasks.length === count &&
    first.tasks.every((task) => typeof task === 'string' && task.length <= 1000 && task.trim())
  ) {
    cap = discussionContext(first.tasks, team, t).cap
    if (replay && team.live && Number.isSafeInteger(spec.limits?.calls)) {
      // The engine already narrowed its budget before dispatch. Local history
      // retains the requested policy. Account for quiet carried slots and the
      // local Auto opening exactly once, just as discussionLimit does.
      const local = team.auto ? 1 : 0
      const prior = rows.filter((row, i) => i >= local && row?.carried).length
      const callBudget = Math.min(team.callBudget ?? Infinity, local + prior + spec.limits.calls)
      if (callBudget < count + 2) return []
      checkpointCap = cap
      cap = discussionContext(first.tasks, { ...team, callBudget }, t).cap
    }
  }
  if (!Number.isSafeInteger(cap) || cap <= 0) return []
  const visible = [],
    positions = new Set()
  for (let i = 1; i < rows.length - 1; i++) {
    const row = rows[i]
    if (row?.status !== 'done' || row.final || typeof row.output !== 'string' || !row.output.trim()) continue
    if (team.live) {
      if (!Number.isSafeInteger(row.sequence) || row.sequence < 1 || positions.has(row.sequence)) return []
      positions.add(row.sequence)
    }
    // A large checkpoint transmitted a shorter excerpt before the new task
    // limit was applied. The UI restores the local original for reading only.
    const limit = row.carried && row.compacted && checkpointCap ? Math.min(checkpointCap, cap) : cap
    visible.push({ index: i, text: excerpt(row.output, limit, t) })
  }
  if (team.live) {
    // Duplicates, gaps or a reply preceding a draft would make the displayed
    // chronology false. Do not reconstruct a timeline from such a backup.
    const drafts = visible.filter((s) => s.index <= count).length
    if (visible.some((s) => rows[s.index].sequence > (s.index <= count ? drafts : visible.length))) return []
  }
  return visible
}

export function verifiedTrace(trace, rows, assign = false, independent = false, spec) {
  if (!Array.isArray(trace) || trace.length > (independent ? 12 : 5)) return []
  const accepted = []
  if (independent) {
    if (!spec?.team || !spec?.steps?.length) return []
    const sources = visibleSources(rows, spec, !assign)
    const contains = (text) =>
      sources.some((source) => source.text.includes(text) && rows[source.index].output.includes(text))
    for (const item of trace) {
      const entry = readEntry(item, contains, rows.at(-1)?.output ?? '')
      if (!entry) continue
      const index = sources.find((s) => matchesSource(s, rows, entry.quote, entry.counter))?.index
      if (index === undefined) continue
      if (!assign && item.index !== index) {
        // Older histories stored the first substring hit. Only accept that
        // exact legacy anchor, and always replace it with the validated one.
        const old = sources.find(
          (s) => s.text.includes(entry.quote) && rows[s.index].output.includes(entry.quote),
        )
        if (!old || item.index !== old.index) continue
      }
      if (
        accepted.some(
          (other) =>
            other.kind === entry.kind &&
            other.quote === entry.quote &&
            other.counter === entry.counter &&
            other.basis === entry.basis &&
            other.before === entry.before &&
            other.after === entry.after,
        )
      )
        continue
      accepted.push({ ...entry, index })
    }
    return accepted
  }
  for (const item of trace) {
    if (!valid(item)) continue
    const { quote, kind, reason } = item
    if (accepted.some((entry) => entry.quote === quote)) continue
    let index
    for (let i = 1; i < rows.length - 1; i++) {
      const row = rows[i]
      if (
        row?.status !== 'done' ||
        typeof row.output !== 'string' ||
        statementPosition(row.output, quote) < 0
      )
        continue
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
