import { posix } from 'node:path'
import { openFolder, validatePaths, WorkspaceFileError } from './workspace-files.mjs'
import { isTestPath, pairedFiles } from '../shared/workspace-tests.mjs'

const vocabulary = [
  [/登录|登陆|sign.?in|login/, ['login', 'signin', 'auth']],
  [/按钮|button/, ['button']],
  [/页面|界面|前端|布局|layout/, ['layout', 'views', 'style', 'page', 'ui']],
  [/网络|连接|请求|network/, ['network', 'connect', 'fetch', 'request']],
  [/搜索|查找/, ['search', 'filter']],
  [/配置|设置/, ['config', 'settings']],
  [/支付|结算/, ['payment', 'checkout']],
  [/订单/, ['order']],
  [/购物车/, ['cart']],
  [/上传|附件/, ['upload', 'attachment']],
  [/帮助|文档|说明书/, ['readme', 'guide', 'help']],
  [/更新|升级|回滚/, ['update', 'upgrade', 'rollback']],
  [/留言|讨论/, ['board', 'discussion']],
  [/预算|费用/, ['budget', 'cost']],
]
const trivial =
  /^(the|and|for|from|fix|add|remove|review|check|this|with|please|source|file|code|issue|bug|test|tests|spec|src|ts[x]?|js[x]?|json|mjs|cjs|css|html)$/
function searchTerms(prompt) {
  // Bound both the size of each comparison and the number per file.
  const words = prompt.match(/[\p{Script=Han}]{2,32}|[a-z][a-z_0-9-]{2,63}/gu) ?? []
  const terms = new Set(words.filter((s) => !trivial.test(s)).slice(0, 20))
  for (const [hint, aliases] of vocabulary) if (hint.test(prompt)) for (const word of aliases) terms.add(word)
  return [...terms].slice(0, 30)
}

function inspect(path, content, prompt, terms) {
  const lower = path.toLowerCase()
  const name = posix.basename(lower)
  const text = content.slice(0, 32768).toLowerCase()
  let score = 0,
    reason = 'content'
  for (const term of terms) {
    if (name.includes(term)) {
      score += 12
      reason = 'name'
    } else if (lower.includes('/' + term + '/') || lower.startsWith(term + '/')) {
      score += 5
      reason = 'name'
    } else if (text.includes(term)) score += 2
  }
  if (prompt.includes(lower) || prompt.includes(name)) {
    score += prompt.includes(lower) ? 100 : 72
    reason = 'explicit'
  }
  if (score && isTestPath(path) && !/测试|回归|\b(?:test|spec)s?\b/.test(prompt)) score -= 1
  const imports = []
  for (const [, specifier] of text.matchAll(
    /(?:\bfrom|\bimport|\brequire|@import)\s*(?:\(\s*)?['"](\.{1,2}\/[^'"\r\n]{1,230})['"]/g,
  )) {
    if (imports.length === 32) break
    // Paths are identifiers in the eligible file list. Never open an import.
    imports.push(posix.join(posix.dirname(lower), specifier))
  }
  return { path, score, reason, bytes: Buffer.byteLength(content), imports }
}

function rank(records, selected, excluded) {
  const paths = [...records.keys()]
  const compare = (a, b) => b.score - a.score || a.path.localeCompare(b.path, 'en')
  const ranked = [...records.values()].filter((r) => r.score > 0 && !selected.has(r.path)).sort(compare)
  const seeds = [...selected].filter((p) => !excluded.has(p) && records.has(p))
  for (const record of ranked.slice(0, 3)) {
    if (record.score >= 10 || !seeds.length) seeds.push(record.path)
  }
  function link(path, reason, score) {
    const r = records.get(path)
    if (r && r.score <= score && r.reason !== 'explicit') {
      r.score = score
      r.reason = reason
    }
  }
  // Keep identical module names in separate packages distinct. Ambiguous
  // extensionless imports are not evidence for recommending either module.
  const names = new Map()
  for (const path of paths) {
    const lower = path.toLowerCase()
    const stem = lower.replace(/\.[^./]+$/, '')
    for (const key of new Set([lower, stem, stem.replace(/\/index$/, '')]))
      names.set(key, names.has(key) ? null : path)
  }
  for (const origin of seeds) {
    const record = records.get(origin)
    const score = selected.has(origin) ? 45 : Math.max(1, record.score - 1)
    for (const path of pairedFiles(origin, paths)) link(path, isTestPath(path) ? 'test' : 'source', score)
    for (const key of record.imports) {
      const match = names.get(key)
      if (match && match !== origin) link(match, 'import', Math.max(1, score - 1))
    }
  }
  return [...records.values()]
    .filter((r) => r.score > 0 && !selected.has(r.path))
    .sort(compare)
    .slice(0, 10)
    .map(({ path, bytes, reason }) => ({ path, bytes, reason }))
}

export async function suggestFiles(root, { prompt, paths, excluded }, signal, privatePath) {
  validatePaths(paths)
  validatePaths(excluded)
  const selected = new Set(paths)
  const blocked = new Set(excluded)
  if (
    typeof prompt !== 'string' ||
    prompt.length > 12000 ||
    !prompt.isWellFormed() ||
    excluded.some((p) => !selected.has(p))
  )
    throw new WorkspaceFileError('请检查文件选择和任务长度。', 'Check file selection and prompt length.')
  const task = prompt.trim().toLowerCase().replaceAll('\\', '/')
  const terms = searchTerms(task)
  const records = new Map()
  let selectedBytes = 0
  // One explicit, read-only pass over the same files that populate the
  // explorer. Retain scores, sizes and imports in memory only for this call.
  const folder = await openFolder(
    root,
    (path, content, kind) => {
      if (blocked.has(path)) return
      if (kind) {
        if (selected.has(path)) selectedBytes += Buffer.byteLength(content)
        return
      }
      const record = inspect(path, content, task, terms)
      records.set(path, record)
      if (selected.has(path)) selectedBytes += record.bytes
    },
    signal,
    privatePath,
  )
  if (paths.some((p) => !blocked.has(p) && !folder.files.includes(p)))
    throw new WorkspaceFileError('请刷新项目文件后重试。', 'Refresh project files and try again.')
  return { suggestions: rank(records, selected, blocked), selectedBytes, truncated: folder.truncated }
}
