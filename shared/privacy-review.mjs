import { blindContext, discussionContext, excerpt } from './discussion-context.mjs'
import { translator } from './language.mjs'

// Only inspect the selected text in memory. The browser never receives the
// server's known secrets or looks up the device's actual address or time zone.
const privateBlock = /-----BEGIN (?:[A-Z0-9-]+ )*PRIVATE KEY-----/
const keyLike = /\bsk-[a-z0-9_-]{30,}/i
const authorization =
  /\b(?:proxy-)?authorization["'\x60]?[ \t]*[:=][ \t]*["'\x60]?(?:Bearer|Basic)[ \t]+([a-z0-9._~+/=-]{12,})/gi
const authExample = /^(?:your[-_](?:api[-_]key|access[-_]token|token)(?:[-_]here)?|x+)$/i
const urlPassword = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/@:"'<>]{1,128}:[^\s/@<>"']{8,}@/i
const literal =
  /\b(?:[a-z0-9]{1,32}[_-]){0,4}(?:api[_-]?key|password|passwd|token|access[_-]?token|client[_-]?secret|secret[_-]?key|auth[_-]?token)["'\x60]?[ \t]*[:=][ \t]*["'\x60]?([^\s"'\x60,;{}<>()[\]]{10,})/gi
// A line ending can be escaped multiple times inside a JSON workspace prompt.
const reference =
  /^(?:(?:\+\+|--)?[a-z_$][\w$]*(?:\??\.[a-z_$][\w$]*)+|\$[A-Z_][A-Z0-9_]*|(?:access|refresh|auth)_token)(?:$|\\+[nrt])/i
const placeholder =
  /^(?:process\.env\.|os\.environ|import\.meta\.env\.|env\.|settings\.|config\.|your[-_]|example[-_]|redacted|placeholder|\*+$|x+$)/i

