import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import cloud from '../shared/cloud.json' with { type: 'json' }
import { sensitiveText } from '../shared/privacy-review.mjs'

export class WorkspaceFileError extends Error {
  constructor(zh, en) {
    super(zh)
    this.en = en
  }
}

const windows = process.platform === 'win32'
const fileBytes = 128 * 1024
const totalBytes = 256 * 1024
const skipped =
  /^(?:node_modules|vendor|dist|build|target|coverage|out|__pycache__|venv|bower_components|__MACOSX)$/i
const privateName =
  /(?:^|[._-])(?:env|secrets?|credentials?|passwords?|passwd|private[-_]?key|api[-_]?keys?|access[-_]?token|id_rsa|id_ed25519|service[-_]?account|keychain|keystore|cookies)(?:[._-]|$)|^(?:auth|tokens?|session|config\.local)\.json$/i
const textName =
  /^(?:Dockerfile|Makefile|LICENSE|README|CMakeLists\.txt|.+\.(?:txt|mdx?|rst|csv|tsv|jsonc?|toml|ya?ml|xml|html?|css|scss|sass|less|svg|[cm]?[jt]sx?|vue|svelte|astro|pyi?|java|kt|swift|go|rs|c|cc|cpp|h|hpp|cs|rb|php|sh|bash|zsh|ps1|cmd|bat|sql|graphql|lua|dart|r|ini|properties|gradle|mod))$/i

function invalid() {
  throw new WorkspaceFileError(
    '请选择项目文件夹，并使用其中的普通文本文件。',
    'Choose a project folder and regular text files inside it.',
  )
}

function tooLarge() {
  throw new WorkspaceFileError(
    '最多 32 个文件，每个 128 KiB，合计 256 KiB。',
    'Use up to 32 files, 128 KiB each and 256 KiB in total.',
  )
}

function conflict() {
  throw new WorkspaceFileError(
    '文件已变更，请刷新后重新检查。',
    'Files have changed. Refresh and review again.',
  )
}

function safeError(e) {
  if (e instanceof WorkspaceFileError) return e
  return new WorkspaceFileError(
    '无法访问项目文件，请检查路径与权限。',
    'Check the project path and file permissions.',
  )
}

function allowedPart(name) {
  return (
    !!name &&
    !/^[.\s]|[.\s]$|[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|~\d+(?:\.|$)/.test(name) &&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name) &&
    !skipped.test(name) &&
    !privateName.test(name)
  )
}

// The desktop launcher passes its profile before desktop.mjs removes the
// environment variable. Remember the location even on redirected Windows
// profiles. Match complete components, never a generic Data or updates folder.
const canonical = (path) => path.replaceAll('\\', '/').normalize('NFC').toLowerCase()
const profile = process.env.CONCENTUS_DESKTOP_DATA
const desktop = profile && isAbsolute(profile) ? canonical(nativePath(resolve(profile))) : ''
const updater = desktop.endsWith('/concentus/data') ? desktop.replace(/data$/, 'updater') : ''
const profilePath =
  /(?:^|\/)(?:appdata\/local\/concentus\/(?:data|updater)|library\/application support\/concentus\/data)(?:\/|$)/

function privateStorage(path) {
  const key = canonical(path)
  if (desktop && (key === desktop || key.startsWith(desktop + '/'))) return true
  if (updater && (key === updater || key.startsWith(updater + '/'))) return true
  if (profilePath.test(key)) return true
  // These files may also occur in a copied profile outside its original root.
  if (/(?:^|\/)project-boards\/[a-f0-9]{64}\/board\.json$/.test(key)) return true
  const api = /(?:^|\/)api-network\/([^/]+)\.json$/.exec(key)
  return !!api && Object.hasOwn(cloud, api[1])
}

function allowedPath(path) {
  if (typeof path !== 'string' || path.length > 240 || !path.isWellFormed()) return false
  const parts = path.split('/')
  return parts.every(allowedPart) && textName.test(parts.at(-1)) && !privateStorage(path)
}

export function validatePaths(paths) {
  if (!Array.isArray(paths)) invalid()
  if (paths.length > 32) tooLarge()
  const names = new Set()
  for (const path of paths) {
    if (!allowedPath(path)) invalid()
    const key = path.normalize('NFC').toLowerCase()
    for (const name of names)
      if (name === key || name.startsWith(key + '/') || key.startsWith(name + '/')) invalid()
    names.add(key)
  }
}

