import { Unzip, UnzipInflate } from 'fflate'
import { SaxesParser, type SaxesTagPlain } from 'saxes'

// Read only known XML parts in memory. Never unpack paths onto disk, load
// external relationships, evaluate formulae, or trust a claimed ZIP size.
function extract(buffer: ArrayBuffer, spreadsheet: boolean) {
  const parts = new Map<string, string>()
  const seen = new Set<string>()
  let entries = 0
  let expanded = 0
  const max = 20 * 1024 * 1024
  const zip = new Unzip((entry) => {
    if (++entries > 2048) throw Error('long')
    const name = entry.name
    if (/vbaProject\.bin$/i.test(name)) throw Error('macro')
    const needed = spreadsheet
      ? /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(
          name,
        )
      : name === 'word/document.xml'
    if (!needed) return
    if (seen.has(name)) throw Error('format')
    seen.add(name)
    if ((entry.originalSize ?? 0) > max - expanded || seen.size > 103) throw Error('long')
    const utf8 = new TextDecoder('utf-8', { fatal: true })
    let value = ''
    entry.ondata = (error, bytes, final) => {
      if (error) throw error
      expanded += bytes.length
      if (expanded > max) throw Error('long')
      value += utf8.decode(bytes, { stream: !final })
      if (final) parts.set(name, value)
    }
    entry.start()
  })
  zip.register(UnzipInflate)
  const data = new Uint8Array(buffer)
  for (let i = 0; i < data.length; i += 4096) zip.push(data.subarray(i, i + 4096), i + 4096 >= data.length)
  if (!parts.size || parts.size !== seen.size) throw Error('format')
  return parts
}

type Attributes = SaxesTagPlain['attributes']
function parse(
  xml: string | undefined,
  open: (tag: string, attrs: Attributes) => void,
  close?: (tag: string) => void,
  text?: (value: string, tag: string) => void,
) {
  if (!xml || /<!DOCTYPE/i.test(xml)) throw Error('format')
  const parser = new SaxesParser({ xmlns: false })
  const stack: string[] = []
  parser.on('opentag', ({ name, attributes }) => {
    const tag = name.split(':').at(-1)!
    if (stack.length >= 128) throw Error('format')
    stack.push(tag)
    open(tag, attributes)
  })
  parser.on('closetag', () => {
    const tag = stack.pop()!
    close?.(tag)
  })
  parser.on('text', (value) => text?.(value, stack.at(-1)!))
  parser.on('cdata', (value) => text?.(value, stack.at(-1)!))
  parser.write(xml).close()
}

function word(parts: Map<string, string>, append: (s: string) => void) {
  let body = false
  let deleted = 0
  let hidden = false
  parse(
    parts.get('word/document.xml'),
    (tag, attrs) => {
      if (tag === 'body') body = true
      if (tag === 'del' || tag === 'moveFrom') deleted++
      if (tag === 'vanish' && !/^(off|false|0)$/.test(attrs['w:val'])) hidden = true
      if (body && !deleted && !hidden) {
        if (tag === 'tab') append('\t')
        if (tag === 'br' || tag === 'cr') append('\n')
      }
    },
    (tag) => {
      if (tag === 'body') body = false
      if (tag === 'del' || tag === 'moveFrom') deleted--
      if (tag === 'r') hidden = false
      if (tag === 'p' && body && !deleted) append('\n')
    },
    (value, tag) => {
      if (tag === 't' && body && !deleted && !hidden) append(value)
    },
  )
}

function workbook(parts: Map<string, string>, append: (s: string) => void) {
  const strings: string[] = []
  const sheets: { id: string; name: string }[] = []
  const paths = new Map<string, string>()
  parse(parts.get('xl/_rels/workbook.xml.rels'), (tag, attrs) => {
    if (tag !== 'Relationship' || attrs.TargetMode === 'External') return
    const name = attrs.Target?.replace(/^\/?xl\//, '')
    if (/^worksheets\/sheet\d+\.xml$/.test(name)) paths.set(attrs.Id, 'xl/' + name)
  })
  parse(parts.get('xl/workbook.xml'), (tag, attrs) => {
    if (tag === 'sheet' && (!attrs.state || attrs.state === 'visible'))
      sheets.push({ id: attrs['r:id'], name: attrs.name })
  })
  if (sheets.length > 100) throw Error('long')
  const shared = parts.get('xl/sharedStrings.xml')
  if (shared) {
    let value = ''
    parse(
      shared,
      (tag) => {
        if (tag === 'si') value = ''
      },
      (tag) => {
        if (tag === 'si') {
          if (strings.length >= 200000) throw Error('long')
          strings.push(value)
        }
      },
      (s, tag) => {
        if (tag === 't') value += s
      },
    )
  }
  for (const sheet of sheets) {
    const path = paths.get(sheet.id)
    if (!path) continue
    const hidden = new Uint8Array(16385)
    let skip = false
    let column = 0
    let last = 0
    let cell = ''
    let kind = ''
    let hasContent = false
    let hasRow = false
    parse(
      parts.get(path),
      (tag, attrs) => {
        if (tag === 'col' && /^(true|1)$/.test(attrs.hidden))
          hidden.fill(1, Math.max(1, Number(attrs.min)), Math.min(16385, Number(attrs.max) + 1))
        if (tag === 'row') {
          skip = /^(true|1)$/.test(attrs.hidden)
          column = last = 0
          hasRow = false
        }
        if (tag !== 'c') return
        kind = attrs.t
        cell = ''
        const ref = attrs.r?.match(/^[A-Z]{1,3}/)?.[0]
        column = ref ? [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) : column + 1
        if (column > 16384) throw Error('format')
      },
      (tag) => {
        if (tag === 'row' && hasRow) append('\n')
        if (tag !== 'c' || !cell || skip || hidden[column]) return
        if (kind === 's') {
          if (!/^\d+$/.test(cell) || Number(cell) >= strings.length) throw Error('format')
          cell = strings[Number(cell)]
        }
        if (kind === 'b') cell = cell === '1' ? 'TRUE' : 'FALSE'
        if (!hasContent) append('[' + sheet.name + ']\n')
        hasContent = hasRow = true
        append('\t'.repeat(Math.max(0, column - last - 1)) + cell)
        last = column - 1
      },
      (s, tag) => {
        if (tag === 'v' || (tag === 't' && kind === 'inlineStr')) cell += s
      },
    )
  }
}

self.onmessage = ({ data: { buffer, type, limit } }) => {
  try {
    let text = ''
    function append(s: string) {
      if (text.length + s.length > limit) throw Error('long')
      text += s
    }
    const sheet = type === 'xlsx'
    const parts = extract(buffer, sheet)
    if (sheet) workbook(parts, append)
    else word(parts, append)
    self.postMessage({ text: text.trim() })
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    self.postMessage({ code: ['long', 'macro'].includes(code) ? code : 'office' })
  }
}
