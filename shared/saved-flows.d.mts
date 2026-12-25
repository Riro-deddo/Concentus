import type { Draft } from '../src/Composer'
import type { Mode, Slot } from '../src/data'

export type SavedFlow = {
  id: string
  name: string
  updatedAt: number
  prompt: string
  mode: Mode
  compare?: boolean
  auto?: boolean
  demo: boolean
  steps: Pick<Slot, 'model' | 'provider' | 'policy' | 'budget'>[]
  lead?: number
  autoLead?: true
  reviewer?: number
  rounds?: number
  live?: boolean
  blind?: boolean
  callBudget?: number
  tokenLimit?: number
}

export function autoPool(draft: Draft): SavedFlow['steps']
export function validPool(value: unknown, providers: object): boolean
export const flowKey: string
export function snapshotFlow(draft: Draft, name: string, id?: string): SavedFlow
export function restoreFlow(flow: SavedFlow): Draft
export function readFlows(providers: object, storage?: Storage): SavedFlow[]
export function persistFlows(flows: SavedFlow[], storage?: Storage): void
