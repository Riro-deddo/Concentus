export type AnswerCheck = 'json' | 'line' | 'length' | 'arithmetic'
export function checkInstructions(prompt: string): AnswerCheck[]
export function unverifiedArithmetic(prompt: string, checked: readonly AnswerCheck[]): boolean
export function checkAnswer(prompt: string, answer: string): { checked: AnswerCheck[]; failed: AnswerCheck[] }
export function checkMessage(failed: readonly string[], language?: string): string
