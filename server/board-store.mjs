// One private JSON document per project. Node 22.12 cannot use node:sqlite
// without a startup flag. Publish only a fully flushed file on the same volume.
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const limit = 16 * 1024 * 1024
const storageError = () => Object.assign(Error('Board storage unavailable'), { code: 'storage' })
const conflict = () => Object.assign(Error('Board revision changed'), { code: 'conflict' })
const ownerName = /^([1-9][0-9]{0,9})-[a-f0-9]{32}$/

async function disk(action) {
  try {
    return await action()
  } catch {
    // File and JSON errors can include full paths or fragments of user content.
    throw storageError()
  }
}

async function directory(path, root = false) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw storageError()
  const canonical = await realpath(path)
  // Canonicalize the trusted root (Windows short names, macOS /var) once.
  if (!root && relative(path.normalize('NFC'), canonical.normalize('NFC'))) throw storageError()
  return canonical
}

async function locate(dataDir, key) {
  if (
    typeof dataDir !== 'string' ||
    !isAbsolute(dataDir) ||
    typeof key !== 'string' ||
    !/^[a-f0-9]{64}$/.test(key)
  )
    throw storageError()
  const root = await directory(dataDir, true)
  const base = await directory(join(root, 'project-boards'))
  return directory(join(base, key))
}

function existing(path) {
  return lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
}

function sameIdentity(before, after) {
  // Windows Node 22.12 may return dev=0 for lstat in a redirected temp
  // directory, while fstat supplies the volume number for the same file.
  return (
    before.ino === after.ino &&
    (before.dev === after.dev || (process.platform === 'win32' && (!before.dev || !after.dev)))
  )
}

function sameFile(before, after) {
  if (!before || !after) return before === after
  return (
    after.isFile() &&
    after.nlink === 1 &&
    sameIdentity(before, after) &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs
  )
}

// A different process can replace the path more than once between lstat,
// open and fstat. Only readers may retry, and only before consuming any data.
const replaced = Symbol('board replaced')
async function readSnapshot(dir, initial, validate) {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await wait(attempt * 2)
    const snapshot = await load(dir, initial, validate, attempt)
    if (snapshot !== replaced) return snapshot
  }
  throw storageError()
}

async function load(dir, initial, validate, readAttempt) {
  const path = join(dir, 'board.json')
  const info = await existing(path)
  const polling = readAttempt !== undefined
  if (!info) {
    // Once a file has been observed, disappearance cannot mean a new board.
    if (readAttempt > 0) return replaced
    const empty = initial()
    if (empty.revision !== 0) throw storageError()
    validate(empty)
    return { state: empty }
  }
  if (!info.isFile() || info.nlink > 1 || info.size > limit) throw storageError()
  if (polling && info.nlink === 0) return replaced
  if (info.nlink !== 1) throw storageError()
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (polling && ['ENOENT', 'ESTALE'].includes(error.code)) return replaced
    throw error
  }
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink > 1 || stat.size > limit) throw storageError()
    // O_NOFOLLOW is unavailable on some platforms. Never read a handle
    // whose identity differs from the regular file we checked. Writers keep
    // their original conflict checks and never replay a mutation.
    if (polling && (stat.nlink === 0 || !sameIdentity(info, stat))) return replaced
    if (!sameIdentity(info, stat) && !sameFile(stat, await existing(path))) throw storageError()
    // Read at most the checked length, even if the file grows behind us.
    const bytes = Buffer.allocUnsafe(stat.size)
    let pos = 0
    while (pos < bytes.length) {
      const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos)
      if (!bytesRead) throw storageError()
      pos += bytesRead
    }
    if ((await file.stat()).size !== pos) throw storageError()
    const state = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!Number.isSafeInteger(state.revision) || state.revision < 1) throw storageError()
    validate(state)
    return { state, previous: info }
  } finally {
    await file.close()
  }
}

async function release(path, token) {
  // Delete only this owner's names. rmdir cannot retire a newer, nonempty lock.
  const stat = await lstat(path).catch(() => undefined)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return
  if (token) {
    await unlink(join(path, token + '.tmp')).catch(() => {})
    await unlink(join(path, token)).catch(() => {})
  }
  await rmdir(path).catch(() => {})
}

function ownerExited(owner) {
  const pid = Number(owner.split('-')[0])
  if (pid === process.pid || pid > 2147483647) return false
  // Never guess based on age: a live process may simply be suspended.
  try {
    process.kill(pid, 0)
  } catch (error) {
    return error.code === 'ESRCH'
  }
  return false
}

