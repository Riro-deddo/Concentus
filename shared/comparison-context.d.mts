import type { Step } from '../src/data'
import type { ThreadTurn } from './conversation.mjs'
export function separateAnswers(
  turns: ThreadTurn[],
  selected: number[] | undefined,
  steps: Step[],
  sharedMaterial: string | undefined,
  t: (zh: string, en: string) => string,
  excludedRounds?: number[],
): { history: ThreadTurn[]; shortened: boolean; filtered: boolean; sizes: number[]; steps: Step[] }
