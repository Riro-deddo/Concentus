import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

// Fingerprint the actual generation, not just its bytes. A saved password can
// change while the persisted proxy hostname and settings stay identical.
function identity(file) {
  try {
    const stat = lstatSync(file, { bigint: true })
    if (!stat.isFile()) return 'unreadable'
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('-')
  } catch (error) {
    return error.code === 'ENOENT' ? 'absent' : 'unreadable'
  }
}

function release(dir, marker) {
  try {
    unlinkSync(join(dir, marker))
    rmdirSync(dir)
  } catch {
    // Never remove a different owner's marker or an unrelated directory.
  }
}

// A short writer-only lock covers the check and atomic replacement. Publish
// the owner with the lock and recover only a verified dead process's marker.
function acquire(file) {
  const lock = file + '.writing'
  const marker = process.pid + '-' + randomUUID()
  const staging = lock + '.' + marker
  mkdirSync(staging, { mode: 0o700 })
  try {
    writeFileSync(join(staging, marker), '', { mode: 0o600, flag: 'wx' })
    try {
      renameSync(staging, lock)
    } catch (error) {
      if (!lstatSync(lock).isDirectory()) throw error
      const names = readdirSync(lock)
      if (!names.length) rmdirSync(lock)
      else {
        const pid = /^([1-9]\d{0,9})-[a-f\d-]{36}$/.exec(names[0])?.[1]
        if (names.length !== 1 || !pid) throw error
        let orphaned = false
        try {
          process.kill(Number(pid), 0)
        } catch (probe) {
          orphaned = probe.code === 'ESRCH'
        }
        if (!orphaned) throw error
        release(lock, names[0])
      }
      renameSync(staging, lock)
    }
    return () => release(lock, marker)
  } catch (error) {
    release(staging, marker)
    throw error
  }
}

// Used only for small (<=4 KiB) settings files. A service must never write
// over a different service's revision, including late rate-limit responses.
export function networkProfile(file) {
  let version = file ? identity(file) : 'absent'
  const changed = () => !!file && identity(file) !== version
  return {
    changed,
    missing: () => version === 'absent',
    read() {
      if (version === 'absent') return
      if (version === 'unreadable' || lstatSync(file).size > 4096) throw Error('Invalid settings')
      const value = JSON.parse(readFileSync(file, 'utf8'))
      if (changed()) throw Error('Settings changed')
      return value
    },
    write(value) {
      if (!file) return
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const unlock = acquire(file)
      const tmp = file + '.' + randomUUID() + '.tmp'
      try {
        if (changed() || version === 'unreadable') throw Error('Settings changed')
        writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
        renameSync(tmp, file)
        version = identity(file)
        if (version === 'unreadable' || version === 'absent') throw Error('Settings unavailable')
      } catch (error) {
        try {
          unlinkSync(tmp)
        } catch {
          /* No temporary file. */
        }
        throw error
      } finally {
        unlock()
      }
    },
  }
}
