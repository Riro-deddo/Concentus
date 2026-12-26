// A snapshot is a private, pre-write record of changed files only. It contains
// neither a prompt nor a full project copy. No recovery material lives in the project.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  applyChanges,
  captureDeletionModes,
  reverseChange,
  snapshotFiles,
  validateChanges,
  WorkspaceFileError,
} from './workspace-files.mjs'

const days = 30
const lifetime = days * 86400000
const limit = 20
const maxBytes = 4 * 1024 * 1024
const pattern = /^\d{13}-[a-f\d-]{36}\.backup$/
const temporary = /^\d{13}-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}\.backup\.tmp$/
const writing = new Set()
const project = /^[0-9a-f]{64}$/

function failed() {
  return new WorkspaceFileError(
    '无法保存或读取本地快照。请检查应用数据目录、权限和磁盘空间。',
    'Could not save or read a local snapshot. Check the app data folder, permissions and free space.',
  )
}
function invalid() {
  throw new WorkspaceFileError(
    '快照已变更、过期或不可用，请重新查看。',
    'Snapshot changed, expired or unavailable. Review it again.',
  )
}
function inside(parent, child) {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}
async function directory(path, anchor = false) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  // Windows can pass the app data root through an 8.3 alias. Canonicalize
  // that trusted root once. Never follow links inside the snapshot tree.
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw failed()
  const canonical = await realpath(path)
  if (anchor) return canonical
  const expected =
    process.platform === 'darwin'
      ? resolve(path).replace(/^\/(var|tmp)(?=\/|$)/, '/private/$1')
      : resolve(path)
  if (relative(expected.normalize('NFC'), canonical.normalize('NFC'))) throw failed()
  return path
}
async function regular(path, max) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw failed()
  return readFile(path)
}
async function privateKey(base, create) {
  const path = join(base, 'key.bin')
  let bytes
  try {
    bytes = await regular(path, 32)
  } catch (error) {
    if (!create || error.code !== 'ENOENT') throw error
    const key = randomBytes(32)
    try {
      await writeFile(path, key, { flag: 'wx', mode: 0o600, flush: true })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    bytes = await regular(path, 32)
  }
  if (bytes.length !== 32) throw failed()
  return bytes
}

function validId(id) {
  if (typeof id !== 'string' || !pattern.test(id) || Date.now() - Number(id.slice(0, 13)) >= lifetime)
    invalid()
}
async function records(dir, summary) {
  const entries = await readdir(dir, { withFileTypes: true })
  const all = entries
    .filter((e) => e.isFile() && pattern.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse()
  const now = Date.now()
  // A crash can leave an unfinished encrypted write. Require both an old
  // app-owned ID and old mtime. Never follow a link or touch a live writer.
  for (const entry of entries) {
    if (!entry.isFile() || !temporary.test(entry.name) || now - Number(entry.name.slice(0, 13)) < lifetime)
      continue
    const path = join(dir, entry.name)
    try {
      const stat = await lstat(path)
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > maxBytes ||
        writing.has(path) ||
        now - stat.mtimeMs < lifetime
      )
        continue
      await unlink(path)
      if (summary) summary.temporaryRemoved++
    } catch (error) {
      if (summary && error.code !== 'ENOENT') summary.temporaryFailed++
    }
  }
  const keep = []
  for (const id of all) {
    if (now - Number(id.slice(0, 13)) < lifetime && keep.length < limit) keep.push(id)
    else await unlink(join(dir, id)).catch(() => {})
  }
  return keep
}

// Clean only names owned by this component. A forgotten project must also age out.
export async function pruneSnapshots(dataDir) {
  const summary = { temporaryRemoved: 0, temporaryFailed: 0 }
  if (!dataDir) return summary
  const parent = await realpath(dataDir).catch(() => undefined)
  if (!parent) return summary
  const base = join(parent, 'workspace-snapshots')
  if (!(await lstat(base).catch(() => null))?.isDirectory()) return summary
  await directory(base)
  for (const child of await readdir(base, { withFileTypes: true })) {
    if (child.isDirectory() && project.test(child.name)) {
      const dir = await directory(join(base, child.name)).catch(() => undefined)
      if (dir) await records(dir, summary).catch(() => {})
    }
  }
  return summary
}
async function storage(dataDir, session) {
  if (!dataDir || !project.test(session.projectKey)) throw failed()
  const base = join(dataDir, 'workspace-snapshots')
  if (inside(session.root, base) || inside(base, session.root))
    throw new WorkspaceFileError(
      '项目与应用快照目录重叠。请打开独立的项目子目录。',
      'The project overlaps app snapshot storage. Open a separate project folder.',
    )
  const parent = await directory(dataDir, true)
  const actual = join(parent, 'workspace-snapshots')
  if (inside(session.root, actual) || inside(actual, session.root)) throw failed()
  await directory(actual)
  const dir = await directory(join(actual, session.projectKey))
  return { base: actual, dir, key: session.projectKey }
}

async function store(dataDir, session, changes, kind) {
  validateChanges(changes)
  const { base, dir, key } = await storage(dataDir, session)
  const prior = await records(dir)
  const time = Math.max(Date.now(), Number(prior[0]?.slice(0, 13) ?? 0) + 1)
  const id = time + '-' + randomUUID() + '.backup'
  const path = join(dir, id)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await privateKey(base, true), iv)
  cipher.setAAD(Buffer.from(key + '/' + id))
  const body = cipher.update(JSON.stringify({ kind, changes }))
  const encrypted = Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()])
  if (encrypted.length > maxBytes) throw failed()
  const temp = path + '.tmp'
  writing.add(temp)
  try {
    await writeFile(temp, encrypted, { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
    writing.delete(temp)
  }
  return { dir, path }
}

async function read({ base, dir, key }, id) {
  validId(id)
  const bytes = await regular(join(dir, id), maxBytes)
  const decipher = createDecipheriv('aes-256-gcm', await privateKey(base, false), bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(key + '/' + id))
  decipher.setAuthTag(bytes.subarray(-16))
  const record = JSON.parse(
    Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString(),
  )
  validateChanges(record.changes)
  return record
}

export async function snapshotAction(dataDir, session, body, commit) {
  const { action, snapshot: id } = body
  if (action !== 'snapshots') validId(id)
  let loc, record
  try {
    loc = await storage(dataDir, session)
    if (action === 'snapshots') {
      const entries = []
      for (const id of await records(loc.dir)) {
        const time = Number(id.slice(0, 13))
        try {
          const { changes, kind } = await read(loc, id)
          entries.push({ id, time, kind, count: changes.length })
        } catch {
          entries.push({ id, time, unreadable: true })
        }
      }
      return { entries, limit, days }
    }
    if (action === 'snapshot-delete') {
      if (body.confirm !== true) invalid()
      await unlink(join(loc.dir, id))
      return { ok: true }
    }
    record = await read(loc, id)
  } catch (error) {
    if (error instanceof WorkspaceFileError) throw error
    throw failed()
  }
  const changes = []
  for (const { path, before, after } of record.changes) {
    let state = 'conflict'
    try {
      const [file] = await snapshotFiles(session.root, [path])
      if (file.content === after) state = 'ready'
      else if (file.content === before) state = 'unchanged'
    } catch {
      /* Unreadable files are never overwritten. */
    }
    changes.push({ path, before: after, after: before, state })
  }
  if (action === 'snapshot-diff') return { changes }
  const paths = body.paths
  if (
    session.pending ||
    action !== 'snapshot-restore' ||
    body.confirm !== true ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > changes.length
  )
    invalid()
  const approved = record.changes
    .filter((c, i) => paths.includes(c.path) && changes[i].state === 'ready')
    .map(reverseChange)
  if (approved.length !== paths.length)
    throw new WorkspaceFileError(
      '所选文件在快照之后有变更，未覆盖。请重新检查。',
      'Selected files changed since this snapshot. Nothing was overwritten. Review again.',
    )
  await commit(approved, 'restore')
  session.undo = undefined
  return { ok: true }
}

// Save before the first mutation. A failed or interrupted compensation can
// still be inspected. Only remove an unused receipt if all originals remain.
export async function writeWithSnapshot(dataDir, session, changes, kind, signal, check) {
  signal?.throwIfAborted()
  changes = await captureDeletionModes(session.root, changes)
  let saved
  if (dataDir) {
    try {
      saved = await store(dataDir, session, changes, kind)
    } catch (e) {
      throw e instanceof WorkspaceFileError ? e : failed()
    }
  }
  try {
    await check()
    await applyChanges(session.root, changes, signal)
  } catch (error) {
    if (saved)
      try {
        const current = await snapshotFiles(
          session.root,
          changes.map((c) => c.path),
        )
        if (current.every((f, i) => f.content === changes[i].before)) await unlink(saved.path)
      } catch {
        /* Keep the pre-write receipt when disk state cannot be confirmed. */
      }
    throw error
  }
  if (saved) await records(saved.dir).catch(() => {})
  return changes
}
