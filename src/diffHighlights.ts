import { numberRanges, type AlignedRow } from './alignAnswers'

type Side = 'left' | 'right'
export type Row = Omit<AlignedRow, 'kind'> & { kind: AlignedRow['kind'] | 'distinct' }
type Span = { start: number; end: number }

// Show adjacent unmatched passages in the same space without claiming a
// word-for-word correspondence. Neither side is a revision of the other.
export function readingRows(rows: AlignedRow[]) {
  const pairs: Row[] = []
  for (const row of rows) {
    const prev = pairs.at(-1)
    if (
      prev &&
      ((prev.kind === 'left' && row.kind === 'right') || (prev.kind === 'right' && row.kind === 'left'))
    ) {
      prev.kind = 'distinct'
      prev.left ||= row.left
      prev.right ||= row.right
      prev.numbersChanged =
        numberRanges(prev.left)
          .map((n) => n.value)
          .join('|') !==
        numberRanges(prev.right)
          .map((n) => n.value)
          .join('|')
    } else {
      pairs.push({
        ...row,
        numbersChanged:
          row.numbersChanged ?? (row.kind !== 'same' && !!numberRanges(row.left || row.right).length),
      })
    }
  }
  return pairs
}

// Opposing comparison words can get lost in otherwise dissimilar sentences.
// Quote only literal words. A contrast doesn't establish who is correct.
const directions = [
  [/更高|高于|超过|\b(?:above|higher|greater|more)\b/i, /更低|低于|少于|\b(?:below|lower|less|fewer)\b/i],
  [
    /上升|增加|提高|增长|\b(?:rise|increase|increased|rising)\b/i,
    /下降|减少|降低|\b(?:fall|decrease|decreased|falling)\b/i,
  ],
  [/同意|支持|赞成|\b(?:approve|agree|support)\b/i, /反对|拒绝|\b(?:oppose|reject|disagree)\b/i],
]

function figures(text: string, other: string) {
  const here = numberRanges(text)
  const there = numberRanges(other)
  const seen = new Map<string, number>()
  for (const n of there) seen.set(n.value, (seen.get(n.value) ?? 0) + 1)
  const unique = here.filter((n) => {
    const count = seen.get(n.value)
    if (!count) return true
    seen.set(n.value, count - 1)
    return false
  })
  // A swap may leave both sets unchanged, e.g. two options trading prices.
  return (
    unique.length || here.length !== there.length ? unique : here.filter((n, i) => n.value !== there[i].value)
  ).slice(0, 64)
}

export function highlights(row: Row, side: Side, numeric: boolean): Span[] {
  if (row.kind === 'same') return []
  const text = row[side]
  const other = row[side === 'left' ? 'right' : 'left']
  if (numeric) return figures(text, other)
  const spans: Span[] = []
  let pos = 0,
    common = 0
  for (const part of row.parts ?? []) {
    if (side === 'left' ? part.added : part.removed) continue
    const end = pos + part.value.length
    if (part.added || part.removed) {
      if (part.value.trim()) spans.push({ start: pos, end })
    } else common += part.value.replace(/[\s\p{P}]/gu, '').length
    pos = end
  }
  // For very different wording the only word matches may be glue words.
  // Keep such passages readable instead of painting entire sentences.
  if (spans.length && common >= 0.32 * Math.max(text.length, other.length)) return spans
  const marks: Span[] = row.numbersChanged ? figures(text, other) : []
  if (row.kind === 'changed' && text.length + other.length <= 3000) {
    for (const [positive, negative] of directions) {
      const [ours, theirs] = positive.test(text) ? [positive, negative] : [negative, positive]
      const match = ours.exec(text)
      if (match && !theirs.test(text) && !ours.test(other) && theirs.test(other)) {
        marks.push({ start: match.index, end: match.index + match[0].length })
      }
    }
  }
  return marks.sort((a, b) => a.start - b.start)
}
