export const taskMarker: string
export function exportKind(
  path: string,
  text: string,
): 'task' | 'history' | 'isolated' | 'diagnostics' | undefined
