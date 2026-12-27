// A literal substring can reverse a statement or change its amount. Apply
// the same checks to draft attribution, source links and early review, even
// when the reviewer supplied no contrasting quote. This verifies text only.
const negation = /(?:不(?:应|宜|再|要)?|未|别|否|无|勿|禁止|避免|\b(?:never|not|no)|n['’]t)[ \t]*$/iu
const splitStart = /(?:\p{Nd}(?:[.,，．])?|[+−－-]|(?:\p{Sc}|\b(?:USD|EUR|GBP|CNY|RMB))[ \t]*)$/iu
const splitEnd = /^(?:\p{Nd}|[.,，．]\p{Nd}|[ \t]*(?:\p{L}|\p{Sc}|[%％‰°]))/u

export function statementPosition(text, quote, opposite) {
  if (!quote) return -1
  const nested = opposite?.includes(quote)
  const firstNumber = /^[.,，．]?\p{Nd}/u.test(quote)
  const lastNumber = /\p{Nd}$/u.test(quote)
  const endsWithSeparator = /\p{Nd}[.,，．]$/u.test(quote)
  let offset = 0
  while (offset < text.length) {
    const i = text.indexOf(quote, offset)
    if (i < 0) break
    const end = i + quote.length
    if (nested) {
      const start = Math.max(0, end - opposite.length)
      const enclosing = text.slice(start, i + opposite.length).indexOf(opposite)
      if (enclosing >= 0) {
        offset = start + enclosing + opposite.length
        continue
      }
    }
    const prefix = text.slice(Math.max(0, i - 32), i)
    const suffix = text.slice(end, end + 32)
    if (
      !negation.test(prefix) &&
      !(firstNumber && splitStart.test(prefix)) &&
      !(lastNumber && splitEnd.test(suffix)) &&
      !(endsWithSeparator && /^\p{Nd}/u.test(suffix))
    )
      return i
    // A later independent occurrence in this same source can still match.
    offset = i + 1
  }
  return -1
}

// Clipping either edge of a transcript may hide a negation or digit.
export function matchesSource(source, rows, quote, opposite) {
  return (
    statementPosition(source.text, quote, opposite) >= 0 &&
    statementPosition(rows[source.index].output, quote, opposite) >= 0
  )
}
