import type { Client } from '../src/data'

export type LoginState = 'terminal' | 'window' | 'failed' | 'busy'
export function loginChecks(
  client: Client,
  language: 'zh' | 'en',
  terminal?: LoginState,
): { label: string; state: 'idle' | 'pending' | 'ok' | 'issue'; text: string }[]
