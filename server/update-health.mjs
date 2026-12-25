import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validVersion, targets } from './update-manifest.mjs'

const stages = ['handoff', 'verify', 'mount', 'copy', 'signature', 'restart']
const results = ['pending', 'paused', 'failed', 'installed', 'restored']
const keep = 14 * 86400_000
const stalled = 120_000

// One local receipt. It is diagnostic only, never authority to install a package.
export function updateHealth(dataDir, target, current) {
  const file = join(dataDir, 'update-health-v1.json')
  function load() {
    try {
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) return
      const { id, from, version, platform, stage, result, start, at } = JSON.parse(readFileSync(file, 'utf8'))
      if (
        typeof id !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(id) ||
        !validVersion(from) ||
        !validVersion(version) ||
        typeof platform !== 'string' ||
        !Object.hasOwn(targets, platform) ||
        !stages.includes(stage) ||
        !results.includes(result) ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(at) ||
        start < 0 ||
        start > at ||
        at > Date.now() + 60000
      )
        return
      if (Date.now() - at > keep) {
        unlinkSync(file)
        return
      }
      return { id, from, version, platform, stage, result, start, at }
    } catch {
      /* No prior handoff or unavailable diagnostic storage. */
    }
  }
  let prior = load()
  function record(next) {
    prior = next
    const tmp = file + '.' + randomUUID()
    try {
      writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      renameSync(tmp, file)
    } catch {
      // A read-only profile must not turn diagnostics into an install failure.
      try {
        unlinkSync(tmp)
      } catch {}
    }
  }
  return {
    begin(version) {
      const now = Date.now()
      record({
        id: randomUUID(),
        from: current,
        version,
        platform: target,
        stage: 'handoff',
        result: 'pending',
        start: now,
        at: now,
      })
    },
    stage(stage) {
      if (prior?.result === 'pending' && stages.includes(stage) && prior.stage !== stage)
        record({ ...prior, stage, at: Date.now() })
    },
    finish(result) {
      if (prior?.result === 'pending' && results.includes(result))
        record({ ...prior, result, at: Date.now() })
    },
    confirm() {
      if (prior?.platform !== target || prior.result !== 'pending') return
      if (current === prior.version) this.finish('installed')
      else if (current === prior.from) this.finish('restored')
    },
    snapshot(active) {
      if (!prior || (!active && Date.now() - prior.at > keep)) return
      const { result, ...rest } = prior
      const waiting = result === 'pending'
      return {
        ...rest,
        result: !waiting
          ? result
          : !active
            ? 'unconfirmed'
            : Date.now() - prior.at >= stalled
              ? 'delayed'
              : result,
        elapsedMs: Math.max(0, (waiting && active ? Date.now() : prior.at) - prior.start),
      }
    },
  }
}
