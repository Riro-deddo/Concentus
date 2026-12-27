import { updateHealth } from './update-health.mjs'
import { unlink } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { feed, newer, targets, validVersion, verifiedManifest } from './update-manifest.mjs'
import {
  candidate,
  discardPartial,
  downloadPackage,
  getFile,
  IntegrityError,
  origin,
  pruneUpdateCache,
  savedBytes,
  savedPackage,
} from './update-download.mjs'

const maxManifest = 64 * 1024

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

// One session, one verified candidate. The page can choose a version, never a package or command.
export function createUpdates({
  activity,
  current,
  target,
  dataDir,
  offline = false,
  send,
  fetchImpl = fetch,
  key,
  retryDelays = [1000, 3000, 8000],
  remove = unlink,
}) {
  const readOnly = target === 'macos-readonly'
  const platform = readOnly ? 'macos' : target
  if (!Object.hasOwn(targets, platform) || !validVersion(current)) throw Error('Unknown update target')
  const name = targets[platform]
  const dir = join(dataDir, 'updates')
  const health = updateHealth(dataDir, platform, current)
  const shutdown = new AbortController()
  const state = { current, target, phase: 'idle', canInstall: !readOnly && !offline, offline }
  let asset, staged, transfer
  // Cancel/discard and immediate redownload may overlap. Drain prior file I/O
  // before reusing a candidate path, even when the previous stream aborts late.
  let pending = Promise.resolve()
  function resetRetry() {
    delete state.retryAt
    delete state.retryAttempt
    delete state.maxRetries
  }
  function snapshot() {
    const lastUpdate = health.snapshot(state.phase === 'installing')
    return {
      ...state,
      ...(lastUpdate && { lastUpdate }),
      ...(lastUpdate?.result === 'delayed' && { phase: 'verifying' }),
    }
  }
  async function check() {
    if (state.canInstall) await pruneUpdateCache(dir).catch(() => {})
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(20000)])
    const response = await getFile(origin + 'latest/download/' + feed, signal, fetchImpl)
    const manifest = await readFeed(response, key)
    const { version, notes, notesEn } = manifest
    staged = asset = undefined
    delete state.release
    state.received = 0
    state.checkedAt = Date.now()
    if (newer(version, current)) {
      asset = candidate(dir, name, version, manifest.files[name])
      if (state.canInstall) {
        const path = await savedPackage(asset, signal)
        if (path) staged = { path, version, sha256: asset.sha256 }
        state.received = path ? asset.size : await savedBytes(asset)
      }
      state.release = { version, size: asset.size, notes, notesEn }
      state.phase = staged ? 'ready' : 'available'
    } else state.phase = 'idle'
  }
  async function download(version, controller, selected) {
    // transfer() refreshes its 30-second idle deadline after every write.
    // A large DMG on a slow but healthy link has no total-time cutoff.
    const signal = AbortSignal.any([shutdown.signal, controller.signal])
    signal.throwIfAborted()
    const path = await downloadPackage(
      selected,
      signal,
      fetchImpl,
      retryDelays,
      (n) => {
        if (transfer === controller) state.received = n
      },
      (number, at) => {
        if (transfer !== controller) return
        state.retryAttempt = number
        state.maxRetries = retryDelays.length
        if (at) state.retryAt = at
        else delete state.retryAt
      },
    )
    if (signal.aborted || transfer !== controller) {
      await unlink(path).catch(() => {})
      signal.throwIfAborted()
      return
    }
    resetRetry()
    staged = { path, version, sha256: selected.sha256 }
    state.phase = 'ready'
  }
  function failed(action, error) {
    state.phase = 'error'
    state.error = error instanceof IntegrityError ? 'verify' : action
    resetRetry()
    if (!['download', 'check'].includes(state.error)) state.received = 0
    if (action === 'install') health.finish('failed')
    if (action === 'install' || error instanceof IntegrityError) {
      if (staged) void unlink(staged.path).catch(() => {})
      staged = undefined
      asset = undefined
      delete state.release
    }
  }
  let checkRequired = false
  async function clearCache(selected) {
    for (let attempt = 0; ; attempt++) {
      try {
        await remove(selected.ready).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
        await discardPartial(selected)
        state.received = 0
        if (checkRequired) {
          state.phase = 'error'
          state.error = 'check'
        }
        return
      } catch (e) {
        if (attempt >= 3 || !['EBUSY', 'EACCES', 'EPERM'].includes(e?.code)) {
          state.phase = 'error'
          state.error = 'discard'
          return
        }
        await delay(80 * 2 ** attempt)
      }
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
    if (state.clearing && action === 'install') throw Error('Not verified')
    if (state.clearing && action !== 'download') return snapshot()
    if (state.error === 'discard' && action === 'check') return snapshot()
    if (action === 'discard') {
      if (
        asset &&
        version === state.release?.version &&
        (['available', 'ready', 'downloading'].includes(state.phase) ||
          ['download', 'discard', 'check'].includes(state.error))
      ) {
        const selected = asset
        checkRequired ||= state.error === 'check'
        state.clearing = true
        pending = pending
          .then(() => clearCache(selected))
          .finally(() => {
            delete state.clearing
          })
        transfer?.abort()
        transfer = undefined
        resetRetry()
        delete state.error
        staged = undefined
        state.phase = 'available'
      }
      return snapshot()
    }
    if (['checking', 'downloading', 'installing'].includes(state.phase)) return snapshot()
    if (action === 'check') {
      staged = undefined
      delete state.error
      state.phase = 'checking'
      pending = pending
        .then(() => (activity ? activity.run('check', 'github', 'independent', 'update', check) : check()))
        .then(() => {
          checkRequired = false
        })
        .catch((error) => {
          checkRequired = true
          failed('check', error)
        })
    } else {
      if (checkRequired || state.error === 'discard' || state.error === 'check')
        throw Error('Update unavailable')
      if (!state.canInstall || !asset || version !== state.release?.version || !newer(version, current))
        throw Error('Invalid version')
      if (action === 'download') {
        if (state.phase === 'ready') return snapshot()
        delete state.error
        state.phase = 'downloading'
        const controller = new AbortController()
        transfer = controller
        const selected = asset
        pending = pending
          .then(() => {
            if (state.error === 'discard') return
            const fetchPackage = () => download(version, controller, selected)
            return activity
              ? activity.run('download', 'github', 'independent', 'manual', fetchPackage)
              : fetchPackage()
          })
          .catch((error) => {
            if (transfer === controller && !shutdown.signal.aborted) failed('download', error)
          })
      } else {
        if (!staged || state.phase !== 'ready' || staged.version !== version) throw Error('Not verified')
        if (busy) return { ...snapshot(), error: 'busy' }
        delete state.error
        state.phase = 'installing'
        try {
          health.begin(version)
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
    stage(name) {
      if (state.phase === 'installing') health.stage(name)
    },
    confirm() {
      if (state.phase !== 'installing') health.confirm()
    },
    installPaused() {
      if (state.phase === 'installing') {
        state.phase = 'ready'
        health.finish('paused')
        state.error = 'browser'
      }
    },
    installFailed() {
      if (state.phase === 'installing') failed('install')
    },
    close() {
      shutdown.abort()
      // A later session rechecks the signed feed and the entire cached file.
      return pending
    },
  }
}
