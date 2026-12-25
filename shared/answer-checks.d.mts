export type AnswerCheck = 'json' | 'line' | 'length' | 'arithmetic'
export function checkInstructions(prompt: string): AnswerCheck[]
export function checkAnswer(prompt: string, answer: string): { checked: AnswerCheck[]; failed: AnswerCheck[] }
export function checkMessage(failed: readonly string[], language?: string): string
