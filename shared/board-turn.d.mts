import type { BoardState, Message } from '../src/boardState'
export const maxText: number
export function context(state: BoardState, turn: { id: string; trigger: Message }): Message[]
export function turn(
  self: string,
  members: Set<string>,
  messages: Message[],
  read: number,
  t: (zh: string, en: string) => string,
): { prompt: string; source: Message[]; recipients: Set<string>; replyTo: number }
