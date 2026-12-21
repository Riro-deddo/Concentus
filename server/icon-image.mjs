import { crc32, inflateSync } from 'node:zlib'

const limit = 128 * 1024
const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex')
const dimensions = (n) => n >= 1 && n <= 1024

function check(ok) {
  if (!ok) throw Error('图标格式或尺寸不符合要求。')
}

// Only keep single-frame, non-interlaced PNGs. Drop metadata (including
// compressed profiles) instead of passing untrusted extra chunks downstream.
function png(bytes, expectedWidth, expectedHeight) {
  check(bytes.subarray(0, 8).equals(pngMagic))
  const keep = [pngMagic]
  const data = []
  let width, height, depth, color, channels
  let palette = 0
  let alpha = false
  let ended = false
  for (let pos = 8; pos + 12 <= bytes.length; ) {
    const size = bytes.readUInt32BE(pos)
    const end = pos + 8 + size
    check(end + 4 <= bytes.length)
    const kind = bytes.toString('latin1', pos + 4, pos + 8)
    check(crc32(bytes.subarray(pos + 4, end)) === bytes.readUInt32BE(end))
    const chunk = bytes.subarray(pos, end + 4)
    const payload = bytes.subarray(pos + 8, end)
    pos = end + 4
    if (!width) {
      check(kind === 'IHDR' && size === 13)
      width = payload.readUInt32BE(0)
      height = payload.readUInt32BE(4)
      check(dimensions(width) && dimensions(height))
      if (expectedWidth) check(width === expectedWidth && height === expectedHeight)
      depth = payload[8]
      color = payload[9]
      channels = [1, 0, 3, 1, 2, 0, 4][color]
      check(channels && (depth === 8 || (channels === 1 && [1, 2, 4].includes(depth))))
      check(payload[10] === 0 && payload[11] === 0 && payload[12] === 0)
    } else if (kind === 'PLTE') {
      check(!data.length && !alpha && !palette && color !== 0 && color !== 4)
      palette = size / 3
      check(size > 0 && size % 3 === 0 && palette <= 2 ** depth)
    } else if (kind === 'tRNS') {
      check(!data.length && !alpha && size > 0)
      check((color === 3 && size <= palette) || (color === 0 && size === 2) || (color === 2 && size === 6))
      alpha = true
    } else if (kind === 'IDAT') {
      check(!ended && (color !== 3 || palette > 0) && data.length < 256)
      data.push(payload)
    } else if (kind === 'IEND') {
      check(pos === bytes.length && !size && data.length)
      const stride = 1 + Math.ceil((width * depth * channels) / 8)
      const packed = Buffer.concat(data)
      const { buffer, engine } = inflateSync(packed, { info: true, maxOutputLength: stride * height })
      check(buffer.length === stride * height && engine.bytesWritten === packed.length)
      for (let i = 0; i < buffer.length; i += stride) check(buffer[i] <= 4)
      return { type: 'image/png', bytes: Buffer.concat([...keep, chunk]) }
    } else {
      check(/^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(kind) && !['acTL', 'fcTL', 'fdAT'].includes(kind))
      if (data.length) ended = true
      continue
    }
    keep.push(chunk)
  }
  throw Error('PNG 文件不完整。')
}

// The ICO container itself is never returned. Extract just one PNG, without
// attempting to decode Windows bitmap entries or trusting the declared size.
function ico(bytes) {
  check(bytes.length >= 6 && bytes.readUInt32LE(0) === 0x10000)
  const count = bytes.readUInt16LE(4)
  const table = 6 + count * 16
  check(count > 0 && count <= 32 && bytes.length >= table)
  let best
  for (let i = 6; i < table; i += 16) {
    const width = bytes[i] || 256
    const height = bytes[i + 1] || 256
    const size = bytes.readUInt32LE(i + 8)
    const offset = bytes.readUInt32LE(i + 12)
    check(offset >= table && size > 0 && offset + size <= bytes.length)
    const entry = bytes.subarray(offset, offset + size)
    if (entry.subarray(0, 8).equals(pngMagic) && (!best || width * height > best.width * best.height))
      best = { width, height, entry }
  }
  check(best)
  return png(best.entry, best.width, best.height)
}

