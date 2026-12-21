import type { Client, Provider, Slot, Step } from '../src/data'
import type { Item } from '../src/catalog'

export const clientsByProvider: Partial<Record<Provider, Provider[]>>
export function chooseModel(slot: Slot, items: Item[], clients: Client[], today?: string): Step
