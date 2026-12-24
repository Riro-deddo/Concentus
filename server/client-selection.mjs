import { lstat, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

const allowed = new Set(['codex', 'claude', 'agy', 'gemini', 'qwencli', 'ollama'])
const generation = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const record = (root, id) => join(root, '.selection-' + id + '.json')
function validate(id, value) {
  if (
    !allowed.has(id) ||
    !['managed', 'system'].includes(value?.source) ||
    (value.copy !== undefined && (typeof value.copy !== 'string' || !generation.test(value.copy)))
  )
    throw Error('Invalid client source')
  return { source: value.source, ...(value.copy && { copy: value.copy }) }
}
export function clientDirectory(id, copy) {
  validate(id, { source: 'managed', copy })
  return copy ? id + '-' + copy : id
}

async function jsonFile(path, limit) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw Error('Invalid client metadata')
  return JSON.parse(await readFile(path, 'utf8'))
}
export async function readChoice(root, id) {
  if (!allowed.has(id)) return {}
  try {
    return validate(id, await jsonFile(record(root, id), 1024))
  } catch (e) {
    if (e.code === 'ENOENT') return {}
    // Never silently switch billing routes on a broken preference.
    return { source: 'unavailable' }
  }
}
export async function selectClient(root, id, choice) {
  const value = validate(id, choice)
  const target = record(root, id)
  const temporary = target + '-' + randomUUID()
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  try {
    await rename(temporary, target)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

export const receipt = '.concentus-version.json'
const version = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i
export async function installedVersion(id, command, managedPath) {
  if (managedPath) {
    const stamp = await jsonFile(join(managedPath, receipt), 1024).catch(() => null)
    if (stamp?.id === id && typeof stamp.version === 'string' && version.test(stamp.version))
      return stamp.version
  }
  // Read npm package metadata without launching another process during scans.
  if (command?.[0] !== process.execPath || !command[1]) return
  let dir = dirname(command[1])
  for (let i = 0; i < 2; i++) {
    const pkg = await jsonFile(join(dir, 'package.json'), 1024 * 1024).catch(() => null)
    if (typeof pkg?.version === 'string' && version.test(pkg.version)) return pkg.version
    dir = dirname(dir)
  }
}
