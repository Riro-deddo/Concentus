import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { project } from './update-manifest.mjs'

export const origin = 'https://github.com/' + project + '/releases/'
const cdn = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const day = 86400000
const partial = /^resume-[a-f0-9]{32}\.part$/
const complete = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(dmg|zip|exe)$/

export class IntegrityError extends Error {}
class Interrupted extends Error {
  constructor(retryAfter = 0, issue = 'interrupted') {
    super('Download interrupted')
    this.retryAfter = retryAfter
    this.issue = issue
  }
}

// Start each attempt at GitHub, never at an expired or persisted CDN URL.
export async function getFile(url, signal, fetchImpl, offset = 0, component = false, onStatus) {
  const github = component && new URL(url).hostname === 'github.com'
  for (let i = 0; i < (component ? 4 : 5); i++) {
    signal.throwIfAborted()
    let response
    try {
      response = await fetchImpl(url, {
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        signal,
        headers:
          component || offset
            ? {
                ...(component && { 'accept-encoding': 'identity' }),
                ...(offset && { Range: 'bytes=' + offset + '-' }),
              }
            : undefined,
      })
    } catch (error) {
      signal.throwIfAborted()
      const code = error?.cause?.code ?? error?.code
      if (
        [
          'CERT_HAS_EXPIRED',
          'ERR_TLS_CERT_ALTNAME_INVALID',
          'SELF_SIGNED_CERT_IN_CHAIN',
          'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
          'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
          'DEPTH_ZERO_SELF_SIGNED_CERT',
        ].includes(code)
      )
        throw Object.assign(Error('TLS connection failed'), { issue: 'tls' })
      throw new Interrupted(
        0,
        ['ENOTFOUND', 'EAI_AGAIN'].includes(code)
          ? 'dns'
          : ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(code)
            ? 'timeout'
            : 'connect',
      )
    }
    const { status, headers } = response
    onStatus?.(status)
    if ((status === 200 || (offset && status === 206)) && response.body) return response
    await response.body?.cancel()
    if (offset && status === 416) return response
    if (status === 408 || status === 429 || (status >= 500 && status < 600)) {
      const retry = headers.get('retry-after') || ''
      const wait = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
      throw new Interrupted(
        Math.max(0, wait || 0),
        status === 429 ? 'throttled' : status === 408 ? 'timeout' : 'upstream',
      )
    }
    if (status === 206) throw new IntegrityError()
    const location = headers.get('location')
    if (![301, 302, 303, 307, 308].includes(status) || !location)
      throw Object.assign(Error('Download failed'), {
        issue:
          status === 403 || status === 401
            ? 'denied'
            : status === 404 || status === 410
              ? 'notFound'
              : 'http',
      })
    const next = new URL(location, url)
    if (
      next.protocol !== 'https:' ||
      next.username ||
      next.password ||
      next.port ||
      !(component ? github && cdn.has(next.hostname) : next.href.startsWith(origin) || cdn.has(next.hostname))
    )
      throw new IntegrityError()
    url = next.href
  }
  throw Error('Too many release redirects')
}

// Reuse only the exact signed release and platform. Never persist credentials,
// redirect URLs or installation consent. Keep filenames short on Windows.
export function candidate(dir, name, version, asset) {
  const id = createHash('sha256').update([name, version, asset.size, asset.sha256].join(':')).digest('hex')
  // Stable UUID-shaped name for this signed release only. Native installers
  // require a UUID and still verify the digest before replacing any files.
  const uuid = [
    id.slice(0, 8),
    id.slice(8, 12),
    '4' + id.slice(13, 16),
    '8' + id.slice(17, 20),
    id.slice(20, 32),
  ].join('-')
  return {
    ...asset,
    dir,
    name,
    version,
    path: join(dir, 'resume-' + id.slice(0, 32) + '.part'),
    ready: join(dir, uuid + extname(name)),
  }
}

