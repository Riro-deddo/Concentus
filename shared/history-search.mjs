import { question } from './conversation.mjs'

export function groupHistory(runs, now = Date.now()) {
  // Use local midnight on each calendar day, even when the clocks change.
  const start = new Date(now)
  const today = start.setHours(0, 0, 0, 0)
  const yesterday = start.setDate(start.getDate() - 1)
  const groups = ['今天', '昨天', '更早'].map((label) => ({ label, runs: [] }))
  for (const run of runs) {
    groups[run.time >= today ? 0 : run.time >= yesterday ? 1 : 2].runs.push(run)
  }
  return groups.filter((group) => group.runs.length)
}

export function searchHistory(runs, query, labels) {
  const needle = query.trim().toLowerCase()
  const excerpts = new Map()
  if (!needle) return { matches: runs, excerpts }
  const matches = runs.filter((run) => {
    const metadata = [...labels(run), ...run.steps.flatMap((s) => [s.model, s.provider])]
    if (metadata.some((value) => value.toLowerCase().includes(needle))) return true
    const title = question(run)
    const fields = [title, ...run.results.flatMap((r) => [r.output, r.assignment, r.note, r.error])]
    for (const text of fields) {
      if (!text) continue
      const index = text.toLowerCase().indexOf(needle)
      if (index < 0) continue
      // Surface the match even if it's far beyond the visible task title.
      if (text !== title || index > 10) {
        const end = index + needle.length
        excerpts.set(run, {
          before: (index > 8 ? '…' : '') + text.slice(Math.max(0, index - 8), index),
          match: text.slice(index, end),
          after: text.slice(end, end + 60),
        })
      }
      return true
    }
    return false
  })
  return { matches, excerpts }
}
