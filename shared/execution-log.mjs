import web from './web.json' with { type: 'json' }

// Aggregates contain no prompts, credentials, model identifiers or task IDs.
// Keep them in the new history row so deleting its parent does not turn
// carried work into fresh calls or erase the earlier financial exposure.
const validAmount = (n) => Number.isFinite(n) && n >= 0
const count = (n) => Number.isSafeInteger(n) && n >= 0
export function validTotals(value) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) =>
      ['runs', 'attempts', 'unknown', 'reportedUsd', 'estimatedUsd', 'partial'].includes(k),
    ) &&
    count(value.runs) &&
    value.runs > 0 &&
    count(value.attempts) &&
    count(value.unknown) &&
    value.unknown <= value.attempts &&
    validAmount(value.reportedUsd) &&
    validAmount(value.estimatedUsd) &&
    typeof value.partial === 'boolean'
  )
}

export function called(run, row, step) {
  return (
    !!step &&
    !run.demo &&
    !row.carried &&
    !Object.hasOwn(web, step.provider) &&
    (row.attempted ?? ['done', 'error', 'running'].includes(row.status))
  )
}

export function runTotals(run, rows) {
  let attempts = 0,
    unknown = 0,
    reportedUsd = 0,
    estimatedUsd = 0
  const budget = run.budget
  for (const [i, row] of run.results.entries()) {
    if (!called(run, row, rows[i])) continue
    attempts++
    if (validAmount(row.reportedUsd)) reportedUsd += row.reportedUsd
    else if (validAmount(row.estimatedUsd)) estimatedUsd += row.estimatedUsd
    else if (rows[i].provider !== 'ollama') unknown++
  }
  // Earlier versions recorded only per-run amounts. Prefer the ledger
  // whenever present, including a reservation for an interrupted request.
  if (!run.demo && count(budget?.calls)) {
    attempts = budget.calls
    if (count(budget.unpricedCalls)) unknown = Math.min(attempts, budget.unpricedCalls)
    if (validAmount(budget.reportedUsd)) reportedUsd = budget.reportedUsd
    if (validAmount(budget.estimatedUsd)) estimatedUsd = budget.estimatedUsd
  }
  const partial = run.results.some((r, index) => {
    if (r.carried) return !run.prior
    if (budget || r.status !== 'stopped') return false
    if (r.attempted === undefined) return true
    // A crash can leave only the initial snapshot. It cannot prove the
    // provider received no requests before dispatch was acknowledged.
    const step = rows[index]
    return !attempts && run.interrupted && !run.demo && step && !Object.hasOwn(web, step.provider)
  })
  return { runs: 1, attempts, unknown, reportedUsd, estimatedUsd, partial }
}

export function cumulativeTotals(current, previous) {
  if (!previous) return current
  return {
    runs: previous.runs + 1,
    attempts: previous.attempts + current.attempts,
    unknown: previous.unknown + current.unknown,
    reportedUsd: previous.reportedUsd + current.reportedUsd,
    estimatedUsd: previous.estimatedUsd + current.estimatedUsd,
    partial: previous.partial || current.partial,
  }
}