async function info(path) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function inspect(asset) {
  const folder = await info(asset.dir)
  if (!folder) return
  if (!folder.isDirectory() || folder.isSymbolicLink()) throw new IntegrityError()
  const file = await info(asset.path)
  if (file && (!file.isFile() || file.nlink !== 1n || file.isSymbolicLink())) throw new IntegrityError()
  return file
}

async function checkedFile(handle, asset, prior) {
  const file = await handle.stat({ bigint: true })
  if (!file.isFile() || file.nlink !== 1n || file.size > asset.size) throw new IntegrityError()
  if (!prior) return file
  const same = (entry) =>
    entry?.isFile() && entry.nlink === 1n && entry.ino === file.ino && entry.birthtimeNs === file.birthtimeNs
  if (!same(prior)) throw new IntegrityError()
  if (prior.dev === file.dev) return file
  // Node 22 on Windows may return dev=0 for virtualized temp paths only
  // on lstat. Require two matching, simultaneously open handles in that case.
  if (process.platform !== 'win32' || prior.dev || !file.dev || !file.ino) throw new IntegrityError()
  const again = await inspect(asset)
  if (!same(again) || (again.dev && again.dev !== file.dev)) throw new IntegrityError()
  const confirm = await open(asset.path, 'r')
  try {
    const other = await confirm.stat({ bigint: true })
    if (!same(other) || other.dev !== file.dev) throw new IntegrityError()
  } finally {
    await confirm.close()
  }
  return file
}

export async function savedBytes(asset) {
  const file = await inspect(asset)
  return file && file.size <= asset.size && Date.now() - Number(file.mtimeMs) < 7 * day ? Number(file.size) : 0
}

export async function savedPackage(asset, signal) {
  const path = asset.ready
  const prior = await inspect({ ...asset, path })
  if (!prior) return
  if (Date.now() - Number(prior.mtimeMs) >= 7 * day) {
    await unlink(path)
    return
  }
  try {
    const handle = await open(path, 'r+')
    try {
      const file = await checkedFile(handle, { ...asset, path }, prior)
      if (file.size !== BigInt(asset.size)) throw new IntegrityError()
      await verify(handle, asset, signal)
      return path
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof IntegrityError) await unlink(path).catch(() => {})
    throw error
  }
}

export async function discardPartial(asset) {
  if (await inspect(asset)) await unlink(asset.path)
}

// Called on the same queue as verification, transfer and discard. A check
// should retire old versions even when no newer download is requested.
export async function pruneUpdateCache(dir) {
  const folder = await info(dir)
  if (!folder?.isDirectory() || folder.isSymbolicLink()) return
  const cutoff = Date.now() - 7 * day
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !(partial.test(entry.name) || complete.test(entry.name))) continue
    const other = join(dir, entry.name)
    const file = await info(other)
    if (file?.isFile() && file.nlink === 1n && Number(file.mtimeMs) <= cutoff)
      await unlink(other).catch(() => {})
  }
}

async function openPartial(asset) {
  const { dir, path } = asset
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await inspect(asset)
  await pruneUpdateCache(dir)
  const prior = await inspect(asset)
  const handle = await open(path, prior ? 'r+' : 'wx+', 0o600)
  try {
    await checkedFile(handle, asset, prior)
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function receive(response, handle, asset, offset, signal, progress, timer) {
  if (response.status === 416) {
    await handle.truncate(0)
    progress(0)
    throw new Interrupted()
  }
  const { headers, status } = response
  const start = status === 206 ? offset : 0
  const length = headers.get('content-length')
  const range = headers.get('content-range')
  const expected = 'bytes ' + start + '-' + (asset.size - 1) + '/' + asset.size
  if (
    (status === 206 ? range !== expected : range !== null) ||
    (length !== null && Number(length) !== asset.size - start)
  ) {
    await response.body.cancel()
    throw new IntegrityError()
  }
  // A server may ignore Range and send a full representation instead.
  if (offset && !start) {
    await handle.truncate(0)
    progress(0)
  }
  let position = start
  const reader = response.body.getReader()
  const abort = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read().catch(() => {
        throw new Interrupted()
      })
      signal.throwIfAborted()
      if (done) break
      if (position + value.byteLength > asset.size) throw new IntegrityError()
      let written = 0
      while (written < value.byteLength) {
        signal.throwIfAborted()
        const { bytesWritten } = await handle.write(value, written, value.byteLength - written, position)
        if (!bytesWritten) throw Error('Could not write update')
        written += bytesWritten
        position += bytesWritten
      }
      if (written) {
        timer.refresh()
        progress(position)
      }
    }
    if (position < asset.size) {
      if (length !== null || status === 206) throw new Interrupted()
      throw new IntegrityError()
    }
  } finally {
    signal.removeEventListener('abort', abort)
    await reader.cancel().catch(() => {})
  }
}

