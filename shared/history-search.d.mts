import type { Run } from '../src/data'

export function conversationRows(runs: Run[]): Map<Run, Run[]>
export function groupHistory(runs: Run[], now?: number): { label: string; runs: Run[] }[]
export function searchHistory(
  runs: Run[],
  query: string,
  labels: (run: Run) => string[],
): { matches: Run[]; excerpts: Map<Run, { before: string; match: string; after: string }> }
