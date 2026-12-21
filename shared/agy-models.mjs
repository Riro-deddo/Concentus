// agy --output-format json models
// https://github.com/google-antigravity/antigravity-cli/issues/777
function jsonRows(output) {
  try {
    const { status, error, command } = JSON.parse(output)
    if (status === 'SUCCESS' && !error && command?.name === 'models') return command.data?.models
  } catch {
    // Incomplete output cannot establish model access.
  }
}

// Older releases print two columns. Without the typed command envelope,
// accept only identifiable model rows, never an arbitrary token or log prefix.
// https://antigravity.google/docs/cli/headless/
function textRows(output) {
  const rows = []
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue
    const match = /^([a-z0-9.-]{1,128})(?:\t| {2,})(\S.{0,255})$/.exec(line)
    if (!match) return
    const [, id, label] = match
    const known =
      (id.startsWith('gemini-') && /^Gemini\b/i.test(label)) ||
      (id.startsWith('gemini-pro-orchestrator') && /^Orchestrator\b/i.test(label)) ||
      (id.startsWith('claude-') && /^Claude\b/i.test(label)) ||
      (id.startsWith('gpt-oss-') && /^GPT[- ]OSS\b/i.test(label))
    if (!known) return
    rows.push({ id, label })
  }
  return rows
}

export function parseAgyModels(output) {
  if (typeof output !== 'string' || output.length > 1024 * 1024) return []
  const rows = output.trimStart().startsWith('{') ? jsonRows(output) : textRows(output)
  if (!Array.isArray(rows)) return []
  const ids = new Set()
  for (const row of rows) {
    const { id, label } = row ?? {}
    if (
      typeof id !== 'string' ||
      !/^[a-z0-9][a-z0-9_./:-]{0,127}$/i.test(id) ||
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 256 ||
      /\p{C}/u.test(label) ||
      Object.keys(row).some((key) => key !== 'id' && key !== 'label')
    )
      return []
    ids.add(id)
  }
  return [...ids]
}
