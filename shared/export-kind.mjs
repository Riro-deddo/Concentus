export const taskMarker = '<!-- concentus-task:v1 -->'

// These are ordinary user-owned exports, not the application's live storage.
// Keep them available for an explicit per-file decision. Never infer permission
// from a bulk operation, a file extension or a prior run.
export function exportKind(path, text) {
  const name = path.split(/[\\/]/).at(-1)
  const body = text?.trimStart() ?? ''
  const first = body.split(/\r?\n/, 1)[0]
  const taskHeading = /^# Concentus · .+/i.test(first)
  if (
    /^Concentus-\d{13}(?: ?\(\d+\))?\.md$/i.test(name) ||
    body.startsWith(taskMarker) ||
    (taskHeading &&
      (body.slice(first.length).trimStart().startsWith(taskMarker) ||
        /^## (执行记录|Execution log)\s*$/im.test(body) ||
        / · (离线演练|Offline demo)\s*$/i.test(first)))
  )
    return 'task'
  const named =
    /^Concentus-(history|isolated|diagnostics)(?:[-_ ]\d{4}-\d\d-\d\d)?(?: ?\(\d+\))?\.json$/i.exec(name)
  if (named) return named[1].toLowerCase()
  if (!text || !/^\s*\{/.test(text)) return
  try {
    const data = JSON.parse(text.trim())
    if (['concentus-history-v1', 'concentus-history-v2'].includes(data.format)) return 'history'
    if (Array.isArray(data.isolated) && Object.keys(data).length === 1) return 'isolated'
    if (
      data.schema === 1 &&
      typeof data.version === 'string' &&
      typeof data.platform === 'string' &&
      Array.isArray(data.clients) &&
      data.storage &&
      typeof data.storage === 'object' &&
      Object.hasOwn(data, 'scans') &&
      Object.hasOwn(data, 'updates')
    )
      return 'diagnostics'
  } catch {
    // A code fragment or an ordinary text file need not be JSON.
  }
}
