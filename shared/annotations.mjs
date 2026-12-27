import { validMaterials } from './materials.mjs'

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
    return parts.map((part) => {
      const body = part.replace(header, '').trim()
      const key = body.replace(/\s+/gu, ' ')
      if (!bodies.has(key)) bodies.set(key, bodies.size + 1)
      return { id: bodies.get(key), body }
    })
  }
  const valid = validMaterials(run)
  const common = valid ? parse(run.sharedMaterial, 0) : []
  const privateInputs = run.steps.map((step, i) => (valid ? parse(step.material, i + 1) : []))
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
        if (doc.body.includes(text)) found.add(doc.id)
      }
      // A common snippet across several documents has no unique provenance.
      if (found.size !== 1) return
      const id = found.values().next().value
      if (!matched.has(id)) matched.set(id, matched.size + 1)
      passages.add(text)
      return matched.get(id)
    },
    counts() {
      return { sources: matched.size, passages: passages.size, unknownSources }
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

// Interpret only explicit public annotation lines. Never infer a correction
// from semantic similarity or count an example inside a quoted code block.
export function* annotations(text) {
  let fence = ''
  for (const line of text.split(/\r?\n/u)) {
    const marker = line.match(/^\s*(\x60{3,}|~{3,})/u)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (fence || line.length > 640) continue
    // A standalone quotation is also an explicit citation. Never treat
    // quoted phrases inside prose or examples as independent evidence.
    if (/^\s*(?:“[^“”]{12,180}”|「[^「」]{12,180}」|"[^"]{12,180}")\s*$/u.test(line)) {
      yield { type: 'source', text: stripQuotes(line.trim()) }
      continue
    }
    const issue = issueText(line).match(/^(未决(?:问题|事项)?|Open issues?)\s*[:：]\s*(.+)$/iu)
    const match = issue ?? line.match(/^\s*(未决|Open issue|修订|Revision|依据|Evidence)\s*[:：]\s*(.+)$/iu)
    if (!match) continue
    const kind = match[1].toLowerCase()
    const body = match[2].trim()
    if (!body || emptyIssue(line)) continue
    if (issue) {
      if (body.length <= 240) yield { type: 'issue', text: body }
    } else if (kind === '依据' || kind === 'evidence') {
      yield { type: 'source', text: stripQuotes(body) }
    } else {
      const parts = body.split(/\s*(?:→|->)\s*/u)
      if (parts.length !== 2) continue
      const [next, reason, ...rest] = parts[1].split(/\s*·\s*/u)
      if (!reason || reason.length > 240 || rest.length) continue
      const before = stripQuotes(parts[0]),
        after = stripQuotes(next)
      if (before !== after && [before, after].every((s) => s.length >= 6 && s.length <= 180))
        yield { type: 'revision', before, after, reason }
    }
  }
}
