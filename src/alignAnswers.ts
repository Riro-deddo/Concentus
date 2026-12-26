import { diffArrays, type Change } from 'diff'
import { diffAnswers } from './diffText'

export type AlignedRow = {
  left: string
  right: string
  kind: 'same' | 'changed' | 'left' | 'right'
  parts?: Change[]
  numbersChanged?: boolean
}
type Alignment = { kind: 'ready'; rows: AlignedRow[] } | { kind: 'same' | 'too-long' | 'unaligned' }

const sentences =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'sentence' }) : null
const bullet = /^\s*(?:[-+*]|\d+[.)、])\s+/

// Attach all separators to a neighbour. Trimming for comparison must never
// change the text that the reader can select on either side.
function split(text: string) {
  const units: string[] = []
  let fence = ''
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+/g)) {
    if (units.length >= 4096) return
    const line = match[0]
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      units[units.length - 1] += line
      if (marker?.startsWith(fence) && marker === line.trim()) fence = ''
    } else if (marker) {
      fence = marker
      units.push(line)
    } else if (!line.trim() && units.length) {
      units[units.length - 1] += line
    } else if (
      bullet.test(line) ||
      /^(\s{4}|[#>|])/.test(line) ||
      !sentences ||
      !/[.!?。！？；，][^\r\n]/.test(line)
    ) {
      units.push(line)
    } else {
      for (const { segment } of sentences.segment(line)) {
        for (const piece of segment.split(/(?<=；)|(?<=，)(?=最终|综上|因此|总计)/)) {
          if (units.length >= 4096) return
          units.push(piece)
        }
      }
    }
  }
  return units
}

// Fold only characters with one UTF-16 code unit on both sides. Whole-string
// NFKC may change offsets, e.g. when a price follows an emoji or ligature.
function narrow(text: string) {
  return text
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/￥/g, '¥')
    .replace(/−/g, '-')
    .replace(/[\u00a0\u202f\u3000]/g, ' ')
}

const listMarker =
  /^([ \t]*(?:\d{1,9}[.)、](?=[ \t]|\p{Script=Han})|\(\d{1,9}\)(?=[ \t]|\p{Script=Han})|[-+][ \t]+))/u
const prefix = /(?:[+-][ \t]*(?:[$¥€£][ \t]*)?|[$¥€£][ \t]*(?:[+-][ \t]*)?)?/
const quantity = /(?:\d+(?:,\d{3}(?!\d))*(?:\.\d+|:\d{2}(?::\d{2})?)?|\.\d+)(?:e[+-]?\d+)?/
const suffix =
  /(?:[ \t]*(?:[%‰]|°[CF]|(?:ms|s|milliseconds?|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?|months?|years?|USD|CNY|EUR|GBP)\b|毫秒|小时|分钟|秒|天|周|个月|年|万元|美元|元|折))?/
const numbers = new RegExp(listMarker.source + '|' + prefix.source + quantity.source + suffix.source, 'gimu')

export function numberRanges(raw: string) {
  const text = narrow(raw)
  const spans: { start: number; end: number; value: string }[] = []
  for (const match of text.matchAll(numbers)) {
    if (match[1]) continue
    let start = match.index
    const end = start + match[0].length
    // P95, HTTP2 and similar labels aren't measured values.
    if (start && /[a-z_]/i.test(text[start - 1]) && /^\d/.test(match[0])) continue
    if (/^[+-]/.test(match[0])) {
      // In an expression such as 120 - 36 + (-2), only -2 is signed.
      let prev = start - 1
      while (prev >= 0 && /[ \t]/.test(text[prev])) prev--
      if (spans.at(-1)?.end === prev + 1 || text[prev] === ')') {
        start++
        while (/[ \t]/.test(text[start])) start++
      }
    }
    const value = text
      .slice(start, end)
      .replace(/[ \t,]/g, '')
      .replace(/(?:毫秒|milliseconds?|ms)$/i, 'ms')
    spans.push({ start, end, value })
  }
  return spans
}
const literals = (raw: string) => numberRanges(raw).map((n) => n.value)

