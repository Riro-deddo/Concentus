export function packHistory(
  rows: readonly { id: string }[],
  partBytes?: number,
): Promise<{ blob: Blob; volumes: number }>
export function unpackHistory(file: Blob): Promise<unknown[]>
