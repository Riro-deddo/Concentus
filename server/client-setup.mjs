import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import catalog from './client-packages.json' with { type: 'json' }
import { managedRoot, locateClient, npmEntries } from './client-locations.mjs'

const system = process.platform + '-' + process.arch
const programs = new Set(['agy', 'codex', 'gemini', 'qwencli', 'claude', 'ollama'])
const extract = promisify(execFile)
const failure = (reason) => Object.assign(Error('Client setup failed'), { reason })
const cdns = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])

// The UI supplies only a client id. No executable, URL, flags or install path
// are taken from an HTTP request. The release pins each vendor artifact.
export function packagePlan(id, platform = system) {
  if (!programs.has(id) || !Object.hasOwn(catalog, platform) || platform === 'common') return
  const win = platform.startsWith('win32-')
  const native = catalog[platform]
  const exe = win ? '.exe' : ''
  const npm = (asset, dir) => ({ ...asset, kind: 'npm', dir: 'node_modules/' + dir })
  let entry, files
  if (id === 'agy') {
    entry = 'agy' + exe
    files = [{ ...native.agy, kind: win ? 'binary' : 'agy' }]
  } else if (id === 'ollama') {
    entry = 'ollama' + exe
    files = [{ ...native.ollama, kind: 'ollama' }]
  } else if (id === 'claude') {
    entry = 'claude' + exe
    files = [{ ...native.claude, kind: 'npm' }]
  } else {
    const pkg = { codex: '@openai/codex', gemini: '@google/gemini-cli', qwencli: '@qwen-code/qwen-code' }[id]
    entry = 'node_modules/' + npmEntries[id][0]
    files = [npm(catalog.common[id], pkg)]
    if (id === 'codex') files.push(npm(native.codex, pkg + '-' + platform))
  }
  return { files, entry, bytes: files.reduce((sum, f) => sum + f.bytes, 0) }
}

export async function downloadFile(asset, path, { fetchImpl = fetch, signal, progress }) {
  let url = new URL(asset.url)
  const github = url.hostname === 'github.com'
  for (let hops = 0; hops <= 3; hops++) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port) throw failure('verify')
    const res = await fetchImpl(url.href, {
      signal,
      redirect: 'manual',
      headers: { 'accept-encoding': 'identity' },
    })
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel()
      const location = res.headers.get('location')
      if (!github || ![301, 302, 303, 307, 308].includes(res.status) || !location) throw failure('network')
      url = new URL(location, url)
      if (!cdns.has(url.hostname)) throw failure('verify')
      continue
    }
    let bytes = 0
    const algorithm = asset.sha512 ? 'sha512' : 'sha256'
    const hash = createHash(algorithm)
    await pipeline(
      res.body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.byteLength
          if (bytes > asset.bytes) throw failure('verify')
          hash.update(chunk)
          progress?.(bytes)
          yield chunk
        }
      },
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
      { signal },
    )
    if (bytes !== asset.bytes || hash.digest('hex') !== asset[algorithm]) throw failure('verify')
    return
  }
  throw failure('network')
}

async function directory(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir)
  if (!info.isDirectory() || info.isSymbolicLink()) throw failure('storage')
}

async function unpack(file, archive, stage, entry, signal) {
  const destination = file.dir ? join(stage, file.dir) : stage
  await directory(destination)
  if (file.kind === 'binary') return rename(archive, join(stage, entry))
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : '/usr/bin/tar'
  const args = ['-xf', archive, '-C', destination]
  if (file.kind === 'npm') args.push('--strip-components', '1')
  if (file.kind === 'agy') args.push('antigravity')
  try {
    await extract(tar, args, { cwd: stage, windowsHide: true, signal, timeout: 300000, shell: false })
    if (file.kind === 'agy') await rename(join(stage, 'antigravity'), join(stage, entry))
  } catch {
    throw failure('storage')
  }
}

