import { teamRemaining } from './remaining-steps.mjs'

// Plan by connection, not model ID. Opening, drafts, fixed rounds and the
// reviewer have priority over any live turn, even if drafts are concurrent.
export function connectionPlan(spec, available = () => Infinity) {
  const { team, steps, resume, resumeTeam } = spec
  const required = []
  const optional = []
  let slots = 0
  if (team) {
    const restored = resumeTeam ?? { rows: [] }
    if (!resumeTeam && !team.auto) required.push({ index: team.lead })
    const remaining = teamRemaining(spec, restored)
    for (const row of remaining.slice(0, -1)) {
      const list = team.live && row > steps.length ? optional : required
      list.push({ index: (row - 1) % steps.length })
    }
    required.push({ index: team.reviewer, review: true })
    const occupied = restored.rows.length + (restored.quiet?.length ?? 0) + (!resumeTeam && team.auto ? 1 : 0)
    const remainingCalls = Math.min((team.callBudget ?? Infinity) - occupied, spec.limits?.calls ?? Infinity)
    slots = Math.min(optional.length, Math.max(0, remainingCalls - required.length))
  } else {
    // A token relay can finish on its first answer. Its later handoffs are
    // conditional and remain subject to the live connection ledger.
    for (let index = resume?.length ?? 0; index < steps.length; index++) {
      const list = spec.tokenLimit && required.length ? optional : required
      list.push({ index })
    }
    slots = optional.length
  }
  const routes = new Map()
  function route(index) {
    const { provider } = steps[index]
    if (!routes.has(provider))
      routes.set(provider, { left: available(provider), required: 0, review: 0, optional: 0, capacity: 0 })
    return routes.get(provider)
  }
  for (const { index, review } of required) {
    const entry = route(index)
    entry.required++
    if (review) entry.review++
  }
  for (const { index } of optional) route(index).optional++
  let capacity = 0
  for (const entry of routes.values()) {
    entry.capacity = Math.max(0, Math.min(slots, entry.optional, entry.left - entry.required))
    capacity += entry.capacity
  }
  return { required, optional, slots, routes, maximum: required.length + Math.min(slots, capacity) }
}
