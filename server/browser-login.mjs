import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { locateClient } from './client-locations.mjs'
import { terminate } from './providers.mjs'

// These CLIs initiate the browser flow and own the loopback callback. The
// terminal fallback may print a *different* URL that needs a manual code.
// Never forward either link, the output, or a pasted code to the workbench.
const commands = new Map([
  ['claude', ['auth', 'login']],
  ['codex', ['login']],
  ['agy', ['login']],
])

// Only a prefix of a known phrase survives a read boundary. In particular
// never keep a tail containing the CLI's URL, state or authorization code.
const phrases = [
  'https://',
  'open browser',
  'open your browser',
  'opening browser',
  'opening your browser',
  'waiting for sign in',
  'waiting for sign-in',
  'no browser found',
  'could not open',
  ...['failed', 'unable', 'could not', 'cannot'].flatMap((word) => [word + ' to open', word + ' to launch']),
]
const prefixes = new Set(
  phrases.flatMap((word) => Array.from({ length: word.length - 1 }, (_, i) => word.slice(0, i + 1))),
)
const longest = Math.max(...phrases.map((word) => word.length))
function observeStream(observe) {
  let prefix = ''
  return (bytes) => {
    const text = prefix + bytes.toString('utf8')
    observe(text)
    prefix = ''
    const end = text.slice(-longest).toLowerCase()
    for (let i = 0; i < end.length; i++) {
      if (prefixes.has(end.slice(i))) {
        prefix = end.slice(i)
        break
      }
    }
  }
}

export function createBrowserLogin({ locate = locateClient, startupMs = 30_000, timeoutMs = 300_000 } = {}) {
  const jobs = new Map()
  let closed = false

  async function run(job, verify) {
    const { provider, signal } = job
    let cwd, timer, child
    function fail(error) {
      job.phase = 'failed'
      job.error = error
    }
    function timeout(ms) {
      clearTimeout(timer)
      timer = setTimeout(() => job.abort.abort(), ms)
      timer.unref()
    }
    function observe(text) {
      if (job.phase !== 'starting' && job.phase !== 'waiting') return
      // Only retain the match result. Both stdout and stderr are used by
      // official clients, including when a browser handler reports failure.
      const failed =
        /(?:failed|unable|could not|cannot) to (?:open|launch)|could not open|no browser found/i.test(text)
      if (failed) job.error = 'open'
      if (
        job.phase === 'starting' &&
        (failed || /https:\/\/|open(?:ing)? (?:your )?browser|waiting for sign.in/i.test(text))
      ) {
        job.phase = 'waiting'
        timeout(timeoutMs)
      }
    }
    try {
      timeout(startupMs)
      const command = await locate(provider)
      if (!command) return fail('unsupported')
      const [exe, ...prefix] = command
      cwd = await mkdtemp(join(tmpdir(), 'concentus-auth-'))
      signal.throwIfAborted()
      child = spawn(exe, [...prefix, ...commands.get(provider)], {
        cwd,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const code = await new Promise((resolve) => {
        const stop = () => {
          // Do not wait for inherited streams held by browser subprocesses.
          child.stdin.destroy()
          child.stdout.destroy()
          child.stderr.destroy()
          // An installed native CLI may have started a new browser process.
          // Never kill that browser when the user cancels authorization.
          if (exe === process.execPath && prefix.length) terminate(child)
          else child.kill('SIGKILL')
        }
        const finish = (code) => {
          signal.removeEventListener('abort', stop)
          resolve(code)
        }
        signal.addEventListener('abort', stop, { once: true })
        child.once('error', () => finish(-1))
        child.once('exit', finish)
        child.stdin.on('error', () => {})
        for (const stream of [child.stdout, child.stderr]) {
          stream.on('error', () => {})
          stream.on('data', observeStream(observe))
        }
      })
      clearTimeout(timer)
      if (signal.aborted) return fail('expired')
      if (code !== 0) return fail(job.error ?? 'failed')
      job.phase = 'verifying'
      job.error = undefined
      const rows = await verify()
      if (!rows.some((r) => r.id === provider && r.status === 'ready')) return fail('unverified')
      if (jobs.get(provider) === job) jobs.delete(provider)
    } catch {
      fail(signal.aborted ? 'expired' : 'failed')
    } finally {
      clearTimeout(timer)
      child?.stdin.destroy()
      child?.stdout.destroy()
      child?.stderr.destroy()
      if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    }
  }

  async function cancel(provider) {
    const job = jobs.get(provider)
    if (!job) return
    jobs.delete(provider)
    clearTimeout(job.recheck)
    job.abort.abort()
    await job.done
  }
  return {
    cancel,
    busy: () => [...jobs.values()].some((job) => job.phase !== 'failed'),
    async close() {
      closed = true
      await Promise.allSettled(Array.from(jobs.keys(), cancel))
    },
    decorate(row) {
      if (!commands.has(row.id)) return row
      if (row.status === 'missing') {
        void cancel(row.id)
        return row
      }
      const job = jobs.get(row.id)
      if (row.status === 'ready' && job?.phase === 'failed') jobs.delete(row.id)
      // An external sign-in may finish while this flow is still polling.
      // Let a normal callback exit first, then corroborate with a fresh probe.
      if (row.status === 'ready' && job?.phase === 'waiting' && !job.recheck) {
        job.recheck = setTimeout(async () => {
          if (jobs.get(row.id) !== job || job.phase !== 'waiting') return
          try {
            const rows = await job.verify()
            if (
              jobs.get(row.id) === job &&
              job.phase === 'waiting' &&
              rows.some((r) => r.id === row.id && r.status === 'ready')
            )
              await cancel(row.id)
          } catch {
            // A failed probe cannot establish an external sign-in.
          } finally {
            job.recheck = undefined
          }
        }, 1200)
        job.recheck.unref()
      }
      const current = jobs.get(row.id)
      return {
        ...row,
        browserLogin: current?.phase ?? 'available',
        ...(current?.error && { browserError: current.error }),
      }
    },
    async request(body, verify) {
      const { provider, action } = body ?? {}
      if (
        !commands.has(provider) ||
        Object.keys(body).length !== 2 ||
        !['start', 'open', 'cancel'].includes(action)
      )
        return 400
      if (closed) return 409
      const previous = jobs.get(provider)
      if (action === 'cancel') {
        await cancel(provider)
        return 200
      }
      // Restart the official flow on reopen, invalidating the previous callback.
      if (action === 'open') {
        if (previous?.phase !== 'waiting') return 409
        if (previous.reopened && Date.now() - previous.reopened < 2000) return 429
      } else if (previous && previous.phase !== 'failed') return 409
      if (previous) await cancel(provider)
      if (closed || jobs.has(provider)) return 409
      const abort = new AbortController()
      const job = {
        provider,
        verify,
        abort,
        signal: abort.signal,
        phase: 'starting',
        reopened: action === 'open' ? Date.now() : 0,
      }
      jobs.set(provider, job)
      job.done = run(job, verify)
      return 200
    },
  }
}