const namespace = 'http://www.w3.org/2000/svg'
const shapes = new Map([
  ['path', ['d']],
  ['circle', ['r']],
  ['ellipse', ['rx', 'ry']],
  ['rect', ['width', 'height']],
  ['line', ['x2', 'y2']],
  ['polygon', ['points']],
  ['polyline', ['points']],
])
const colors = /^(?:#[a-f0-9]{3,4}|#[a-f0-9]{6}|#[a-f0-9]{8}|[a-z]{1,24})$/i
const number = /^-?(?:\d{1,6}(?:\.\d{1,12})?|\.\d{1,12})$/
function svgAttribute(name, value, root) {
  if (name === 'xmlns') return root && value === namespace
  if (name === 'viewBox') {
    const v = value.split(/[\s,]+/)
    return root && v.length === 4 && v.every((n) => number.test(n)) && dimensions(+v[2]) && dimensions(+v[3])
  }
  if (name === 'width' || name === 'height') {
    const n = value.replace(/px$/, '')
    return number.test(n) && dimensions(+n)
  }
  if (name === 'fill' || name === 'stroke') return colors.test(value)
  if (name === 'fill-rule' || name === 'clip-rule') return value === 'evenodd' || value === 'nonzero'
  if (name === 'stroke-linecap') return ['butt', 'round', 'square'].includes(value)
  if (name === 'stroke-linejoin') return ['miter', 'round', 'bevel'].includes(value)
  if (name === 'd') return /^[Mm][\s,0-9.MmLlHhVvCcSsQqTtAaZzEe+-]+$/.test(value) && /\d/.test(value)
  if (name === 'points') return /^[\s,0-9.+-]+$/.test(value)
  if (
    /^(?:x|y|cx|cy|r|rx|ry|x1|y1|x2|y2|stroke-width|stroke-miterlimit|opacity|fill-opacity|stroke-opacity)$/.test(
      name,
    )
  )
    return number.test(value)
  return false
}

// Parse a tiny grammar of static shapes. Never return input markup verbatim,
// decode XML entities, permit CSS, or follow references (even local ones).
function svg(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
  check(!/[&!?\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))
  const tag = /<\/?([a-z]{1,8})([^<>]*)>/y
  const attr = /\s+([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
  const stack = []
  const parts = []
  let count = 0
  let shapesFound = 0
  for (let pos = 0; pos < text.length; ) {
    tag.lastIndex = pos
    const match = tag.exec(text)
    check(match && ++count <= 512)
    const [raw, name, rest] = match
    const root = !parts.length
    if (raw.startsWith('</')) {
      check(!rest.trim() && stack.pop() === name)
      parts.push('</' + name + '>')
    } else {
      check(root ? name === 'svg' : stack.at(-1) === 'svg' || stack.at(-1) === 'g')
      check(root || name === 'g' || shapes.has(name))
      const empty = rest.endsWith('/')
      const attrs = (empty ? rest.slice(0, -1) : rest).trimEnd()
      const seen = new Set()
      let open = '<' + name
      for (let i = 0; i < attrs.length; ) {
        attr.lastIndex = i
        const pair = attr.exec(attrs)
        check(pair)
        const key = pair[1]
        const value = (pair[2] ?? pair[3]).trim()
        check(!seen.has(key) && svgAttribute(key, value, root))
        seen.add(key)
        open += ' ' + key + '="' + value + '"'
        i = attr.lastIndex
      }
      if (root) {
        check(seen.has('viewBox') || (seen.has('width') && seen.has('height')))
        if (!seen.has('xmlns')) open += ' xmlns="' + namespace + '"'
      }
      if (shapes.has(name)) {
        check(shapes.get(name).every((key) => seen.has(key)))
        shapesFound++
      }
      parts.push(open + (empty ? '/>' : '>'))
      if (!empty) stack.push(name)
      check(stack.length <= 16)
    }
    pos = tag.lastIndex
    while (pos < text.length && /\s/.test(text[pos])) pos++
  }
  check(shapesFound && !stack.length)
  const result = Buffer.from(parts.join(''))
  check(result.length <= limit)
  return { type: 'image/svg+xml', bytes: result }
}

export function normalizeIcon(bytes, type) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit)
  if (type === 'image/png') return png(bytes)
  if (type === 'image/svg+xml') return svg(bytes)
  if (['image/x-icon', 'image/vnd.microsoft.icon', 'image/ico'].includes(type)) return ico(bytes)
  throw Error('不支持的图标类型。')
}
