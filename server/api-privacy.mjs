// Inspect only text already selected for an API call. Do not read environment
// variables or scan files. Never return a match, excerpt, hash or credential.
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

export function sensitiveText(text, known) {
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

export function containsPassword(value, password) {
  if (!password || !value.includes(password)) return false
  if (password.length >= 8 || value.trim() === password) return true
  // Very short passwords can also be single letters or digits in code.
  // Check delimited values without treating every occurrence as a secret.
  let position = 0
  while ((position = value.indexOf(password, position)) !== -1) {
    const end = position + password.length
    if (
      !/[\p{L}\p{N}_]/u.test(value[position - 1] || '') &&
      !/[\p{L}\p{N}_]/u.test(value[end] || '') &&
      (password.length >= 4 ||
        /["'\x60=]/.test(value[position - 1] || '') ||
        value[end] === '@' ||
        /(?:password|passwd|pwd|密码|口令)\s*[:：=]?\s*$/i.test(
          value.slice(Math.max(0, position - 64), position),
        ))
    )
      return true
    position = end
  }
  return false
}