function checkText(text) {
  if (typeof text !== 'string' || /[\x00-\x08\x0b\x0e-\x1f]|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text))
    invalid()
  if (Buffer.byteLength(text) > fileBytes) tooLarge()
  if (!text.isWellFormed()) invalid()
}

function nativePath(path) {
  // macOS exposes its temporary directories through /var and /tmp.
  return process.platform === 'darwin' ? path.replace(/^\/(var|tmp)(?=\/|$)/, '/private/$1') : path
}

function restricted(root) {
  if (privateStorage(root)) return true
  const parts = root.slice(parse(root).root.length).split(sep)
  if (!parts[0] || parts.some((part) => part.startsWith('.') || privateName.test(part))) return true
  if (skipped.test(parts.at(-1))) return true
  if ([homedir(), dirname(homedir()), tmpdir()].some((dir) => !relative(root, nativePath(dir)))) return true
  if (windows) {
    return (
      /^(?:windows|program files(?: \(x86\))?|programdata|recovery)$/i.test(parts[0]) ||
      (parts.length === 1 && /^users$/i.test(parts[0]))
    )
  }
  return (
    /^(?:etc|dev|proc|sys|bin|lib|sbin|boot|usr|System|Library|Applications)$/.test(parts[0]) ||
    /^\/(?:home|Users|root|var|tmp|private|opt|mnt|Volumes|private\/(?:var|tmp))$/.test(root) ||
    /^\/private\/etc(?:\/|$)/.test(root)
  )
}

async function folder(input) {
  if (typeof input !== 'string' || !isAbsolute(input) || /[\x00-\x1f]/.test(input)) invalid()
  if (windows && (!/^[a-z]:[\\/]/i.test(input) || input.slice(2).includes(':'))) invalid()
  if (input.split(/[\\/]/).includes('..')) invalid()
  const path = resolve(input)
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) invalid()
  const root = await realpath(path)
  if (relative(root.normalize('NFC'), nativePath(path).normalize('NFC')) || restricted(root)) invalid()
  return root
}

