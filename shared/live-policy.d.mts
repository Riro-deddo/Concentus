export function contentKey(text: string): string
export function manualReply(
  raw: string,
  run: {
    team?: { live?: boolean; independent?: boolean; callBudget?: number; rounds?: number }
    steps: unknown[]
    results: { status: string; output?: string }[]
  },
  index: number,
): { text: string; repeated: boolean; opinion: boolean }
