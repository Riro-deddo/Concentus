import type { Spec } from '../src/data'

export type TraceEntry = {
  kind: 'adopt' | 'dispute' | 'open'
  reason: string
  quote: string
  index: number
  counter?: string
  basis?: string
  before?: string
  after?: string
}
export function verifiedTrace(
  trace: unknown,
  rows: { status: string; output?: string }[],
  assign?: boolean,
  independent?: boolean,
  spec?: Spec,
): TraceEntry[]