async function entry(path) {
  try {
    // NTFS file IDs can exceed Number.MAX_SAFE_INTEGER.
    const stat = await lstat(path, { bigint: true })
    if (stat.isSymbolicLink() || (await realpath(path)).normalize('NFC') !== path.normalize('NFC')) invalid()
    return stat
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

// Recheck every existing component. A missing parent is allowed only for creation.
async function parents(root, path, created) {
  let cursor = root
  for (const name of path.split('/').slice(0, -1)) {
    cursor = join(cursor, name)
    let stat = await entry(cursor)
    if (!stat && created) {
      await mkdir(cursor, { mode: 0o700 })
      created.push(cursor)
      stat = await entry(cursor)
    }
    if (!stat) return false
    if (!stat.isDirectory()) invalid()
  }
  return true
}

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
async function checkHandle(file, stat, current) {
  if (!current.isFile() || current.nlink !== 1n || current.ino !== stat.ino) invalid()
  if (current.dev === stat.dev) return
  // Node 22 can omit the device number for Windows virtualized temp paths.
  // Recheck the canonical entry and compare two independent file handles
  // while the first remains open. Never accept conflicting device IDs.
  if (!windows || stat.dev !== 0n || !current.dev || !current.ino) invalid()
  const again = await entry(file)
  if (
    !again?.isFile() ||
    again.nlink !== 1n ||
    again.ino !== stat.ino ||
    (again.dev && again.dev !== current.dev) ||
    again.birthtimeNs !== current.birthtimeNs ||
    stat.birthtimeNs !== current.birthtimeNs
  )
    invalid()
  const confirm = await open(file, readFlags)
  try {
    const other = await confirm.stat({ bigint: true })
    if (
      !other.isFile() ||
      other.nlink !== 1n ||
      other.dev !== current.dev ||
      other.ino !== current.ino ||
      other.birthtimeNs !== current.birthtimeNs
    )
      invalid()
  } finally {
    await confirm.close()
  }
}

async function read(root, path, onMode) {
  const file = join(root, path)
  if (privateStorage(file)) invalid()
  if (!(await parents(root, path))) return null
  const stat = await entry(file)
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1n) invalid()
  if (stat.size > fileBytes) tooLarge()
  const handle = await open(file, readFlags)
  try {
    const current = await handle.stat({ bigint: true })
    await checkHandle(file, stat, current)
    onMode?.(Number(current.mode & 0o777n))
    const size = Number(stat.size)
    const data = Buffer.alloc(size + 1)
    const { bytesRead } = await handle.read(data)
    if (bytesRead !== size) conflict()
    const bytes = data.subarray(0, bytesRead)
    const text = bytes.toString('utf8')
    if (!Buffer.from(text).equals(bytes)) invalid()
    checkText(text)
    return text
  } finally {
    await handle.close()
  }
}

// These are ordinary user-owned exports, not the application's live storage.
// Keep them available for an explicit per-file decision. Never infer permission
// from a bulk operation, a file extension or a prior run.
export function exportKind(path, text) {
  const name = path.split('/').at(-1)
  if (
    /^Concentus-\d{13}(?: ?\(\d+\))?\.md$/i.test(name) ||
    (/^\s*# Concentus · [^\r\n]+/i.test(text) && /^## (执行记录|Execution log)\s*$/im.test(text))
  )
    return 'task'
  const named =
    /^Concentus-(history|isolated|diagnostics)(?:[-_ ]\d{4}-\d\d-\d\d)?(?: ?\(\d+\))?\.json$/i.exec(name)
  if (named) return named[1].toLowerCase()
  if (!text || !/^\s*\{/.test(text)) return
  try {
    const data = JSON.parse(text.trim())
    if (['concentus-history-v1', 'concentus-history-v2'].includes(data.format)) return 'history'
    if (Array.isArray(data.isolated) && Object.keys(data).length === 1) return 'isolated'
    if (
      data.schema === 1 &&
      typeof data.version === 'string' &&
      typeof data.platform === 'string' &&
      Array.isArray(data.clients) &&
      data.storage &&
      typeof data.storage === 'object' &&
      Object.hasOwn(data, 'scans') &&
      Object.hasOwn(data, 'updates')
    )
      return 'diagnostics'
  } catch {
    // A code fragment or an ordinary text file need not be JSON.
  }
}

export async function openFolder(absolutePath, inspect, signal, privatePath = sensitiveText) {
  try {
    const root = await folder(absolutePath)
    const files = []
    const exports = []
    const dirs = ['']
    let visited = 0
    let truncated = false
    scan: for (const dir of dirs) {
      const location = join(root, dir)
      let handle
      try {
        if (dir && !(await entry(location))?.isDirectory()) continue
        handle = await opendir(location)
      } catch (e) {
        if (!dir) throw e
        truncated = true
        continue
      }
      for await (const item of handle) {
        signal?.throwIfAborted()
        if (++visited > 3000 || files.length >= 500) {
          truncated = true
          break scan
        }
        if (!allowedPart(item.name) || item.isSymbolicLink()) continue
        const path = dir ? dir + '/' + item.name : item.name
        if (path.length > 240 || privatePath(path)) continue
        if (item.isDirectory()) {
          if (!privateStorage(join(root, path))) dirs.push(path)
        } else if (item.isFile() && allowedPath(path)) {
          let content
          try {
            content = await read(root, path)
          } catch {
            /* Unreadable, binary, oversized or linked. */
            continue
          }
          if (content !== null) {
            const kind = exportKind(path, content)
            if (kind) exports.push({ path, kind })
            files.push(path)
            inspect?.(path, content, kind)
          }
        }
      }
    }
    return { root, files: files.sort(), truncated, ...(exports.length && { exports }) }
  } catch (e) {
    signal?.throwIfAborted()
    throw safeError(e)
  }
}

export async function snapshotFiles(root, paths) {
  try {
    root = await folder(root)
    validatePaths(paths)
    const files = []
    let bytes = 0
    for (const path of paths) {
      const content = await read(root, path)
      bytes += Buffer.byteLength(content ?? '')
      if (bytes > totalBytes) tooLarge()
      files.push({ path, content })
    }
    return files
  } catch (e) {
    throw safeError(e)
  }
}

// Capture only regular permission bits from the same checked handle that
// supplied the bytes. Never accept mode information from a model proposal.
export async function captureDeletionModes(root, changes) {
  if (windows || !changes.some((c) => c.after === null)) return changes
  validateChanges(changes)
  root = await folder(root)
  const result = []
  for (const c of changes) {
    if (c.after !== null) {
      result.push(c)
      continue
    }
    let beforeMode
    if (
      (await read(root, c.path, (mode) => {
        beforeMode = mode
      })) !== c.before
    )
      conflict()
    result.push({ ...c, beforeMode })
  }
  return result
}

export function reverseChange({ path, before, after, beforeMode }) {
  return {
    path,
    before: after,
    after: before,
    ...(after === null && beforeMode !== undefined && { afterMode: beforeMode }),
  }
}

async function changeFile(root, { path, before, after, beforeMode, afterMode }, created) {
  const target = join(root, path)
  let mode
  if (
    (await folder(root)) !== root ||
    (await read(root, path, (value) => {
      mode = value
    })) !== before
  )
    conflict()
  if (beforeMode !== undefined && mode !== beforeMode) conflict()
  if (after === null) {
    await unlink(target)
    return windows ? undefined : mode
  }
  await parents(root, path, created)
  const temp = join(dirname(target), '.concentus-' + randomUUID())
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(after)
      if (before !== null && !windows) await handle.chmod((await lstat(target)).mode & 0o777)
      if (before === null && !windows && Number.isInteger(afterMode)) await handle.chmod(afterMode & 0o777)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if ((await folder(root)) !== root || (await read(root, path)) !== before) conflict()
    if (before !== null) await rename(temp, target)
    else {
      // Publish without replacing a newly appeared file. Windows AppContainer
      // and some removable drives do not support hard links.
      try {
        await link(temp, target)
      } catch (e) {
        if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(e.code)) throw e
        await copyFile(temp, target, constants.COPYFILE_EXCL)
      }
    }
  } finally {
    await unlink(temp).catch(() => {})
  }
}

export function validateChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0) invalid()
  if (changes.length > 32) tooLarge()
  validatePaths(changes.map((item) => item?.path))
  let oldBytes = 0
  let newBytes = 0
  for (const { before, after } of changes) {
    if (before !== null) checkText(before)
    if (after !== null) checkText(after)
    if (before === null && after === null) invalid()
    oldBytes += Buffer.byteLength(before ?? '')
    newBytes += Buffer.byteLength(after ?? '')
    if (oldBytes > totalBytes || newBytes > totalBytes) tooLarge()
  }
}

