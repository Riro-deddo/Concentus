import { Script } from 'node:vm'
import { validateChanges, WorkspaceFileError } from './workspace-files.mjs'

function invalid() {
  throw new WorkspaceFileError(
    '文件方案无效。每个文件只能提供完整内容或一组替换，增量修改仅适用于已选文件。',
    'Supply either full content or edits per file. Only selected files can be patched.',
  )
}

function ambiguous() {
  throw new WorkspaceFileError(
    '无法唯一定位修改位置或替换范围重叠。请使用不重复的原文片段重试。',
    'Missing, ambiguous or overlapping edit anchors. Retry with unique excerpts of the original text.',
  )
}

function replaceRanges(source, edits) {
  if (typeof source !== 'string' || !Array.isArray(edits) || !edits.length || edits.length > 64) invalid()
  // Tolerate model-normalized newlines for uniform files. Mixed files need exact matches.
  const crlf = source.includes('\r\n')
  const mixed = crlf && /(?<!\r)\n/.test(source)
  const normalize = (text) => {
    if (typeof text !== 'string' || !text.isWellFormed() || text.length > 128 * 1024) invalid()
    return mixed ? text : text.replace(/\r?\n/g, crlf ? '\r\n' : '\n')
  }
  let bytes = 0
  const spans = edits.map((edit) => {
    const find = normalize(edit?.find)
    const replace = normalize(edit?.replace)
    bytes += Buffer.byteLength(replace)
    if (!find || bytes > 128 * 1024) invalid()
    const start = source.indexOf(find)
    // Advance by one, not find.length, to detect overlapping occurrences.
    if (start < 0 || source.indexOf(find, start + 1) !== -1) ambiguous()
    const end = start + find.length
    if (source.slice(start - 1, start + 1) === '\r\n' || source.slice(end - 1, end + 1) === '\r\n')
      ambiguous()
    return { start, end, replace }
  })
  let cursor = 0
  let result = ''
  for (const { start, end, replace } of spans.sort((a, b) => a.start - b.start)) {
    if (start < cursor) ambiguous()
    result += source.slice(cursor, start) + replace
    cursor = end
  }
  return result + source.slice(cursor)
}

// Both formats converge here before the existing on-disk scope and conflict checks.
export function expandEdits(files, selected) {
  if (!Array.isArray(files) || files.length > 32 || !Array.isArray(selected)) invalid()
  if (!files.length) return []
  const originals = new Map(selected.map((f) => [f.path, f.content]))
  const changes = files.map((file) => {
    if (typeof file?.path !== 'string' || Object.hasOwn(file, 'content') === Object.hasOwn(file, 'edits'))
      invalid()
    const before = originals.get(file.path) ?? null
    const after = Object.hasOwn(file, 'edits') ? replaceRanges(before, file.edits) : file.content
    return { path: file.path, before, after }
  })
  validateChanges(changes)
  return changes.map(({ path, after }) => ({ path, content: after }))
}

function inspectJavaScript(code, notes) {
  if (/^[ \t]*(?:import|export)\s/m.test(code) && /\b(?:module\.exports|require\s*\()/.test(code))
    notes.add('Check for mixed ES module and CommonJS syntax.')
  // Parse only. Skip unsupported module constructs rather than treating them as script errors.
  const body = code
    .replace(/^[ \t]*import[ \t][^'"\r\n;]*['"][^'"\r\n]+['"];?[ \t]*$/gm, '')
    .replace(/^[ \t]*export[ \t]+(?=(?:async[ \t]+)?(?:function|class|let|const|var)\b)/gm, '')
  if (/\b(?:import|export|await)\b/.test(body)) return
  try {
    new Script(body, { displayErrors: false })
  } catch {
    notes.add('Check JavaScript syntax in this contribution.')
  }
}

// Feedback is advisory, bounded, and never includes parser diagnostics or file data.
export function checkContribution(text, selected) {
  const notes = new Set()
  if (typeof text !== 'string' || text.length > 256 * 1024) return []
  if (/^<<<<<<< /m.test(text) && /^>>>>>>> /m.test(text)) notes.add('Resolve leftover conflict markers.')
  function inspectJSON(raw) {
    let obj
    try {
      obj = JSON.parse(raw)
    } catch {
      return
    }
    if (!Array.isArray(obj?.files) && !(obj?.path && ('edits' in obj || 'content' in obj))) return
    try {
      const files = expandEdits(obj.files ?? [obj], selected)
      for (const f of files) if (f.content && /\.[cm]?js$/i.test(f.path)) inspectJavaScript(f.content, notes)
    } catch {
      notes.add('Check proposed file paths, sizes and unique edit anchors against the original files.')
    }
  }
  if (text.trimStart().startsWith('{')) inspectJSON(text)
  let opening,
    count = 0
  for (const fence of text.matchAll(/^```([^\r\n]*)\r?$/gm)) {
    if (!opening) opening = fence
    else if (!fence[1].trim()) {
      const lang = opening[1].trim().toLowerCase()
      const code = text.slice(opening.index + opening[0].length, fence.index)
      if (lang === 'json') inspectJSON(code)
      if (['js', 'mjs', 'javascript'].includes(lang)) inspectJavaScript(code, notes)
      opening = undefined
      if (++count >= 8 || notes.size >= 3) break
    }
  }
  return [...notes].slice(0, 3)
}
