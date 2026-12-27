import { validMaterials } from './materials.mjs'
import { statementPosition } from './passages.mjs'

function issueText(line) {
  return line
    .trim()
    .replace(/^(?:[-+*•]|\d+[.)、])\s+/u, '')
    .replace(/\*\*|__/gu, '')
    .trim()
}

export function emptyIssue(line) {
  // Only discard an entire empty declaration. “暂无依据…” and “None of
  // the sources…” remain concerns, even when preceded by the same label.
  return /^(?:未决(?:问题|事项)?\s*[:：]\s*(?:暂时?|目前)?(?:无|没有)(?:未决(?:问题|事项)?)?|(?:暂时?|目前)?(?:无|没有)未决(?:问题|事项)|(?:open issues?\s*[:：]\s*)?(?:i have |there are )?no (?:open|unresolved) (?:issues?|questions?)|open issues?\s*[:：]\s*(?:none|n\/a))\s*[。.!！]?$/iu.test(
    issueText(line),
  )
}

// A filename, URL or repeated opinion cannot establish independent support.
// Match only the quoted body of a supplied document. Retain a local number,
// never the private filename or any text the speaker did not already publish.
export function materialsFor(run) {
  const bodies = new Map()
  const matched = new Map()
  const passages = new Set()
  const promptIds = new Set()
  const { materialEnds } = run
  let unknownSources = false
  const header = /^\[[^\[\]\r\n]{0,128}\]\n/u
  function unverified() {
    unknownSources = true
    return []
  }
  function parse(input, slot) {
    if (!input) return []
    const parts = []
    if (materialEnds === undefined) {
      // Older runs don't distinguish an attachment separator from a
      // bracketed section heading. Never guess multiple origins.
      if (/\n\n\[[^\[\]\r\n]{0,128}\]\n/u.test(input)) return unverified()
      parts.push(input)
    } else {
      if (!Array.isArray(materialEnds) || materialEnds.length !== run.steps.length + 1) return unverified()
      const ends = materialEnds[slot]
      if (!Array.isArray(ends) || ends.at(-1) !== input.length) return unverified()
      let start = 0
      for (const end of ends) {
        if (!Number.isSafeInteger(end) || end <= start || end > input.length) return unverified()
        if (start && input.slice(start - 2, start) !== '\n\n') return unverified()
        const part = input.slice(start, end)
        if (!header.test(part) || !part.replace(header, '').trim()) return unverified()
        parts.push(part)
        start = end + 2
      }
    }
    return parts.map((part) => document(part.replace(header, '').trim()))
  }
  function document(body) {
    const key = body.replace(/\s+/gu, ' ')
    if (!bodies.has(key)) bodies.set(key, bodies.size + 1)
    return { id: bodies.get(key), body }
  }
  const valid = validMaterials(run)
  const common = valid ? parse(run.sharedMaterial, 0) : []
  const privateInputs = run.steps.map((step, i) => (valid ? parse(step.material, i + 1) : []))
  // Only explicitly labelled, single-line passages are input material.
  // All such lines share one origin. Never use the entire task as a source.
  let inline
  if (valid && typeof run.prompt === 'string' && run.prompt.length <= 12000) {
    const lines = []
    for (const { line } of reportLines(run.prompt)) {
      const body = line.match(
        /^(?:参考资料|题内资料|给定材料|资料|材料|原文|(?:reference )?material|source text|passage)\s*[:：]\s*(.+)$/iu,
      )?.[1]
      if (body) lines.push(body)
    }
    if (lines.length) {
      inline = document(lines.join('\n'))
      common.push(inline)
    }
  }
  return {
    match(text, speaker) {
      if (
        typeof text !== 'string' ||
        text.length > 180 ||
        text.trim().length < 12 ||
        /^(?:\[[^\]]*\]\()?(?:[\w+.-]+:\/\/|(?:[\w-]+\.)+[a-z]{2,}\b)\S+$/iu.test(text.trim()) ||
        text.replace(/(?:[\w+.-]+:\/\/|www\.)\S+/giu, '').replace(/[^\p{L}\p{N}]/gu, '').length < 6
      )
        return
      const found = new Set()
      for (const doc of [...common, ...privateInputs[speaker]]) {
        if (statementPosition(doc.body, text) >= 0) found.add(doc.id)
      }
      // A common snippet across several documents has no unique provenance.
      if (found.size !== 1) return
      const id = found.values().next().value
      if (!matched.has(id)) matched.set(id, matched.size + 1)
      if (id === inline?.id) promptIds.add(matched.get(id))
      passages.add(text)
      return matched.get(id)
    },
    counts() {
      return { sources: matched.size, passages: passages.size, unknownSources, promptIds: [...promptIds] }
    },
  }
}

function stripQuotes(text) {
  for (const [left, right] of [
    ['“', '”'],
    ['「', '」'],
    ['"', '"'],
    ["'", "'"],
  ])
    if (text.startsWith(left) && text.endsWith(right)) return text.slice(1, -1).trim()
  return text
}

// Keep annotation text verbatim. Strip decoration only from the list marker
// and heading, so names like order__id in quoted passages are preserved.
export function* reportLines(text) {
  let fence = ''
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim().replace(/^(?:[-+*•]|\d+[.)、])\s+/u, '')
    const marker = line.match(/^(\x60{3,}|~{3,})/u)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence) && marker === line) fence = ''
    }
    if (!line || marker || fence || line.startsWith('>')) {
      yield { raw, line: '' }
      continue
    }
    const label = line
      .replace(
        /^(\*\*|__)(未决(?:问题|事项)?|Open issues?|修订|Revision|依据|Evidence)(\s*[:：])?\1/iu,
        '$2$3',
      )
      .replace(
        /^(\*\*|__)((?:未决(?:问题|事项)?|Open issues?|修订|Revision|依据|Evidence)\s*[:：].+)\1$/iu,
        '$2',
      )
    yield { raw, line: label }
  }
}

// Interpret only explicit public annotation lines. Never infer a correction
// from semantic similarity or count an example inside a quoted code block.
export function* annotations(text) {
  for (const { line } of reportLines(text)) {
    const entry = annotation(line)
    if (entry) yield entry
  }
}

export function annotation(line) {
  if (!line || line.length > 640) return
  // A standalone quotation is also an explicit citation. Never treat
  // quoted phrases inside prose or examples as independent evidence.
  if (/^\s*(?:“[^“”]{12,180}”|「[^「」]{12,180}」|"[^"]{12,180}")\s*$/u.test(line)) {
    return { type: 'source', text: stripQuotes(line.trim()) }
  }
  const issue = line.match(/^(未决(?:问题|事项)?|Open issues?)\s*[:：]\s*(.+)$/iu)
  const match = issue ?? line.match(/^(修订|Revision|依据|Evidence)\s*[:：]\s*(.+)$/iu)
  if (!match) return
  const kind = match[1].toLowerCase()
  const body = match[2].trim()
  if (!body || emptyIssue(line)) return
  if (issue) {
    if (body.length <= 240) return { type: 'issue', text: body }
  } else if (kind === '依据' || kind === 'evidence') {
    return { type: 'source', text: stripQuotes(body) }
  } else {
    const parts = body.split(/\s*(?:→|->)\s*/u)
    if (parts.length !== 2) return
    const [next, reason, ...rest] = parts[1].split(/\s*·\s*/u)
    if (!reason || reason.length > 240 || rest.length) return
    const before = stripQuotes(parts[0]),
      after = stripQuotes(next)
    if (before !== after && [before, after].every((s) => s.length >= 6 && s.length <= 180))
      return { type: 'revision', before, after, reason }
  }
}