async function sweepClaims(dir) {
  // A crash before the atomic rename can leave an empty claim. Only check
  // names from this protocol, with a fixed upper bound per successful lock.
  let count = 0
  for await (const item of await opendir(dir)) {
    if (++count > 64) break
    if (!item.isDirectory() || item.name[0] !== '.') continue
    const token = item.name.slice(1)
    if (ownerName.test(token) && ownerExited(token)) await release(join(dir, item.name), token)
  }
}

async function recover(lock) {
  const info = await existing(lock)
  if (!info) return
  if (!info.isDirectory() || info.isSymbolicLink()) throw storageError()
  const folder = await opendir(lock)
  let owner
  let count = 0
  for await (const item of folder) {
    if (++count > 2 || !item.isFile()) throw storageError()
    if (item.name.endsWith('.tmp')) continue
    if (!ownerName.test(item.name) || owner) throw storageError()
    owner = item.name
  }
  if (!owner || ownerExited(owner)) await release(lock, owner)
}

async function acquire(dir) {
  const token = process.pid + '-' + randomBytes(16).toString('hex')
  const claim = join(dir, '.' + token)
  const lock = join(dir, 'lock')
  await mkdir(claim, { mode: 0o700 })
  try {
    // An atomic directory rename publishes a complete owner marker. Another
    // instance cannot replace this directory until the owner removes it.
    await writeFile(join(claim, token), '', { flag: 'wx', mode: 0o600 })
    const deadline = performance.now() + 5000
    for (;;) {
      try {
        await rename(claim, lock)
        return { lock, token }
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code) || performance.now() >= deadline)
          throw error
        await recover(lock).catch((cause) => {
          // On Windows a directory being removed can briefly return EPERM
          // instead of ENOENT, including between lstat() and opendir().
          if (!['ENOENT', 'EPERM', 'EACCES', 'EBUSY'].includes(cause.code)) throw cause
        })
        await wait(8 + Math.random() * 24)
      }
    }
  } catch (error) {
    await release(claim, token)
    throw error
  }
}

async function publish(dir, lock, token, state, previous) {
  const json = JSON.stringify(state)
  if (Buffer.byteLength(json) > limit) throw storageError()
  const temp = join(lock, token + '.tmp')
  await writeFile(temp, json, { flag: 'wx', mode: 0o600, flush: true })
  // Refuse to overwrite a file replaced outside the lock protocol.
  const target = join(dir, 'board.json')
  for (let attempt = 0; ; attempt++) {
    if (!sameFile(previous, await existing(target))) throw storageError()
    try {
      await rename(temp, target)
      break
    } catch (error) {
      // A reader or antivirus scan may temporarily hold the destination.
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 12)
        throw error
      await wait(10 + 10 * attempt)
    }
  }
  if (process.platform !== 'win32') {
    const parent = await open(dir, 'r')
    try {
      await parent.sync().catch((error) => {
        if (!['EINVAL', 'ENOTSUP'].includes(error.code)) throw error
      })
    } finally {
      await parent.close()
    }
  }
}

// Polling readers in this service must close their Windows file handles
// before the next replacement. Other processes still use the on-disk lock.
const pending = new Map()
async function serialized(dir, action) {
  const before = pending.get(dir) ?? Promise.resolve()
  const current = before.then(action, action)
  pending.set(dir, current)
  try {
    return await current
  } finally {
    if (pending.get(dir) === current) pending.delete(dir)
  }
}

export function createBoardStore(dataDir, { initial, validate }) {
  return {
    async read(key) {
      const dir = await disk(() => locate(dataDir, key))
      const { state } = await serialized(dir, () => disk(() => readSnapshot(dir, initial, validate)))
      return state
    },
    async change(key, revision, mutate) {
      if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER)
        throw conflict()
      const dir = await disk(() => locate(dataDir, key))
      return serialized(dir, async () => {
        const { lock, token } = await disk(() => acquire(dir))
        try {
          await sweepClaims(dir).catch(() => {})
          const { state, previous } = await disk(() => load(dir, initial, validate))
          if (state.revision !== revision) throw conflict()
          const result = mutate(state)
          if (typeof result?.then === 'function') {
            void Promise.resolve(result).catch(() => {})
            throw storageError()
          }
          state.revision = revision + 1
          await disk(() => {
            validate(state)
            return publish(dir, lock, token, state, previous)
          })
          return state
        } finally {
          await release(lock, token)
        }
      })
    },
  }
}
