import type { Run, Step } from '../src/data'
import type { AnswerCheck } from './answer-checks.mjs'
type T = (zh: string, en: string) => string
export type AnswerOption = { id: number; label: string; text: string; provider?: string; model?: string }
type Route = { provider: string; model: string }
export type PriorPlan = { recipients: Route[]; isolated: boolean }
export type ThreadTurn = {
  question: string
  answer: string
  round?: number
  author?: Route
  origins?: (Route & { id: number; label: string; length: number })[]
  ownOnly?: boolean
  baseline?: PriorPlan
  answerOptions?: AnswerOption[]
  references?: number[]
}
export function turnKey(turn: ThreadTurn, index: number): number
export function optionsOf(turn?: ThreadTurn): AnswerOption[] | undefined
export function reviewDecision(run: Run): 'pending' | 'accepted' | 'passed' | undefined
export function answerAssessment(
  run: Run,
  row: Run['results'][number],
): {
  passed: AnswerCheck[]
  failed: AnswerCheck[]
  unverified: AnswerCheck[]
}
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
  scope?: { excludedRounds?: number[]; keepShared?: boolean; recipients?: Route[] },
): {
  prompt: string
  shortened: boolean
  history: ThreadTurn[]
  filtered?: boolean
  local: Partial<ThreadTurn>[]
  otherExcerpts?: number
  unknownTurns?: number
  warning?: string
  answers: AnswerOption[]
  error?: string
}