// Hash the actual file, including bytes from any earlier session, before the
// atomic rename to a UUID path accepted by either native installer.
async function verify(handle, asset, signal, algorithm = 'sha256') {
  await handle.sync()
  const hash = createHash(algorithm)
  for await (const chunk of handle.createReadStream({ start: 0, autoClose: false, signal })) {
    hash.update(chunk)
  }
  if ((await handle.stat()).size !== asset.size || hash.digest('hex') !== asset[algorithm])
    throw new IntegrityError()
}

export async function downloadPackage(asset, signal, fetchImpl, delays, progress, retry) {
  const url = origin + 'download/v' + asset.version + '/' + asset.name
  return transfer(asset, signal, fetchImpl, delays, progress, retry, { url })
}

// The desktop updater and pinned CLI packages share the range checks and
// on-disk verification. Release downloads always use their signed SHA-256.
export async function transfer(
  asset,
  signal,
  fetchImpl,
  delays,
  progress,
  retry,
  { url, component = false, idleMs = 30000, report },
) {
  try {
    const handle = await openPartial(asset)
    try {
      for (let i = 0; ; i++) {
        signal.throwIfAborted()
        const offset = (await handle.stat()).size
        const began = performance.now()
        progress(offset)
        if (offset === asset.size) break
        const idle = new AbortController()
        const timer = setTimeout(() => idle.abort(), idleMs)
        const attempt = AbortSignal.any([signal, idle.signal])
        let wait
        try {
          let status
          report?.({ stage: 'connect', offset })
          const response = await getFile(url, attempt, fetchImpl, offset, component, (code) => {
            status = code
            report?.({ stage: 'headers', http: code })
          })
          report?.({ stage: 'receive', http: status })
          await receive(response, handle, asset, offset, attempt, progress, timer)
          report?.({ stage: 'received', ms: Math.round(performance.now() - began) })
          break
        } catch (error) {
          signal.throwIfAborted()
          const idleTimeout = idle.signal.aborted
          const reason = idleTimeout
            ? 'timeout'
            : (error.issue ?? (error instanceof IntegrityError ? 'verify' : undefined))
          report?.({
            stage: 'interruption',
            issue: reason,
            ms: Math.round(performance.now() - began),
            waitSeconds: Math.min(86400, Math.ceil((error.retryAfter || 0) / 1000)),
          })
          if (!(error instanceof Interrupted) && !idleTimeout) throw error
          if (i >= delays.length || error.retryAfter > 60000) {
            if (idleTimeout) throw new Interrupted(0, 'timeout')
            throw error
          }
          wait = Math.max(delays[i], error.retryAfter || 0)
        } finally {
          clearTimeout(timer)
        }
        retry(i + 1, Date.now() + wait)
        await sleep(wait, undefined, { signal })
        retry(i + 1)
      }
      report?.({ stage: 'verify' })
      await verify(handle, asset, signal, component && asset.sha512 ? 'sha512' : 'sha256')
    } finally {
      await handle.close()
    }
    signal.throwIfAborted()
    const path = asset.ready
    await rename(asset.path, path)
    return path
  } catch (error) {
    if (error instanceof IntegrityError) await discardPartial(asset).catch(() => {})
    throw error
  }
}
