// One JSON download works with browser download restrictions and both native
// save dialogs. Logical volumes cover byte ranges, even across UTF-8 boundaries.
// Only complete task slices are decoded. Every byte range is verified first.
const partSize = 8 * 1024 * 1024
const maxIndex = 64 * 1024
const legacy = 'concentus-history-v1'
const format = 'concentus-history-v2'
const suffix = ']}'
function requireValid(ok) {
  if (!ok) throw Error('Invalid history backup')
}
async function digest(blob) {
  const value = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, '0')).join('')
}
function checkCount(rows) {
  requireValid(Array.isArray(rows) && rows.length > 0 && rows.length <= 40)
}

export async function packHistory(rows, partBytes = partSize) {
  checkCount(rows)
  requireValid(Number.isSafeInteger(partBytes) && partBytes >= 1024 && partBytes <= partSize)
  const sizes = []
  const parts = []
  for (const row of rows) {
    const chunk = new Blob([JSON.stringify(row)])
    if (parts.length) parts.push(',')
    parts.push(chunk)
    sizes.push(chunk.size)
  }
  const body = new Blob(parts)
  const digests = []
  for (let i = 0; i < body.size; i += partBytes) digests.push(await digest(body.slice(i, i + partBytes)))
  const header = JSON.stringify({ format, partBytes, sizes, digests }).slice(0, -1) + ',"runs":[\n'
  requireValid(header.length < maxIndex)
  const blob = new Blob([header, body, suffix], { type: 'application/json' })
  // Run the actual restore reader before offering a download. An unreadable
  // export must never be presented as a usable backup.
  const verified = await unpackHistory(blob)
  requireValid(verified.every((r, i) => r.id === rows[i].id))
  return { blob, volumes: digests.length }
}
export async function unpackHistory(file) {
  const head = await file.slice(0, maxIndex).text()
  if (!head.startsWith('{"format":"' + format + '"')) {
    // Accept large pre-upgrade backups that the original importer rejected.
    requireValid(file.size <= 256 * 1024 * 1024)
    const data = JSON.parse(await file.text())
    requireValid(data?.format === legacy)
    checkCount(data.runs)
    return data.runs
  }
  const offset = head.indexOf('\n') + 1
  requireValid(
    offset > 0 &&
      head.slice(0, offset).endsWith(',"runs":[\n') &&
      /^[\x20-\x7e]+$/.test(head.slice(0, offset - 1)),
  )
  const { partBytes, sizes, digests } = JSON.parse(head.slice(0, offset) + suffix)
  checkCount(sizes)
  requireValid(Number.isSafeInteger(partBytes) && partBytes >= 1024 && partBytes <= partSize)
  requireValid(sizes.every((n) => Number.isSafeInteger(n) && n > 0))
  const length = sizes.reduce((a, b) => a + b, sizes.length - 1)
  requireValid(
    length + offset + suffix.length === file.size && (await file.slice(-suffix.length).text()) === suffix,
  )
  requireValid(Array.isArray(digests) && digests.length === Math.ceil(length / partBytes))
  const body = file.slice(offset, offset + length)
  for (let i = 0; i < digests.length; i++) {
    requireValid((await digest(body.slice(i * partBytes, (i + 1) * partBytes))) === digests[i])
  }
  const rows = []
  let at = 0
  for (const size of sizes) {
    if (at) {
      requireValid((await body.slice(at, at + 1).text()) === ',')
      at++
    }
    const data = await body.slice(at, at + size).arrayBuffer()
    rows.push(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)))
    at += size
  }
  return rows
}