export async function applyChanges(root, changes, signal) {
  const completed = []
  const created = []
  try {
    validateChanges(changes)
    const paths = changes.map((item) => item?.path)
    root = await folder(root)
    const snapshots = await snapshotFiles(root, paths)
    if (snapshots.some(({ content }, i) => changes[i].before !== content)) conflict()
    for (const change of changes) {
      signal?.throwIfAborted()
      if (change.before === change.after) continue
      const beforeMode = await changeFile(root, change, created)
      completed.push(beforeMode === undefined ? change : { ...change, beforeMode })
      signal?.throwIfAborted()
    }
  } catch (e) {
    // Never overwrite a subsequent external edit during compensation.
    let incomplete = false
    for (const change of completed.reverse()) {
      try {
        await changeFile(root, reverseChange(change), [])
      } catch {
        incomplete = true
      }
    }
    for (const dir of created.reverse()) await rmdir(dir).catch(() => {})
    if (incomplete)
      throw new WorkspaceFileError(
        '部分更改无法恢复，请检查项目文件。',
        'Some changes could not be restored. Check the project files.',
      )
    if (signal?.aborted && signal.reason === e) throw e
    throw safeError(e)
  }
}

export async function pickFolder(signal) {
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const [file, args] = windows
    ? [
        join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        [
          '-NoProfile',
          '-STA',
          '-Command',
          '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $d=[Windows.Forms.FolderBrowserDialog]::new(); if($d.ShowDialog() -eq "OK"){[Console]::WriteLine($d.SelectedPath)}',
        ],
      ]
    : process.platform === 'darwin'
      ? [
          '/usr/bin/osascript',
          [
            '-e',
            'try',
            '-e',
            'POSIX path of (choose folder)',
            '-e',
            'on error number -128',
            '-e',
            'return ""',
            '-e',
            'end try',
          ],
        ]
      : ['/usr/bin/zenity', ['--file-selection', '--directory']]
  try {
    const { stdout } = await promisify(execFile)(file, args, {
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 16384,
      signal,
    })
    return stdout.replace(/\r?\n$/, '') || null
  } catch (e) {
    if (file === '/usr/bin/zenity' && e.code === 1) return null
    throw new WorkspaceFileError(
      '无法打开文件夹选择器，请手动输入绝对路径。',
      'Folder picker unavailable. Enter an absolute path.',
    )
  }
}
