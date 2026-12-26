import type { Client, Provider, Slot, Step } from '../src/data'
import type { Item } from '../src/catalog'

export const clientsByProvider: Partial<Record<Provider, Provider[]>>
export function confirmedModels(client: Client): string[]
export function apiUnavailable(client: Client | undefined, model?: string): boolean
export function chooseModel(slot: Slot, items: Item[], clients: Client[], today?: string): Step
export function chooseModelWithReason(
  slot: Slot,
  items: Item[],
  clients: Client[],
  language?: 'zh' | 'en',
  today?: string,
): { step: Step; reason: string }
export function modelAccess(
  client: Client | undefined,
  model: string,
): 'retired' | 'denied' | 'absent' | 'verified' | 'manual' | 'unknown'
