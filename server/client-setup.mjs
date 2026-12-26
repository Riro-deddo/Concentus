import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import catalog from './client-packages.json' with { type: 'json' }
import { managedRoot, locateClient, npmEntries } from './client-locations.mjs'
import { clientDirectory, readChoice, receipt, selectClient } from './client-selection.mjs'
import { IntegrityError, discardPartial, savedBytes, transfer } from './update-download.mjs'

const system = process.platform + '-' + process.arch
const programs = new Set(['agy', 'codex', 'gemini', 'qwencli', 'claude', 'ollama'])
const extract = promisify(execFile)
const failure = (reason) => Object.assign(Error('Client setup failed'), { reason })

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
  const version = files[0].url.match(/(?:^|[/-])v?(\d+\.\d+\.\d+)(?=[/-]|\.tgz)/)?.[1]
  return { files, entry, version, bytes: files.reduce((sum, f) => sum + f.bytes, 0) }
}

async function readVersion(command, signal) {
  if (!command) throw failure('unavailable')
  const [executable, ...args] = command
  const { stdout, stderr } = await extract(executable, [...args, '--version'], {
    cwd: dirname(args[0] ?? executable),
    timeout: 15000,
    signal,
    windowsHide: true,
    shell: false,
    maxBuffer: 65536,
  })
  const version = (stdout + ' ' + stderr).match(/\bv?(\d+\.\d+\.\d+)\b/i)?.[1]
  if (!version) throw failure('unavailable')
  return version
}

function componentPart(asset, dir, ready) {
  // Bind a partial to the exact pinned URL, algorithm, size and digest.
  // Never persist vendor redirect URLs or authentication state.
  const algorithm = asset.sha512 ? 'sha512' : 'sha256'
  const pin = [asset.url, asset.bytes, algorithm, asset[algorithm]].join(':')
  const id = createHash('sha256').update(pin).digest('hex').slice(0, 32)
  return {
    dir,
    ready,
    path: join(dir, 'resume-' + id + '.part'),
    size: asset.bytes,
    [algorithm]: asset[algorithm],
  }
}

// Only enum codes, counters and times cross the local API boundary.
const issues = new Set([
  'dns',
  'connect',
  'timeout',
  'denied',
  'notFound',
  'http',
  'throttled',
  'upstream',
  'interrupted',
  'tls',
])
function classify(error, info) {
  if (issues.has(error?.issue)) return ['network', error.issue]
  if (['verify', 'storage', 'incomplete', 'start', 'unsupported', 'unavailable'].includes(error?.reason))
    return [error.reason, error.reason]
  if (['EPERM', 'EACCES', 'EROFS'].includes(error?.code)) return ['storage', 'permission']
  if (
    [
      'EIO',
      'ENOSPC',
      'EDQUOT',
      'ENOTEMPTY',
      'EMFILE',
      'ENFILE',
      'ENOENT',
      'EEXIST',
      'ENOTDIR',
      'EBUSY',
      'ETXTBSY',
    ].includes(error?.code)
  )
    return [
      'storage',
      ['EBUSY', 'ETXTBSY'].includes(error.code)
        ? 'locked'
        : ['ENOSPC', 'EDQUOT'].includes(error.code)
          ? 'space'
          : 'storage',
    ]
  return ['unavailable', info.stage === 'discover' ? 'discover' : 'unknown']
}

function operation(action, plan) {
  const info = {
    id: randomUUID(),
    action,
    version: plan?.version,
    stage: 'prepare',
    received: 0,
    retries: 0,
    attempts: [],
  }
  const start = performance.now()
  let sample = start,
    at = 0
  function progress(bytes) {
    const now = performance.now()
    info.received = bytes
    const attempt = info.attempts.at(-1)
    if (attempt) attempt.received = Math.max(0, bytes - attempt.offset)
    if (now - sample >= 300 && bytes > at) {
      info.speed = Math.round(((bytes - at) * 1000) / (now - sample))
      at = bytes
      sample = now
    }
    info.elapsedMs = Math.round(now - start)
  }
  function report(event) {
    const { stage, offset, http, issue, ms, waitSeconds } = event
    info.elapsedMs = Math.round(performance.now() - start)
    if (stage === 'connect') {
      sample = performance.now()
      at = info.received
      delete info.speed
      delete info.issue
      delete info.waitSeconds
      delete info.retryAt
      info.attempts.push({ offset, received: 0 })
      if (info.attempts.length > 12) info.attempts.shift()
    }
    const last = info.attempts.at(-1)
    if (last && http) last.http = http
    if (last && ms !== undefined) last.ms = ms
    if (issue) {
      info.issue = issue
      if (last) last.issue = issue
    }
    if (waitSeconds) info.waitSeconds = waitSeconds
    if (stage !== 'interruption') info.stage = stage
    if (stage !== 'receive') delete info.speed
  }
  return { info, report, progress }
}