function features(raw: string) {
  const text = narrow(raw).replace(bullet, '').replace(/[*_`]/g, '').trim().toLowerCase()
  const tokens = new Set<string>()
  for (const m of text.matchAll(/\p{Script=Han}|[a-z]+|[\p{L}\p{M}]+/gu)) {
    if (!/^(a|an|is|the|of|to|and)$/.test(m[0])) tokens.add(m[0])
    if (tokens.size >= 64) break
  }
  const figures = new Set(literals(raw).slice(0, 16))
  return {
    text,
    tokens,
    figures,
    template: text.replace(numbers, '#'),
    time: /\b\d{1,2}:\d{2}\b/.exec(text)?.[0],
    heading: /^#{1,6}\s/.test(text),
  }
}

// This is lexical alignment, not a judgement of correctness or agreement.
// A numbered list marker or a shared price alone isn't a subject.
function affinity(a: ReturnType<typeof features>, b: ReturnType<typeof features>) {
  if (a.text === b.text) return 1
  if (a.heading !== b.heading) return 0
  if (a.figures.size && b.figures.size && a.template === b.template) return 0.95
  let common = 0
  let longest = 0
  for (const token of a.tokens)
    if (b.tokens.has(token)) {
      common++
      longest = Math.max(longest, token.length)
    }
  if (!common || (common === 1 && longest === 1)) return 0
  const score = (2 * common) / (a.tokens.size + b.tokens.size)
  if (a.time && a.time === b.time) return Math.max(0.75, score)
  let matching = 0
  for (const n of a.figures) if (b.figures.has(n)) matching++
  if (matching && score >= 0.2) return Math.min(0.9, score + Math.min(0.35, 0.16 * matching))
  return score >= 0.4 ? score : 0
}

// Resolve only the gaps between exact anchors. Weighted common subsequence
// keeps both originals in reading order even when one model inserts a list.
function matchGap(left: string[], right: string[], push: (a: string, b: string) => void) {
  const a = left.map(features)
  const b = right.map(features)
  const score = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      score[i][j] = Math.max(score[i + 1][j], score[i][j + 1], affinity(a[i], b[j]) + score[i + 1][j + 1])
    }
  }
  let i = 0,
    j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && score[i][j] === score[i + 1][j]) push(left[i++], '')
    else if (j < b.length && score[i][j] === score[i][j + 1]) push('', right[j++])
    else push(left[i++], right[j++])
  }
}

export function alignAnswers(left: string, right: string): Alignment {
  if (left === right) return { kind: 'same' }
  if (left.length + right.length > 128_000) return { kind: 'too-long' }
  const a = split(left),
    b = split(right)
  if (!a || !b) return { kind: 'unaligned' }
  // This cap also bounds all gap matrices together to at most 36,864 pairs.
  const anchors = diffArrays(a, b, { maxEditLength: 384, timeout: 24 })
  if (!anchors) return { kind: 'unaligned' }
  const rows: AlignedRow[] = []
  function push(l: string, r: string) {
    const kind = l === r ? 'same' : !r ? 'left' : !l ? 'right' : 'changed'
    const last = rows.at(-1)
    if (kind !== 'changed' && last?.kind === kind) {
      last.left += l
      last.right += r
    } else rows.push({ left: l, right: r, kind })
  }
  let removed: string[] = []
  for (const [index, part] of anchors.entries()) {
    if (part.removed && anchors[index + 1]?.added) removed = part.value
    else if (part.added && removed.length) {
      matchGap(removed, part.value, push)
      removed = []
    } else {
      const value = part.value.join('')
      push(part.added ? '' : value, part.removed ? '' : value)
    }
  }
  if (left && right && !rows.some((r) => r.left.trim() && r.right.trim())) {
    // Independent passages can still expose amounts worth checking. Keep
    // them as two unmatched sides, never as a proposed word-level rewrite.
    if (!numberRanges(left).length || !numberRanges(right).length) return { kind: 'unaligned' }
  }

  // Cap tokenization, edit search and the number of highlighted DOM nodes
  // across the entire answer pair, not separately for every paragraph.
  const deadline = performance.now() + 40
  let chars = 24_000,
    spans = 1400
  for (const row of rows) {
    if (row.kind !== 'changed') continue
    row.numbersChanged = literals(row.left).join('|') !== literals(row.right).join('|')
    const cost = row.left.length + row.right.length
    if (cost > chars || spans <= 0 || performance.now() > deadline) continue
    chars -= cost
    const diff = diffAnswers(row.left, row.right)
    if (diff.kind === 'inline' && diff.parts.length <= spans) {
      row.parts = diff.parts
      spans -= diff.parts.length
    }
  }
  return { kind: 'ready', rows }
}
