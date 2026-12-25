// A user explicitly parks one review. Only the opaque retrieval key enters
// the local draft store. File snapshots never enter browser history or chat.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, unlink, utimes, writeFile } from 'node:fs/promises'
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
    if (!entry.isFile() || !/^[a-f0-9]{64}\.review(?:\.[a-f0-9]{16}\.tmp)?$/.test(entry.name)) continue
    const path = join(dir, entry.name)
    const stat = await lstat(path).catch(() => undefined)
    if (stat?.isFile() && Date.now() - stat.mtimeMs >= ttl) await unlink(path).catch(() => {})
  }
}

function seal(key, projectKey, record) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(projectKey))
  const bytes = cipher.update(JSON.stringify(record))
  const envelope = Buffer.concat([iv, bytes, cipher.final(), cipher.getAuthTag()])
  if (envelope.length > max) throw Error('Review too large')
  return envelope
}

export async function saveReview(dataDir, projectKey, pending) {
  const dir = await directory(dataDir)
  const key = randomBytes(32)
  const time = Date.now()
  const envelope = seal(key, projectKey, { time, pending })
  const path = file(dir, key)
  await writeFile(path, envelope, { flag: 'wx', mode: 0o600 })
  try {
    const savedAt = new Date(time)
    await utimes(path, savedAt, savedAt)
  } catch (error) {
    await unlink(path).catch(() => {})
    throw error
  }
  return key.toString('hex')
}

async function openReview(dataDir, projectKey, ticket) {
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
  return { key, path, time, pending }
}

export async function loadReview(dataDir, projectKey, ticket, remove = false) {
  const { path, time, pending } = await openReview(dataDir, projectKey, ticket)
  if (remove) return unlink(path)
  if (Date.now() - time >= ttl) {
    // Also retire old archives whose mtime was extended by earlier clients.
    await unlink(path).catch(() => {})
    throw Error('Expired')
  }
  return pending
}

// A new verification invalidates every previous authorization, even in a
// different window. Publish that requirement before starting any child.
// Re-encrypt with a fresh IV and the original expiry, never store test output.
export async function requireReviewCheck(dataDir, projectKey, ticket, attempt, plan) {
  const { key, path, time, pending } = await openReview(dataDir, projectKey, ticket)
  if (Date.now() - time >= ttl) throw Error('Expired')
  pending.verification = { status: 'interrupted', attempt, plan }
  const envelope = seal(key, projectKey, { time, pending })
  const temp = path + '.' + randomBytes(8).toString('hex') + '.tmp'
  await writeFile(temp, envelope, { flag: 'wx', mode: 0o600, flush: true })
  try {
    // The keyless sweeper uses mtime. Carry the encrypted record's original
    // timestamp across replacement, including repeated verifications.
    const savedAt = new Date(time)
    await utimes(temp, savedAt, savedAt)
    if (Date.now() - time >= ttl) throw Error('Expired')
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
  }
}
