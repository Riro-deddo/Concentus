import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Use the host's Node to inspect the archive without launching the client.
const [reference, portable, installer] = process.argv.slice(2)
const svg = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
assert.equal(svg(join(portable, 'app/dist/mark.svg')), svg(new URL('../../public/mark.svg', import.meta.url)))

const ico = readFileSync(join(portable, 'Concentus.ico'))
assert.ok(ico.equals(readFileSync(reference)), 'The packaged icon does not match the source artwork')
const client = readFileSync(join(portable, 'Concentus.exe'))
const setup = readFileSync(installer)
// Both the C# compiler and NSIS embed the PNG payloads as individual icon resources.
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
assert.equal(ico.readUInt16LE(4), sizes.length)
for (const [i, size] of sizes.entries()) {
  const entry = 6 + 16 * i
  const offset = ico.readUInt32LE(entry + 12)
  const length = ico.readUInt32LE(entry + 8)
  const png = ico.subarray(offset, offset + length)
  assert.equal(png.length, length)
  assert.equal(png.readUInt32BE(16), size)
  assert.equal(png.readUInt32BE(20), size)
  assert.ok(client.includes(png), `Missing ${size}px application icon`)
  assert.ok(setup.includes(png), `Missing ${size}px installer icon`)
}
console.log('Verified all ten application and installer icon sizes and the packaged web mark.')
