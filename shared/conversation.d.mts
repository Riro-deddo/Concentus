import type { Run, Step } from '../src/data'
type T = (zh: string, en: string) => string
export type AnswerOption = { id: number; label: string; text: string; provider?: string; model?: string }
export type ThreadTurn = {
  question: string
  answer: string
  answerOptions?: AnswerOption[]
  references?: number[]
}
export function reviewDecision(run: Run): 'pending' | 'accepted' | 'passed' | undefined
export const maxPrompt: number
export const maxQuestion: number
export function question(run: Pick<Run, 'prompt' | 'thread'>): string
export function finalAnswer(run: Run, label: (step: Step) => string): string
export function continueThread(run: Run, label: (step: Step) => string, t: T): ThreadTurn[] | undefined
export function threadPrompt(
  text: string,
  turns: ThreadTurn[],
  t: T,
  selection?: number[],
): {
  prompt: string
  shortened: boolean
  history: ThreadTurn[]
  references?: (number[] | undefined)[]
  answers: AnswerOption[]
  error?: string
}
