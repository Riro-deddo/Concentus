export const maxSelection: number
export function quoteText(text: string): string
export type Selection = { host: string; text: string }
export function browserSelection(detail: unknown): Selection | undefined
export function appendSelection(
  previous: string,
  selection: Selection,
  reply: boolean,
  comment: string,
  source: string,
): string
