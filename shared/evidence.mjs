import { verifiedTrace, visibleSources } from './review-trace.mjs'
import { validMaterials } from './materials.mjs'
import { emptyIssue } from './deliberation.mjs'

// A filename, URL or repeated opinion cannot establish independent support.
// Match only the quoted body of a supplied document. Retain a local number,
// never the private filename or any text the speaker did not already publish.
function materialsFor(run) {
  const bodies = new Map()
  const matched = new Map()
  function parse(input) {
    if (!input) return []
    return input.split(/\n\n(?=\[[^\[\]\r\n]{0,128}\]\n)/u).map((part) => {
      const body = part.replace(/^\[[^\[\]\r\n]{0,128}\]\n/u, '').trim()
      const key = body.replace(/\s+/gu, ' ')
      if (!bodies.has(key)) bodies.set(key, bodies.size + 1)
      return { id: bodies.get(key), body }
    })
  }
  const valid = validMaterials(run)
  const common = valid ? parse(run.sharedMaterial) : []
  const privateInputs = run.steps.map((step) => (valid ? parse(step.material) : []))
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
      return matched.get(id)
    },
    get size() {
      return matched.size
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
function* annotations(text) {
  let fence = ''
  for (const line of text.split(/\r?\n/u)) {
    const marker = line.match(/^\s*(\x60{3,}|~{3,})/u)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (fence || line.length > 640) continue
    const match = line.match(/^\s*(未决|Open issue|修订|Revision|依据|Evidence)\s*[:：]\s*(.+)$/iu)
    if (!match) continue
    const kind = match[1].toLowerCase()
    const body = match[2].trim()
    if (!body || emptyIssue(line)) continue
    if (kind === '未决' || kind === 'open issue') {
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

function timeline(run, sources) {
  const { steps, team, results } = run
  const stages = []
  const byRow = new Map()
  function add(type, entries, meta = {}) {
    const stage = { type, count: entries.length, changes: [], notes: [], excerpts: [], ...meta }
    for (const entry of entries) byRow.set(entry.index, stage)
    stages.push(stage)
  }
  const n = steps.length
  add(
    'draft',
    sources.filter((s) => s.index <= n),
  )
  if (team.live) {
    const replies = sources
      .filter((s) => s.index > n)
      .sort((a, b) => results[a.index].sequence - results[b.index].sequence)
    for (const source of replies) {
      const { sequence, seenThrough } = results[source.index]
      add('live', [source], {
        number: sequence,
        seen:
          Number.isSafeInteger(seenThrough) && seenThrough >= stages[0].count && seenThrough < sequence
            ? seenThrough
            : undefined,
      })
    }
    const silent = results.slice(n + 1, -1).filter((r) => r?.attempted && r.status !== 'done')
    if (silent.length) add('quiet', [], { count: silent.length })
  } else {
    for (let round = 1; round <= (team.rounds ?? 0) && round <= 3; round++)
      add(
        team.blind ? 'blind' : 'round',
        sources.filter((s) => Math.floor((s.index - 1) / n) === round),
        { number: round },
      )
  }
  add('review', [{ index: results.length - 1 }])
  return { stages, byRow }
}

export function evidenceReport(run) {
  const { team, results: rows, steps } = run
  const final = rows.at(-1)
  if (!team || !final?.final || final.status !== 'done') return
  const independent = team.independent === true
  const trace = verifiedTrace(final.trace, rows, false, independent, run)
  if (!independent) {
    if (!trace.length) return
    return {
      items: trace.map((entry) => ({
        ...entry,
        origins: [entry.index],
        counterOrigins: [],
        basisOrigins: [],
        matches: [],
        references: [],
      })),
      stages: [],
      drafts: 0,
      routes: 0,
      sources: 0,
    }
  }
  const sources = visibleSources(rows, run)
  const { stages, byRow } = timeline(run, sources)
  const inputs = materialsFor(run)
  const n = steps.length,
    end = rows.length - 1
  const speaker = (i) => (i - 1) % n
  const round = (i) => Math.floor((i - 1) / n)
  const origins = (text) =>
    sources.filter((s) => s.text.includes(text) && rows[s.index].output.includes(text)).map((s) => s.index)
  function saw(previous, current) {
    if (current === end) return true
    if (current <= n || current === previous) return false
    if (team.live) return rows[previous].sequence <= byRow.get(current)?.seen
    if (team.blind && speaker(previous) === speaker(current)) return false
    return round(previous) < round(current)
  }
  // A revision requires an earlier visible statement, a changed passage
  // and a reason. A concurrent or future message cannot explain a change.
  function revision(before, after, reason, afterIndex, triggers, quote) {
    const stage = byRow.get(afterIndex)
    if (!stage || stage.type === 'draft') return false
    const beforeOrigins = origins(before).filter((i) => saw(i, afterIndex))
    const triggerOrigins = triggers.filter((i) => i === afterIndex || saw(i, afterIndex))
    if (!beforeOrigins.length || !triggerOrigins.length) return false
    const previous = stage.changes.find(
      (c) => c.before === before && c.after === after && c.afterIndex === afterIndex,
    )
    if (!previous)
      stage.changes.push({ before, after, beforeOrigins, afterIndex, triggerOrigins, reason, quote })
    else if (quote && !previous.quote) Object.assign(previous, { quote, triggerOrigins })
    return true
  }

  for (const { index, text } of sources) {
    const stage = byRow.get(index)
    if (!stage) continue
    for (const entry of annotations(text)) {
      if (entry.type === 'issue') {
        stage.notes.push({ text: entry.text, index })
      } else if (entry.type === 'source') {
        const id = inputs.match(entry.text, speaker(index))
        if (id && !stage.excerpts.some((e) => e.index === index && e.text === entry.text))
          stage.excerpts.push({ id, text: entry.text, index })
      } else {
        revision(entry.before, entry.after, entry.reason, index, [index])
      }
    }
  }

  const items = trace.map((entry) => {
    const { basis, counter, before, after, ...item } = entry
    const hits = origins(item.quote)
    // A later reply repeating both positions must not erase a disagreement
    // that is attributable to two different initial speakers.
    const first = hits.filter((i) => i <= n)
    const parties = new Set((first.length ? first : hits).map(speaker))
    const counterOrigins = counter ? origins(counter).filter((i) => !parties.has(speaker(i))) : []
    if (counterOrigins.length) item.counter = counter
    const references = []
    function cite(text, id, index) {
      const found = references.find((ref) => ref.id === id && ref.text === text)
      if (!found) references.push({ id, text, indices: [index] })
      else if (!found.indices.includes(index)) found.indices.push(index)
    }
    const supplied = new Set(basis ? origins(basis) : [])
    const basisOrigins = []
    for (const i of hits) {
      if (supplied.has(i)) {
        const id = inputs.match(basis, speaker(i))
        if (id) {
          cite(basis, id, i)
          basisOrigins.push(i)
        }
      }
      // Explicit evidence lines remain attributable even when the reviewer
      // leaves out a source or several drafts cite different attachments.
      for (const ref of byRow.get(i).excerpts) {
        if (ref.index === i) cite(ref.text, ref.id, i)
      }
    }
    if (basisOrigins.length) item.basis = basis
    const matches = [...new Set(references.map((ref) => ref.id))]
    if (before && after) {
      const candidates = origins(after)
      if (final.output?.includes(after)) candidates.push(end)
      candidates.some((i) => revision(before, after, item.reason, i, hits, item.quote))
    }
    return { ...item, origins: hits, counterOrigins, basisOrigins, matches, references }
  })
  const drafts = sources.filter((s) => s.index <= n)
  const routes = new Set(
    drafts.map((s) => {
      const step = steps[speaker(s.index)]
      return JSON.stringify([step.provider, step.model])
    }),
  )
  return { items, stages, drafts: drafts.length, routes: routes.size, sources: inputs.size }
}
