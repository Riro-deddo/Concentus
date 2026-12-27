import { teamRemaining } from './remaining-steps.mjs'

// Plan by connection, not model ID. Opening, drafts, fixed rounds and the
// reviewer have priority over any live turn, even if drafts are concurrent.
export function connectionPlan(spec, available = () => Infinity, costs) {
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
    // A later handoff cannot jump over an unaffordable intermediate step.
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
  if (spec.tokenLimit) {
    const offset = resume?.length ?? 0
    const cap = spec.limits?.usd
    const max =
      Number.isFinite(cap) && cap >= 0 && cap <= 1e6 ? BigInt(Math.round(cap * 1e6)) * 1000n : undefined
    let total = 0n,
      prefix = 0n,
      maximum = 0,
      blockedAt,
      reason
    for (let i = offset; i < steps.length; i++) {
      const entry = route(i)
      total += BigInt(costs?.[i]?.nano ?? 0)
      if (blockedAt !== undefined) continue
      if (entry.left <= entry.capacity + (i > offset ? entry.required : 0)) reason = 'connection'
      else if (maximum >= (spec.limits?.calls ?? Infinity)) reason = 'calls'
      else if (max !== undefined && total > max) reason = 'usd'
      if (reason) blockedAt = i
      else {
        if (i > offset) entry.capacity++
        maximum++
        prefix = total
      }
    }
    const priced = costs && max !== undefined
    return {
      required,
      optional,
      slots,
      routes,
      maximum,
      blockedAt,
      reason,
      ...(priced && { fullUsd: Number(total) / 1e9, prefixUsd: Number(prefix) / 1e9 }),
    }
  }
  let capacity = 0
  for (const entry of routes.values()) {
    entry.capacity = Math.max(0, Math.min(slots, entry.optional, entry.left - entry.required))
    capacity += entry.capacity
  }
  return { required, optional, slots, routes, maximum: required.length + Math.min(slots, capacity) }
}
