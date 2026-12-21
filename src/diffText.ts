import { diffArrays, diffLines, type Change } from 'diff'

// diffWords can normalize whitespace. Keep the original separators in the
// tokens so removing either side of the diff reconstructs the other verbatim.
const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null
const tokens = (text: string) =>
  words ? Array.from(words.segment(text), (part) => part.segment) : Array.from(text)

type Difference = { kind: 'same' | 'too-long' | 'unaligned' } | { kind: 'inline' | 'lines'; parts: Change[] }

export function diffAnswers(base: string, comparison: string): Difference {
  if (base === comparison) return { kind: 'same' }
  // jsdiff's time limits cover the search, not tokenization or DOM size.
  const size = base.length + comparison.length
  if (size > 128_000) return { kind: 'too-long' }
  if (size <= 24_000) {
    const changes = diffArrays(tokens(base), tokens(comparison), { maxEditLength: 640, timeout: 40 })
    if (changes) {
      return {
        kind: 'inline',
        parts: changes.map((change) => ({ ...change, value: change.value.join('') })),
      }
    }
  }
  const parts = diffLines(base, comparison, { maxEditLength: 320, timeout: 20 })
  if (!parts?.some((p) => !p.added && !p.removed && p.value.trim())) return { kind: 'unaligned' }
  return { kind: 'lines', parts }
}
