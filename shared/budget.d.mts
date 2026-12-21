export function maxCalls(count: number, rounds: number): number
export function validateBudget(
  team: { live?: boolean; rounds?: number; callBudget?: number } | undefined,
  count: number,
): number | undefined