export async function installClient(
  id,
  { root = managedRoot(), platform = system, signal, progress, fetchImpl } = {},
) {
  const plan = packagePlan(id, platform)
  if (!plan) throw failure('unsupported')
  const dest = join(root, id)
  await directory(dirname(root))
  await directory(root)
  // A missing CLI does not mean we own the directory. Never move or clean it.
  async function requireVacantDestination() {
    const existing = await lstat(dest).catch((error) => {
      if (error.code !== 'ENOENT') throw failure('storage')
    })
    if (existing)
      throw failure(existing.isDirectory() && !existing.isSymbolicLink() ? 'incomplete' : 'storage')
  }
  await requireVacantDestination()
  const job = await mkdtemp(join(root, '.install-'))
  const stage = join(job, 'payload')
  try {
    let completed = 0
    for (const [i, file] of plan.files.entries()) {
      const archive = join(job, 'download-' + i)
      await downloadFile(file, archive, {
        signal,
        fetchImpl,
        progress: (bytes) => progress?.(Math.floor(((completed + bytes) * 100) / plan.bytes)),
      })
      await unpack(file, archive, stage, plan.entry, signal)
      completed += file.bytes
    }
    const exe = join(stage, plan.entry)
    const info = await lstat(exe)
    if (!info.isFile() || info.isSymbolicLink() || !info.size) throw failure('verify')
    if (!plan.entry.endsWith('.js')) await chmod(exe, 0o755)
    await requireVacantDestination()
    signal?.throwIfAborted()
    await rename(stage, dest)
  } finally {
    await rm(job, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
  }
}

async function startOllama(signal) {
  const command = await locateClient('ollama')
  if (!command) throw failure('unavailable')
  const [file, ...args] = command
  const child = spawn(file, [...args, 'serve'], {
    cwd: dirname(file),
    windowsHide: true,
    stdio: 'ignore',
    shell: false,
    env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_ORIGINS: '', OLLAMA_NO_CLOUD: '1' },
  })
  let failed = false
  child.once('error', () => {
    failed = true
  })
  child.unref()
  try {
    for (let i = 0; i < 60 && !failed && child.exitCode === null; i++) {
      await pause(300, undefined, { signal })
      const data = await fetch('http://127.0.0.1:11434/api/tags', {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(1200)]),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
      if (Array.isArray(data?.models)) return child
    }
    throw failure('start')
  } catch (error) {
    child.kill()
    throw error
  }
}

export function createClientSetup({
  platform = system,
  offline = false,
  install = installClient,
  start = startOllama,
} = {}) {
  const jobs = new Map()
  const shutdown = new AbortController()
  let pending, owned
  function actionFor(row) {
    if (!row || row.status !== 'missing' || !programs.has(row.id)) return
    if (row.cliInstalled) return row.id === 'ollama' ? 'start' : undefined
    if (!offline && packagePlan(row.id, platform)) return 'install'
  }
  function decorate(row) {
    const job = jobs.get(row.id)
    const action = actionFor(row)
    if ((job?.setupStatus === 'complete' && action) || (job?.setupStatus === 'failed' && !action))
      jobs.delete(row.id)
    if (!jobs.has(row.id) && !action) return row
    return {
      ...row,
      ...(action && { setupAction: action }),
      ...(action === 'install' && { setupBytes: packagePlan(row.id, platform).bytes }),
      ...jobs.get(row.id),
    }
  }
  async function run(id, action, job, discover) {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(20 * 60_000)])
    try {
      if (action === 'install') {
        await install(id, {
          signal,
          platform,
          progress: (percent) => {
            job.setupPercent = percent
          },
        })
        signal.throwIfAborted()
      }
      if (id === 'ollama') {
        job.setupStatus = 'starting'
        delete job.setupPercent
        owned = await start(signal)
      }
      // A concurrent watcher may finish a scan which started before the atomic rename.
      const refresh = async () => (await discover(true)).find((c) => c.id === id)
      let fresh = await refresh()
      if (!fresh || fresh.status === 'missing') {
        signal.throwIfAborted()
        fresh = await refresh()
      }
      if (!fresh || fresh.status === 'missing') throw failure(id === 'ollama' ? 'start' : 'unavailable')
      delete job.setupPercent
      job.setupStatus = 'complete'
    } catch (err) {
      delete job.setupPercent
      job.setupStatus = 'failed'
      job.setupError = ['verify', 'storage', 'incomplete', 'start', 'unsupported', 'unavailable'].includes(
        err?.reason,
      )
        ? err.reason
        : ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOTEMPTY'].includes(err?.code)
          ? 'storage'
          : 'network'
      if (!signal.aborted) await discover(true).catch(() => {})
    }
  }
  let checking = false
  return {
    decorate,
    busy: () => !!pending || checking,
    async request(body, discover) {
      if (
        !body ||
        Object.keys(body).length !== 2 ||
        !programs.has(body.provider) ||
        !['install', 'start'].includes(body.action) ||
        (body.action === 'start' && body.provider !== 'ollama')
      )
        return 400
      if (pending || checking || shutdown.signal.aborted) return 409
      checking = true
      try {
        const row = (await discover(true)).find((c) => c.id === body.provider)
        if (shutdown.signal.aborted || actionFor(row) !== body.action) return 409
        const job = { setupStatus: body.action === 'install' ? 'installing' : 'starting' }
        jobs.set(body.provider, job)
        pending = run(body.provider, body.action, job, discover).finally(() => {
          pending = undefined
        })
        return 200
      } finally {
        checking = false
      }
    },
    async close() {
      shutdown.abort()
      await pending
      if (owned && owned.exitCode === null) owned.kill()
    },
  }
}
