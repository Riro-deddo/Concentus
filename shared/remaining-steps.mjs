export function teamRemaining({ team, steps, limits }, checkpoint) {
  const last = steps.length * (1 + (team.rounds ?? 0)) + 1
  const occupied = new Set([...checkpoint.rows, ...(checkpoint.quiet ?? [])].map((row) => row.index))
  const remaining = []
  // The client preview may have a tighter per-run cap than the saved policy.
  // Account for carried turns once, reserving every opening and the reviewer.
  const local = team.auto && !occupied.has(0) ? 1 : 0
  const cap = team.live && limits?.calls !== undefined ? local + occupied.size + limits.calls : Infinity
  let replies = Math.min(team.callBudget ?? Infinity, cap) - steps.length - 2
  for (const index of occupied) if (index > steps.length) replies--
  if (!checkpoint.reviewOnly) {
    const end = team.auto ? steps.length * 2 + 1 : last
    for (let i = 1; i < end && (i <= steps.length || replies > 0); i++) {
      if (!occupied.has(i)) remaining.push(i)
    }
  }
  return [...remaining, last]
}
