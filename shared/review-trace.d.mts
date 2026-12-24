export type TraceEntry = { kind: 'adopt' | 'dispute' | 'open'; reason: string; quote: string; index: number }
export function verifiedTrace(trace: unknown, rows: { status: string; output?: string }[]): TraceEntry[]
