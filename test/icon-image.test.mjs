import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { normalizeIcon } from '../server/icon-image.mjs'

function chunk(name, data = Buffer.alloc(0)) {
  const buf = Buffer.alloc(data.length + 12)
  buf.writeUInt32BE(data.length)
  buf.write(name, 4)
  data.copy(buf, 8)
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4)
  return buf
}

function bitmap({ width = 1, height = 1, color = 6, raw, packed, extras = [] } = {}) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = color
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...extras,
    chunk('IDAT', packed ?? deflateSync(raw ?? Buffer.alloc(5))),
    chunk('IEND'),
  ])
}

test('PNG checks the full stream, retains transparency and drops metadata', () => {
  const palette = chunk('PLTE', Buffer.from([20, 30, 40]))
  const alpha = chunk('tRNS', Buffer.from([130]))
  const options = { color: 3, raw: Buffer.from([0, 0]) }
  const source = bitmap({ ...options, extras: [palette, alpha, chunk('iTXt', Buffer.from('discard'))] })
  const result = normalizeIcon(source, 'image/png')
  assert.equal(result.type, 'image/png')
  assert.deepEqual(result.bytes, bitmap({ ...options, extras: [palette, alpha] }))
  assert.deepEqual(normalizeIcon(result.bytes, result.type), result)
})

test('rejects wrong MIME, invalid dimensions, corrupt, animated and over-expanding PNGs', () => {
  const broken = bitmap()
  broken[20] ^= 1
  assert.throws(() => normalizeIcon(bitmap(), 'text/plain'))
  assert.throws(() => normalizeIcon(bitmap(), 'image/svg+xml'))
  assert.throws(() => normalizeIcon(Buffer.alloc(128 * 1024 + 1), 'image/png'))
  for (const input of [
    null,
    Buffer.from('<html>missing</html>'),
    broken,
    bitmap({ width: 0 }),
    bitmap({ width: 1025 }),
    bitmap({ height: 1025 }),
    bitmap({ color: 3 }),
    bitmap({ extras: [chunk('acTL')] }),
    bitmap({ raw: Buffer.alloc(4) }),
    bitmap({ raw: Buffer.alloc(1024 * 1024) }),
    bitmap({ raw: Buffer.from([5, 0, 0, 0, 0]) }),
    bitmap({ packed: Buffer.concat([deflateSync(Buffer.alloc(5)), Buffer.from('junk')]) }),
    bitmap().subarray(0, -1),
    Buffer.concat([bitmap(), Buffer.of(0)]),
  ])
    assert.throws(() => normalizeIcon(input, 'image/png'))
})

test('ICO only returns a complete, dimension-matched embedded PNG', () => {
  const image = bitmap()
  const icon = Buffer.concat([Buffer.alloc(22), image])
  icon.writeUInt16LE(1, 2)
  icon.writeUInt16LE(1, 4)
  icon[6] = icon[7] = 1
  icon.writeUInt32LE(image.length, 14)
  icon.writeUInt32LE(22, 18)
  for (const type of ['image/vnd.microsoft.icon', 'image/x-icon', 'image/ico'])
    assert.deepEqual(normalizeIcon(icon, type), { type: 'image/png', bytes: image })
  for (const index of [2, 4, 6, 7, 14, 18, 22]) {
    const bad = Buffer.from(icon)
    bad[index] ^= 1
    assert.throws(() => normalizeIcon(bad, 'image/x-icon'))
  }
})

const svg = (text) => normalizeIcon(Buffer.from(text), 'image/svg+xml')
const root = (body) => '<svg viewBox="0 0 48 48">' + body + '</svg>'
test('SVG rebuilds simple, nested static geometry with one namespace', () => {
  const result = svg(root("<g fill='#abc'><circle cx='2' cy='2' r='2'/><path d='M0 2L4 3z'/></g>"))
  assert.equal(result.type, 'image/svg+xml')
  assert.match(result.bytes.toString(), /xmlns="http:\/\/www.w3.org\/2000\/svg"/)
  assert.match(result.bytes.toString(), /<g fill="#abc"><circle/)
  assert.deepEqual(normalizeIcon(result.bytes, result.type), result)
})

test('SVG rejects active content, references, invalid markup and excessive sizes', () => {
  for (const body of [
    '<script/>',
    '<foreignObject/>',
    '<animate/>',
    '<style/>',
    '<use/>',
    '<image/>',
    '<path style="fill:red"/>',
    '<path onclick="x()"/>',
    '<path ONLOAD="x()"/>',
    '<path href="https://example.com"/>',
    '<path xlink:href="#a"/>',
    '<path fill="url(#a)"/>',
    '<path fill="url(https://example.com/logo)"/>',
    '<path fill="&#x75;rl(#a)"/>',
    '<path fill="red" fill="blue"/>',
    '<g><path/>',
    '<svg><path/></svg>',
    '<path /></svg><svg>',
    '<g>'.repeat(17) + '<path/>' + '</g>'.repeat(17),
    '<path/>'.repeat(513),
  ])
    assert.throws(() => svg(root('<circle r="5"/>' + body.replaceAll('<path', '<path d="M1 1L4 4"'))))
  const circle = '<circle r="5"/>'
  for (const input of [
    '<!DOCTYPE svg>' + root(circle),
    '<?xml-stylesheet href="https://example.com/x"?>' + root(circle),
    '<svg width="1025" height="3">' + circle + '</svg>',
    '<svg viewBox="0 0 99 1025">' + circle + '</svg>',
    '<svg viewBox="0 0 0 2">' + circle + '</svg>',
    '<svg xmlns="https://example.com" width="1" height="1">' + circle + '</svg>',
    root(circle) + root(circle),
    root(circle) + ' '.repeat(128 * 1024),
    '<' + 'a'.repeat(120000),
    root('<path/>'),
  ])
    assert.throws(() => svg(input))
})
