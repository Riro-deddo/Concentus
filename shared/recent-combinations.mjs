import { cleanFlow } from './saved-flows.mjs'

function fromRun(run, providers) {
  if (run?.demo !== false || typeof run.id !== 'string' || !run.id.trim()) return
  const { mode, team, steps, results, tokenLimit } = run
  if (mode !== 'parallel' && mode !== 'relay') return
  if (mode === 'parallel' && tokenLimit !== undefined) return
  if (
    team !== undefined &&
    (mode !== 'parallel' || !Number.isInteger(team?.lead) || !Number.isInteger(team?.reviewer))
  )
    return
  if (!Array.isArray(steps) || !Array.isArray(results)) return
  const rounds = team?.rounds ?? 0
  // One plan, initial proposals, one reply per participant per round, then review.
  if (results.length !== (team ? 2 + steps.length * (1 + rounds) : steps.length)) return
  if (!results.every((r) => ['done', 'error', 'skipped', 'stopped'].includes(r?.status))) return
  // A successful plan or review alone does not mean a participant returned work.
  const participants = team ? results.slice(1, -1) : results
  if (!participants.some((r) => r?.status === 'done')) return

  // Reuse only resolved routes. Never copy text, account fields or dynamic policies from a run.
  return cleanFlow(
    {
      id: 'recent:' + run.id,
      name: mode === 'relay' ? '模型接力' : team ? '并行协作' : '并行对比',
      updatedAt: run.time,
      mode,
      demo: false,
      prompt: '',
      steps: Array.from(steps, ({ provider, model }) => ({ provider, model })),
      auto: team?.auto,
      compare: !team,
      lead: team?.lead,
      reviewer: team?.reviewer,
      rounds: team?.rounds,
      live: team?.live,
      blind: team?.blind,
      callBudget: team?.callBudget,
      tokenLimit,
    },
    providers,
  )
}

function combination(run, providers) {
  if (run?.hiddenFromRecent === true) return
  try {
    return fromRun(run, providers)
  } catch {
    // Bad routes, outdated limits or damaged history shouldn't hide valid entries.
  }
}

function combinationKey({
  mode,
  steps,
  lead,
  reviewer,
  rounds = 0,
  auto = false,
  live = false,
  blind = false,
  callBudget,
  tokenLimit,
}) {
  return JSON.stringify([
    mode,
    steps.map(({ provider, model }) => [provider, model]),
    lead,
    reviewer,
    rounds,
    auto,
    live,
    blind,
    callBudget,
    tokenLimit,
  ])
}

// Mark all matching runs, including those outside the visible ten. Later runs start unmarked.
export function hideRecent(runs, providers, flow) {
  if (!Array.isArray(runs)) return []
  if (!providers) return runs
  const target = flow === undefined ? undefined : combinationKey(flow)
  return runs.map((run) => {
    const candidate = combination(run, providers)
    if (!candidate || (target !== undefined && combinationKey(candidate) !== target)) return run
    return { ...run, hiddenFromRecent: true }
  })
}

export function recentCombinations(runs, providers) {
  if (!Array.isArray(runs) || !providers) return []
  const candidates = runs.map((run) => combination(run, providers)).filter(Boolean)
  const ids = new Set()
  const choices = new Map()
  for (const flow of candidates.sort((a, b) => b.updatedAt - a.updatedAt)) {
    const key = combinationKey(flow)
    if (ids.has(flow.id) || choices.has(key)) continue
    ids.add(flow.id)
    choices.set(key, flow)
    if (choices.size === 10) break
  }
  return [...choices.values()]
}
