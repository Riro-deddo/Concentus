export { sensitiveText } from '../shared/privacy-review.mjs'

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
