import { verifiedTrace, visibleSources } from './review-trace.mjs'
import { annotations, materialsFor } from './annotations.mjs'
import { matchesSource, statementPosition } from './passages.mjs'

export { statementPosition }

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
      passages: 0,
      unknownSources: false,
    }
  }
  const sources = visibleSources(rows, run)
  const { stages, byRow } = timeline(run, sources)
  const inputs = materialsFor(run)
  const n = steps.length,
    end = rows.length - 1
  const speaker = (i) => (i - 1) % n
  const round = (i) => Math.floor((i - 1) / n)
  const origins = (text, opposite) =>
    sources.filter((s) => matchesSource(s, rows, text, opposite)).map((s) => s.index)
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
    const hits = origins(item.quote, counter)
    if (hits.length) item.index = hits[0]
    // A later reply repeating both positions must not erase a disagreement
    // that is attributable to two different initial speakers.
    const first = hits.filter((i) => i <= n)
    const parties = new Set((first.length ? first : hits).map(speaker))
    const counterOrigins = counter ? origins(counter, item.quote).filter((i) => !parties.has(speaker(i))) : []
    if (counter) {
      item.counter = counter
      if (!hits.length || !counterOrigins.length) item.uncertainAttribution = true
    }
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
      if (statementPosition(final.output ?? '', after) >= 0) candidates.push(end)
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
  return { items, stages, drafts: drafts.length, routes: routes.size, ...inputs.counts() }
}
