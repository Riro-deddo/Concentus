import { noNewPoints } from './discussion-stop.mjs'
import { discussionContext } from './discussion-context.mjs'
import { translator } from './language.mjs'

// Never trust a translated skip message or a client-supplied stop flag.
// Only a complete, contiguous final saved round can end discussion. A later
// saved objection, missing participant or clipped reply must still be replayed.
function quietFixedRound(team, count, checkpoint, language) {
  const { rows, tasks } = checkpoint
  if (team.live || !team.independent || team.blind || !tasks || team.rounds < 2) return false
  const turns = rows.length - 1
  if (turns < 2 * count || turns % count || turns >= count * (1 + team.rounds)) return false
  if (rows.some((row, i) => row.index !== i)) return false
  const { cap } = discussionContext(tasks, team, translator(language))
  const messages = rows
    .slice(1)
    .map(({ output, shortened }) => ({ report: output, shortened: shortened || output.length > cap }))
  return noNewPoints(messages.slice(0, -count), messages.slice(-count))
}

export function teamRemaining({ team, steps, limits, language }, checkpoint) {
  const last = steps.length * (1 + (team.rounds ?? 0)) + 1
  const occupied = new Set([...checkpoint.rows, ...(checkpoint.quiet ?? [])].map((row) => row.index))
  const remaining = []
  // The client preview may have a tighter per-run cap than the saved policy.
  // Account for carried turns once, reserving every opening and the reviewer.
  const local = team.auto && !occupied.has(0) ? 1 : 0
  const cap = team.live && limits?.calls !== undefined ? local + occupied.size + limits.calls : Infinity
  let replies = Math.min(team.callBudget ?? Infinity, cap) - steps.length - 2
  for (const index of occupied) if (index > steps.length) replies--
  if (!checkpoint.reviewOnly && !quietFixedRound(team, steps.length, checkpoint, language)) {
    const end = team.auto ? steps.length * 2 + 1 : last
    for (let i = 1; i < end && (i <= steps.length || replies > 0); i++) {
      if (!occupied.has(i)) remaining.push(i)
    }
  }
  return [...remaining, last]
}
