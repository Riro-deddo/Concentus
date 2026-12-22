import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { feed, newer, project, targets, validVersion, verifiedManifest } from './update-manifest.mjs'

const origin = 'https://github.com/' + project + '/releases/'
const cdn = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const maxManifest = 64 * 1024

class IntegrityError extends Error {}

// Follow only GitHub's release redirects. No local session credentials go on these requests.
async function getFile(url, signal, fetchImpl) {
  for (let i = 0; i < 5; i++) {
    const response = await fetchImpl(url, {
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      signal,
    })
    if (response.status === 200 && response.body) return response
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw Error('Download failed')
    const next = new URL(location, url)
    if (
      next.protocol !== 'https:' ||
      next.username ||
      next.password ||
      next.port ||
      !(next.href.startsWith(origin) || cdn.has(next.hostname))
    )
      throw new IntegrityError()
    url = next.href
  }
  throw Error('Too many release redirects')
}

async function readFeed(response, key) {
  const chunks = []
  let size = 0
  for await (const part of response.body) {
    size += part.byteLength
    if (size > maxManifest) throw new IntegrityError()
    chunks.push(part)
  }
  try {
    return verifiedManifest(Buffer.concat(chunks).toString('utf8'), key)
  } catch {
    throw new IntegrityError()
  }
}

async function prepareDirectory(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new IntegrityError()
  // Only stale files from interrupted downloads. A native installer may still own a recent one.
  const pattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(dmg|zip|exe)$/
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !pattern.test(entry.name)) continue
    const path = join(dir, entry.name)
    const info = await lstat(path).catch(() => null)
    if (info?.isFile() && info.mtimeMs < Date.now() - 86400000) await unlink(path).catch(() => {})
  }
}

async function savePackage(response, path, asset, progress, signal) {
  const header = response.headers.get('content-length')
  if (header && Number(header) !== asset.size) {
    await response.body.cancel()
    throw new IntegrityError()
  }
  const handle = await open(path, 'wx', 0o600)
  try {
    const hash = createHash('sha256')
    let size = 0
    try {
      for await (const part of response.body) {
        signal.throwIfAborted()
        size += part.byteLength
        if (size > asset.size) throw new IntegrityError()
        hash.update(part)
        await handle.writeFile(part)
        progress(size)
      }
      signal.throwIfAborted()
      if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new IntegrityError()
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (error) {
    await unlink(path).catch(() => {})
    throw error
  }
}

// One session, one verified candidate. The page can choose a version, never a package or command.
export function createUpdates({ current, target, dataDir, offline = false, send, fetchImpl = fetch, key }) {
  const readOnly = target === 'macos-readonly'
  const platform = readOnly ? 'macos' : target
  if (!Object.hasOwn(targets, platform) || !validVersion(current)) throw Error('Unknown update target')
  const name = targets[platform]
  const dir = join(dataDir, 'updates')
  const shutdown = new AbortController()
  const state = { current, target, phase: 'idle', canInstall: !readOnly && !offline, offline }
  let asset, staged, transfer
  function snapshot() {
    return { ...state }
  }
  async function check() {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(20000)])
    const response = await getFile(origin + 'latest/download/' + feed, signal, fetchImpl)
    const manifest = await readFeed(response, key)
    const { version, notes, notesEn } = manifest
    state.checkedAt = Date.now()
    if (newer(version, current)) {
      asset = manifest.files[name]
      state.release = { version, size: asset.size, notes, notesEn }
      state.phase = 'available'
    } else state.phase = 'idle'
  }
  async function download(version, controller, selected) {
    const signal = AbortSignal.any([shutdown.signal, controller.signal, AbortSignal.timeout(10 * 60 * 1000)])
    await prepareDirectory(dir)
    signal.throwIfAborted()
    const path = join(dir, randomUUID() + extname(name))
    const response = await getFile(origin + 'download/v' + version + '/' + name, signal, fetchImpl)
    await savePackage(
      response,
      path,
      selected,
      (n) => {
        if (transfer === controller) state.received = n
      },
      signal,
    )
    if (signal.aborted || transfer !== controller) {
      await unlink(path).catch(() => {})
      signal.throwIfAborted()
      return
    }
    staged = { path, version, sha256: selected.sha256 }
    state.phase = 'ready'
  }
  function failed(action, error) {
    state.phase = 'error'
    state.error = error instanceof IntegrityError ? 'verify' : action
    state.received = 0
    if (action === 'install' || error instanceof IntegrityError) {
      if (staged) void unlink(staged.path).catch(() => {})
      staged = undefined
      asset = undefined
      delete state.release
    }
  }
  function request(body, busy = false) {
    const { action, version } = body ?? {}
    if (
      !['check', 'download', 'discard', 'install'].includes(action) ||
      Object.keys(body).some((field) => field !== 'action' && field !== 'version')
    )
      throw Error('Invalid action')
    if (offline) return { ...snapshot(), error: 'offline' }
    if (shutdown.signal.aborted) throw Error('Closed')
    if (action === 'discard') {
      if (version === state.release?.version && ['ready', 'downloading'].includes(state.phase)) {
        transfer?.abort()
        transfer = undefined
        if (staged) void unlink(staged.path).catch(() => {})
        staged = undefined
        state.received = 0
        state.phase = 'available'
      }
      return snapshot()
    }
    if (['checking', 'downloading', 'installing'].includes(state.phase)) return snapshot()
    if (action === 'check') {
      if (state.phase === 'ready') return snapshot()
      delete state.release
      delete state.error
      asset = undefined
      state.phase = 'checking'
      void check().catch((error) => failed('check', error))
    } else {
      if (!state.canInstall || !asset || version !== state.release?.version || !newer(version, current))
        throw Error('Invalid version')
      if (action === 'download') {
        if (state.phase === 'ready') return snapshot()
        delete state.error
        state.received = 0
        state.phase = 'downloading'
        const controller = new AbortController()
        transfer = controller
        void download(version, controller, asset).catch((error) => {
          if (transfer === controller && !shutdown.signal.aborted) failed('download', error)
        })
      } else {
        if (!staged || state.phase !== 'ready' || staged.version !== version) throw Error('Not verified')
        if (busy) return { ...snapshot(), error: 'busy' }
        state.phase = 'installing'
        try {
          send({ ...staged })
        } catch (error) {
          failed('install', error)
        }
      }
    }
    return snapshot()
  }
  return {
    snapshot,
    request,
    installing: () => state.phase === 'installing',
    installFailed() {
      if (state.phase === 'installing') failed('install')
    },
    close() {
      shutdown.abort()
      if (staged && state.phase !== 'installing') void unlink(staged.path).catch(() => {})
    },
  }
}