// Nested JSON is used in workspace file contents, history and peer reviews.
// Normalize escapes only in a short-lived inspection view, never in the payload.
function looksSensitive(text) {
  if (privateBlock.test(text) || urlPassword.test(text) || keyLike.test(text)) return true
  for (const [, value] of text.matchAll(authorization)) if (!authExample.test(value)) return true
  for (const match of text.matchAll(literal)) {
    const value = match[1]
    const prefix = match[0].slice(0, -value.length)
    // Code can refer to a secret without containing its value.
    if (!/["'\x60]$/.test(prefix) && (reference.test(value) || text[match.index + match[0].length] === '('))
      continue
    if (!placeholder.test(value) && /[a-z]/i.test(value) && /[0-9_./+=!@#$%&*-]/.test(value)) return true
  }
  return false
}

function inspectLayers(text, known) {
  if (typeof text !== 'string') return false
  for (let layer = 0; layer <= 3; layer++) {
    if (known(text) || looksSensitive(text)) return true
    if (!text.includes('\\')) break
    const next = text.replace(/\\(["\\\/nrt])/g, (_, c) => (c === 'n' || c === 'r' || c === 't' ? ' ' : c))
    if (text === next) break
    text = next
  }
  return false
}

const localPath =
  /(?:^|[^a-z0-9_])(?:[a-z]:[\\/]|\\\\[^\s\\]+\\|file:\/\/|~\/|\/(?:Users|Volumes|home|private|var|mnt|tmp|etc|root|opt|usr)\/)/i
const localHost =
  /\blocalhost\b|(?:^|[^\da-f:])(?:::1|(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[a-f\d:]{0,33}:[a-f\d]{1,4})(?![\da-f:])/i
const localV4 =
  /(?:^|[^\d.])((?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.(?:\d{1,3}\.){1,2}\d{1,3})(?!\d|\.\d)/g

function localNetwork(text) {
  if (localHost.test(text)) return true
  for (const [, address] of text.matchAll(localV4)) {
    const parts = address.split('.')
    if (parts.length === 4 && parts.every((part) => Number(part) <= 255)) return true
  }
  return false
}

// Match names and clock offsets present in the text. A plain date, clock,
// integer difference or mention of UTC alone is not a local time-zone clue.
const zoneName =
  /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Canada|Brazil|Mexico)\/[A-Za-z][\w+-]*(?:\/[A-Za-z][\w+-]*)?\b|\bEtc\/(?:GMT|UTC)\b|\bUS\/(?:Alaska|Arizona|Central|Eastern|Hawaii|Mountain|Pacific)\b|\b(?:Eastern|Central|Mountain|Pacific|China|India|Japan|Australian Eastern) (?:Standard|Daylight) Time\b|(?:北京|中国标准|太平洋标准|太平洋夏令|日本标准)时间|[东西](?:十[一二]?|[一二三四五六七八九]|1[0-2]|[1-9])区/i
const offsetField =
  /(?:\b(?:time[_ -]?zone|utc|tz)[_ -]?offset|时区偏移(?:量)?)["']?\s*[:=：]\s*["']?[+\-−]?\d{1,3}\b/i
const utcOffset = /\b(?:UTC|GMT)\s*[+\-−]\s*(?:(?:0?\d|1[0-3])(?::?[0-5]\d)?|14(?::?00)?)(?![\d:])/i
const clockOffset =
  /(?:^|[^\w.]|\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?)[+\-−](?:(?:0\d|1[0-3]):?[0-5]\d|14:?00)(?![\w:])/

// One decision for the preview, local persistence and final delivery. Never
// partially expose a credential-bearing field, including multiline values.
const keyFormat =
  /\b(?:sk-[a-z\d_-]{8,}|gh[pousr]_[a-z\d]{16,}|github_pat_[a-z\d_]{12,}|glpat-[a-z\d_-]{12,}|xox[baprs]-[a-z\d-]{12,}|(?:AKIA|ASIA)[A-Z\d]{16}|AIza[\w-]{30,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|Bearer\s+[\w./~+=-]{8,})/i
const loginUrl = /\b[a-z][a-z\d+.-]{1,20}:\/\/[^\s/@:"'<>]{1,128}:[^\s/@<>"']+@/i
const inlineSecret =
  /(?:\b(?:[a-z\d]{1,32}[_-]){0,4}(?:api[_ -]?key|password|passwd|pwd|token|secret|secret[_-]access[_-]key|cookie|authorization)|密码|密钥|令牌|口令)["'\x60]?\s*[=:：]\s*(["'\x60]?)([^\s"'\x60,;{}<>()[\]]+)/gi

export function sensitiveText(text, known = () => false) {
  return inspectLayers(text, (view) => {
    if (known(view) || loginUrl.test(view)) return true
    if (
      keyFormat.test(
        view.replace(/\bBearer\s+([\w./~+=-]+)/gi, (match, field) => (authExample.test(field) ? '' : match)),
      )
    )
      return true
    for (const match of view.matchAll(inlineSecret)) {
      const [, quoted, value] = match
      const field = match[0].slice(0, -value.length)
      if (/authorization/i.test(field) && /^(basic|bearer)$/i.test(value)) continue
      if (
        !quoted &&
        (reference.test(value) ||
          placeholder.test(value) ||
          ['(', '{'].includes(view[match.index + match[0].length]))
      )
        continue
      if (
        quoted ||
        /^(?:密码|口令|密钥|令牌)/.test(field) ||
        /cookie/i.test(field) ||
        (value.length >= 8 && /[\d_.+\/=!@#%&*-]/.test(value))
      )
        return true
    }
    return false
  })
}

// Return fixed categories only, even for server-side previews of local files.
export function scanPrivacy(text) {
  const found = []
  if (!text || typeof text !== 'string') return found
  if (localPath.test(text)) found.push('path')
  if (localNetwork(text)) found.push('network')
  if (zoneName.test(text) || offsetField.test(text) || utcOffset.test(text) || clockOffset.test(text))
    found.push('timezone')
  if (sensitiveText(text)) found.push('credential')
  return found
}

export function maskCredentials(text) {
  return sensitiveText(text) ? '••••••' : text
}

// A checkpoint can hold far more than the next model can read. Follow the
// same excerpt limits as the workflow and identify possible recipient slots
// without copying the whole transcript for every remaining request.
export function teamSources({ steps, team, resumeTeam, language }, pending) {
  if (!team || !resumeTeam) return []
  const { tasks, rows } = resumeTeam
  const count = steps.length
  const last = count * (1 + (team.rounds ?? 0)) + 1
  const t = translator(language)
  const { criteria, cap, sharedTasks } = team.blind
    ? blindContext(rows[0].output, count, t)
    : discussionContext(tasks, team, t)
  const result = []
  function add(kind, index, text, filter) {
    const slots = pending.filter(filter).map((i) => (i === last ? team.reviewer : (i - 1) % count))
    if (slots.length) result.push({ kind, index, text, slots: [...new Set(slots)] })
  }
  if (team.blind) {
    add('criteria', 0, criteria, (i) => !team.independent || i > count)
  } else {
    tasks.forEach((task, i) => {
      const index = i + 1
      const direct = !(team.independent && team.rounds) && pending.includes(index)
      if (direct && task !== sharedTasks[i]) add('assignment', index, task, (n) => n === index)
      // The live transcript only includes a task alongside a published proposal.
      if (team.live && !rows.some((r) => r.index === index) && !pending.includes(index)) return
      add(
        'assignment',
        index,
        sharedTasks[i],
        (n) => n > count || (n === index && direct && task === sharedTasks[i]),
      )
    })
  }
  for (const { index, output } of rows.slice(1)) {
    add('reply', index, excerpt(output, cap, t), (i) => {
      if (i === last) return true
      if (i <= count) return false
      if (team.blind) return index <= count && i - count !== index
      // A simultaneous round cannot see replies from that same round.
      return team.live || Math.ceil(i / count) > Math.ceil(index / count)
    })
  }
  return result
}
