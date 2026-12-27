import { validateBudget } from '../shared/budget.mjs'
import { defaultRounds } from './data'
import { systemText } from './i18n'
import type { Draft } from './Composer'

export function liveGroup(draft: Draft) {
  return (
    draft.mode === 'parallel' &&
    !draft.compare &&
    !draft.auto &&
    draft.selected.length >= 2 &&
    draft.live !== false &&
    (draft.rounds ?? defaultRounds) > 0
  )
}

export function callBudgetError(draft: Draft) {
  if (!liveGroup(draft)) return
  try {
    validateBudget(
      { live: true, rounds: draft.rounds ?? defaultRounds, callBudget: draft.callBudget },
      draft.selected.length,
    )
  } catch (e) {
    return systemText((e as Error).message)
  }
}
