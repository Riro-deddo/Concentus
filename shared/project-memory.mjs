export const maxProjectNotes = 4000

export function memoryKey(projectKey) {
  if (typeof projectKey !== 'string' || !/^[0-9a-f]{64}$/.test(projectKey)) throw Error('Invalid project key')
  return 'concentus:project:v1:' + projectKey
}

export function validNotes(notes) {
  return (
    typeof notes === 'string' &&
    notes.length <= maxProjectNotes &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(notes) &&
    !/[\uD800-\uDFFF]/u.test(notes)
  )
}

// Project history records only counters and coarse state. Never persist paths,
// prompts, model identifiers, replies, patches, permissions to write or share.
function progress({ time, status, files, models, speed, mode, restoredAt }) {
  if (
    !Number.isSafeInteger(time) ||
    time <= 0 ||
    time > 8.64e15 ||
    !['started', 'stopped', 'answered', 'pending', 'applied', 'discarded', 'undone'].includes(status) ||
    !Number.isInteger(files) ||
    files < 0 ||
    files > 32 ||
    !Number.isSafeInteger(models) ||
    models < 1 ||
    !['fast', 'balanced', 'deep'].includes(speed)
  )
    throw Error('Invalid project progress')
  return {
    time,
    status,
    files,
    models,
    speed,
    mode: mode === 'read' ? 'read' : 'review',
    ...(Number.isSafeInteger(restoredAt) && restoredAt >= time && restoredAt <= 8.64e15 && { restoredAt }),
  }
}

export function readMemory(storage, projectKey) {
  const raw = storage.getItem(memoryKey(projectKey))
  if (raw === null) return { notes: '' }
  const { notes, last } = JSON.parse(raw)
  if (!validNotes(notes)) throw Error('Invalid project notes')
  return { notes, ...(last && { last: progress(last) }) }
}

export function saveMemory(storage, projectKey, changes) {
  const record = readMemory(storage, projectKey)
  if (changes.notes !== undefined) {
    if (!validNotes(changes.notes) || changes.previous !== record.notes) throw Error('Invalid or stale notes')
    record.notes = changes.notes.trim()
  }
  if (changes.last) record.last = progress(changes.last)
  storage.setItem(memoryKey(projectKey), JSON.stringify(record))
  return record
}

// A local draft only. Always let the user inspect it before choosing Save.
export function summaryDraft(notes, summary) {
  let code = false
  const excerpt = summary
    .split('\n')
    .filter((line) => {
      if (/^\s*(?:\x60{3}|~~~)/.test(line)) {
        code = !code
        return false
      }
      return !code && !/password|token|secret|api[_ -]?key|private key|bearer\s|密码|密钥|令牌/i.test(line)
    })
    .join('\n')
    .trim()
    .slice(0, 1000)
  return [notes.trim(), excerpt]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, maxProjectNotes)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim()
}