async function clearParts(plan, cache) {
  for (const file of plan.files) {
    for (let n = 0; ; n++) {
      try {
        await discardPartial(componentPart(file, cache))
        break
      } catch (error) {
        if (n >= 3 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error
        await pause(80 * 2 ** n)
      }
    }
  }
}

export async function downloadFile(
  asset,
  path,
  {
    fetchImpl = fetch,
    signal = new AbortController().signal,
    progress = () => {},
    cache = join(dirname(path), '.downloads'),
    retryDelays = [1000, 3000, 8000, 16000].map((ms) => Math.round(ms * (1 + Math.random() * 0.25))),
    report,
    retry = () => {},
    idleMs,
  },
) {
  const url = new URL(asset.url)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw failure('verify')
  const part = componentPart(asset, cache, path)
  const existing = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing) throw failure('storage')
  try {
    await transfer(part, signal, fetchImpl, retryDelays, progress, retry, {
      url: url.href,
      component: true,
      report,
      idleMs,
    })
  } catch (error) {
    if (error instanceof IntegrityError) throw failure('verify')
    throw error
  }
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
  {
    root = managedRoot(),
    platform = system,
    signal,
    progress,
    fetchImpl,
    retry,
    retryDelays,
    resumed,
    installing,
    onPartial,
    report,
    onBytes,
    repair = false,
  } = {},
) {
  const plan = packagePlan(id, platform)
  if (!plan) throw failure('unsupported')
  const copy = repair ? randomUUID() : undefined
  const dest = join(root, clientDirectory(id, copy))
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
  const cache = join(root, '.downloads')
  let createdCache
  try {
    createdCache = await mkdir(cache, { recursive: true, mode: 0o700 })
    onPartial?.(async () => {
      await clearParts(plan, cache)
      if (createdCache) await rmdir(cache).catch(() => {})
    })
    let completed = 0
    for (const [i, file] of plan.files.entries()) {
      const archive = join(job, 'download-' + i)
      let first = true
      await downloadFile(file, archive, {
        cache,
        retryDelays,
        report,
        signal,
        fetchImpl,
        retry: (n, at) => {
          first = true
          retry?.(n, at)
        },
        progress: (bytes) => {
          if (first || !bytes) resumed?.(bytes > 0)
          first = false
          onBytes?.(completed + bytes)
          progress?.(Math.floor(((completed + bytes) * 100) / plan.bytes), bytes > 0)
        },
      })
      signal?.throwIfAborted()
      if (i === plan.files.length - 1) installing?.()
      report?.({ stage: 'unpack' })
      await unpack(file, archive, stage, plan.entry, signal)
      completed += file.bytes
    }
    report?.({ stage: 'validate' })
    const exe = join(stage, plan.entry)
    const info = await lstat(exe)
    if (!info.isFile() || info.isSymbolicLink() || !info.size) throw failure('verify')
    if (!plan.entry.endsWith('.js')) await chmod(exe, 0o755)
    if (repair) {
      // Verify the replacement in isolation before publishing its location.
      try {
        const detected = await readVersion(
          plan.entry.endsWith('.js') ? [process.execPath, exe] : [exe],
          signal,
        )
        if (id !== 'ollama' && detected !== plan.version) throw failure('verify')
      } catch {
        throw failure('verify')
      }
    }
    await writeFile(join(stage, receipt), JSON.stringify({ id, version: plan.version }), {
      flag: 'wx',
      mode: 0o600,
    })
    await requireVacantDestination()
    signal?.throwIfAborted()
    report?.({ stage: 'activate' })
    await rename(stage, dest)
    if (repair || (await readChoice(root, id)).source)
      await selectClient(root, id, { source: 'managed', copy })
  } finally {
    await rm(job, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
    if (createdCache) await rmdir(cache).catch(() => {})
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
  root = managedRoot(),
  changed = async () => {},
  signingIn = () => false,
  locate = locateClient,
} = {}) {
  const jobs = new Map()
  const partials = new Map()
  const versions = new Map()
  const shutdown = new AbortController()
  let pending, owned, cancellation, restoring
  // Restore exactly the current pin. No authorization, download or executable
  // discovery is started as a side effect of reading the cache.
  async function recoverDownloads() {
    if (offline) return
    const cache = join(root, '.downloads')
    for (const id of programs) {
      const plan = packagePlan(id, platform)
      if (!plan) continue
      const counts = await Promise.all(
        plan.files.map((f) => savedBytes(componentPart(f, cache)).catch(() => 0)),
      )
      const bytes = counts.reduce((a, b) => a + b, 0)
      if (!bytes || jobs.has(id) || shutdown.signal.aborted) continue
      const { info } = operation('install', plan)
      info.received = bytes
      info.stage = 'paused'
      jobs.set(id, {
        setupStatus: 'paused',
        setupPercent: Math.floor((100 * bytes) / plan.bytes),
        setupCancellable: true,
        setupInfo: info,
      })
      partials.set(id, () => clearParts(plan, cache))
    }
  }
  function restore() {
    return (restoring ??= recoverDownloads())
  }
  function actionFor(row) {
    if (!row || row.status !== 'missing' || !programs.has(row.id)) return
    if (row.cliInstalled) return row.id === 'ollama' ? 'start' : undefined
    if (row.cliAlternative) return
    if (!offline && packagePlan(row.id, platform)) return 'install'
  }
  function decorate(row) {
    const pinned = !offline && packagePlan(row.id, platform)
    const known = versions.get(row.id)
    if (
      known &&
      (row.cliVersion ||
        known.source !== row.cliSource ||
        known.identity !== row.cliIdentity ||
        !row.cliInstalled)
    )
      versions.delete(row.id)
    if (row.cliInstalled || row.cliRepairable) {
      row = {
        ...row,
        ...(pinned && { cliPinnedVersion: pinned.version, setupBytes: pinned.bytes }),
        ...(!pinned && { cliRepairable: false }),
        ...(versions.has(row.id) && { cliVersion: known.version }),
      }
    }
    const job = jobs.get(row.id)
    const action = actionFor(row)
    if (job?.setupStatus === 'paused' && row.cliInstalled && !action) {
      job.setupRepair = true
      job.setupInfo.action = 'repair'
    }
    if (
      (job?.setupStatus === 'complete' && action) ||
      (job?.setupStatus === 'failed' && !action && !job.setupRepair && !job.setupCancellable)
    )
      jobs.delete(row.id)
    if (!jobs.has(row.id) && !action) return row
    return {
      ...row,
      ...(action && { setupAction: action }),
      ...(action === 'install' && { setupBytes: packagePlan(row.id, platform).bytes }),
      ...structuredClone(jobs.get(row.id)),
    }
  }
  async function run(id, action, job, discover, cancel) {
    const { info, report, progress: onBytes } = operation(action, packagePlan(id, platform))
    job.setupInfo = info
    let partial = false
    // Transfers enforce an idle deadline, not a wall-clock limit on slow links.
    const signal = AbortSignal.any([shutdown.signal, cancel.signal])
    try {
      if (action === 'install' || action === 'repair') {
        if (action === 'repair') job.setupRepair = true
        job.setupCancellable = true
        await install(id, {
          root,
          repair: action === 'repair',
          signal,
          platform,
          report,
          onBytes,
          onPartial: (discard) => partials.set(id, discard),
          resumed: (value) => {
            job.setupResuming = value
          },
          retry: (attempt, at) => {
            if (at) {
              job.setupRetry = attempt
              info.retries++
              info.retryAt = at
              report({ stage: 'waiting' })
            } else delete job.setupRetry
          },
          installing: () => {
            delete job.setupCancellable
            delete job.setupResuming
            partials.delete(id)
          },
          progress: (percent, hasBytes) => {
            job.setupPercent = percent
            partial = hasBytes
          },
        })
        signal.throwIfAborted()
        delete job.setupCancellable
        partials.delete(id)
        versions.delete(id)
        report({ stage: 'discover' })
        await changed(id)
      }
      if (id === 'ollama' && action !== 'repair') {
        report({ stage: 'start' })
        job.setupStatus = 'starting'
        delete job.setupPercent
        owned = await start(AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
      }
      // A concurrent watcher may finish a scan which started before the atomic rename.
      const refresh = async () => (await discover(true)).find((c) => c.id === id)
      report({ stage: 'discover' })
      let fresh = await refresh()
      if (!fresh || fresh.status === 'missing') {
        signal.throwIfAborted()
        fresh = await refresh()
      }
      if (!fresh || (fresh.status === 'missing' && !(action === 'repair' && fresh.cliInstalled)))
        throw failure(id === 'ollama' ? 'start' : 'unavailable')
      delete job.setupPercent
      report({ stage: 'complete' })
      delete info.issue
      job.setupStatus = 'complete'
    } catch (err) {
      delete job.setupRetry
      delete job.setupResuming
      delete job.setupCancellable
      job.setupStatus = 'failed'
      const [category, issue] = classify(err, info)
      job.setupError = category
      info.issue = issue
      delete info.retryAt
      if (cancel.signal.aborted) {
        report({ stage: 'cleanup' })
        try {
          await partials.get(id)?.()
          job.setupError = 'cancelled'
          info.issue = 'cancelled'
          info.received = 0
        } catch {
          job.setupError = 'storage'
          info.issue = 'cleanup'
        }
      }
      if (
        partials.has(id) &&
        (info.issue === 'cleanup' ||
          (!cancel.signal.aborted && partial && ['network', 'storage'].includes(category)))
      ) {
        job.setupCancellable = true
      } else {
        delete job.setupPercent
        partials.delete(id)
      }
      if (!signal.aborted) await discover(true).catch(() => {})
    }
  }
  let checking = false
  return {
    decorate,
    restore,
    busy: () => !!pending || checking,
    async request(body, discover) {
      await restore()
      if (
        !body ||
        Object.keys(body).length !== 2 ||
        !programs.has(body.provider) ||
        !['install', 'start', 'cancel', 'repair', 'managed', 'system', 'version'].includes(body.action) ||
        (body.action === 'start' && body.provider !== 'ollama')
      )
        return 400
      if (checking || shutdown.signal.aborted) return 409
      if (body.action === 'cancel') {
        const job = jobs.get(body.provider)
        if (!job?.setupCancellable) return 409
        if (pending) {
          if (job.setupStatus !== 'installing' || cancellation.signal.aborted) return 409
          cancellation.abort()
          await pending
        } else {
          const discard = partials.get(body.provider)
          if (!discard) return 409
          checking = true
          try {
            await discard()
            partials.delete(body.provider)
            delete job.setupCancellable
            delete job.setupPercent
            job.setupError = 'cancelled'
            job.setupStatus = 'failed'
            Object.assign(job.setupInfo, { stage: 'cleanup', issue: 'cancelled', received: 0 })
          } catch {
            job.setupStatus = 'failed'
            job.setupError = 'storage'
            Object.assign(job.setupInfo, { stage: 'cleanup', issue: 'cleanup' })
          } finally {
            checking = false
          }
        }
        return 200
      }
      if (pending) return 409
      checking = true
      try {
        const row = (await discover(true)).find((c) => c.id === body.provider)
        if (shutdown.signal.aborted || !row) return 409
        const id = body.provider
        if (['managed', 'system', 'repair', 'version'].includes(body.action) && signingIn()) return 409
        if (body.action === 'version') {
          if (!row.cliInstalled || !row.cliSource) return 409
          const version = await readVersion(await locate(id, row.cliIdentity), shutdown.signal)
          versions.set(id, { source: row.cliSource, identity: row.cliIdentity, version })
          return 200
        }
        if (['managed', 'system'].includes(body.action)) {
          if (row.cliAlternative !== body.action) return 409
          await directory(dirname(root))
          await directory(root)
          const choice = await readChoice(root, id)
          await selectClient(root, id, { source: body.action, copy: choice.copy })
          versions.delete(id)
          jobs.delete(id)
          await changed(id)
          await discover(true)
          return 200
        }
        if (body.action === 'repair') {
          if (!row.cliRepairable || offline || !packagePlan(id, platform)) return 409
        } else if (actionFor(row) !== body.action) return 409
        const job = { setupStatus: body.action === 'start' ? 'starting' : 'installing' }
        jobs.set(body.provider, job)
        cancellation = new AbortController()
        pending = run(body.provider, body.action, job, discover, cancellation).finally(() => {
          pending = undefined
          cancellation = undefined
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
