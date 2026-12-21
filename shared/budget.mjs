// One opening, every participant's proposal, optional replies, and a reserved review.
export function maxCalls(count, rounds) {
  return count * (1 + rounds) + 2
}

export function validateBudget(team, count) {
  const value = team?.callBudget
  if (value === undefined) return
  if (!team.live || !team.rounds) throw Error('仅实时讨论可设置总调用预算。')
  if (!Number.isSafeInteger(value) || value < count + 2)
    throw Error(`总调用预算至少为 ${count + 2} 次，含开场、每份提案和最终检验。请填写整数或留空自动计算。`)
  return value
}
