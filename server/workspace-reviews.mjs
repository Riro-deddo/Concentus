// A user explicitly parks one review. Only the opaque retrieval key enters
// the local draft store. File snapshots never enter browser history or chat.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ttl = 7 * 86400000
const max = 12 * 1024 * 1024
const file = (dir, key) => join(dir, createHash('sha256').update(key).digest('hex') + '.review')

async function directory(dataDir) {
  const dir = join(dataDir, 'reviews')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid review directory')
  return dir
}

export async function cleanReviews(dataDir) {
  if (!dataDir) return
  if (!(await lstat(join(dataDir, 'reviews')).catch(() => undefined))) return
  const dir = await directory(dataDir)
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.review$/.test(entry.name)) continue
    const path = join(dir, entry.name)
    const stat = await lstat(path).catch(() => undefined)
    if (stat?.isFile() && Date.now() - stat.mtimeMs >= ttl) await unlink(path).catch(() => {})
  }
}

export async function saveReview(dataDir, projectKey, pending) {
  const dir = await directory(dataDir)
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(projectKey))
  const bytes = cipher.update(JSON.stringify({ time: Date.now(), pending }))
  const envelope = Buffer.concat([iv, bytes, cipher.final(), cipher.getAuthTag()])
  if (envelope.length > max) throw Error('Review too large')
  await writeFile(file(dir, key), envelope, { flag: 'wx', mode: 0o600 })
  return key.toString('hex')
}

export async function loadReview(dataDir, projectKey, ticket, remove = false) {
  if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) throw Error('Invalid ticket')
  const key = Buffer.from(ticket, 'hex')
  const dir = await directory(dataDir)
  const path = file(dir, key)
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > max || stat.nlink !== 1) throw Error('Invalid file')
  const bytes = await readFile(path)
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(projectKey))
  cipher.setAuthTag(bytes.subarray(-16))
  const { time, pending } = JSON.parse(
    Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString(),
  )
  if (remove) return unlink(path)
  if (Date.now() - time >= ttl) throw Error('Expired')
  return pending
}
