import { spawn, execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { locateClient } from './client-locations.mjs'
import { validModel } from '../shared/model-id.mjs'

const path = '/auth/subscription'
const win = process.platform === 'win32'
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const run = promisify(execFile)
const fail = (reason) => Object.assign(Error('Qwen authorization failed'), { reason })
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

// Rebuild the official link instead of forwarding arbitrary URLs or redirects
// from a CLI. Neither the private daemon token nor the device URL goes to the UI.
function authorizationUrl(raw) {
  const url = new URL(raw)
  const code = url.searchParams.get('user_code')
  if (
    url.origin !== 'https://chat.qwen.ai' ||
    url.username ||
    url.password ||
    url.pathname !== '/authorize' ||
    !code ||
    !/^[-A-Za-z0-9_]{3,96}$/.test(code)
  )
    throw fail('failed')
  return 'https://chat.qwen.ai/authorize?user_code=' + code + '&client=cli&entry=qwen_code&paywallScene=cli'
}

async function openPage(url) {
  const [program, ...args] = win
    ? [join(system32, 'rundll32.exe'), 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open', url]
  await run(program, args, { shell: false, windowsHide: true, timeout: 8000 })
}

// Launch the installed Qwen program in a new empty directory. The official
// CLI alone performs the device flow and stores the resulting credentials.
export async function launchQwen(signal) {
  const command = await locateClient('qwencli')
  if (!command) throw fail('unsupported')
  const cwd = await mkdtemp(join(tmpdir(), 'concentus-qwen-'))
  const cleanup = () => rm(cwd, { recursive: true, force: true, maxRetries: 4 }).catch(() => {})
  const secret = randomBytes(32).toString('hex')
  const [exe, ...prefix] = command
  const env = { ...process.env, TMP: cwd, TEMP: cwd, TMPDIR: cwd, NO_COLOR: '1' }
  // Older clients may interpret a new subcommand as a normal prompt.
  try {
    const { stdout } = await run(exe, [...prefix, '--help'], {
      cwd,
      env,
      signal,
      timeout: 9000,
      windowsHide: true,
      shell: false,
    })
    if (!stdout.includes('qwen serve') || !stdout.includes('qwen-subscription')) throw fail('unsupported')
  } catch {
    await cleanup()
    throw fail('unsupported')
  }
  const child = spawn(
    exe,
    [...prefix, 'serve', '--hostname', '127.0.0.1', '--port', '0', '--require-auth', '--no-web', '--bare'],
    {
      cwd,
      windowsHide: true,
      shell: false,
      detached: !win,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...env, QWEN_SERVER_TOKEN: secret },
    },
  )
  const ended = new AbortController()
  child.on('error', () => ended.abort())
  child.on('exit', () => ended.abort())
  child.stdin.on('error', () => {})
  let origin,
    closed = false
  async function close() {
    if (closed) return
    closed = true
    if (child.pid && !ended.signal.aborted) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(3000) }).catch(() => {})
      // Qwen may prewarm a second CLI. Stop only this private process tree.
      if (win)
        await run(join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 3000,
        }).catch(() => child.kill())
      else {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {
          child.kill()
        }
      }
      await exited
      if (!ended.signal.aborted) child.kill('SIGKILL')
    }
    await cleanup()
  }
  async function request(route, method = 'GET') {
    const cancel = method === 'DELETE'
    const res = await fetch(origin + route, {
      method,
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      ...(method === 'POST' && { body: '{}' }),
      signal: AbortSignal.any([
        ended.signal,
        AbortSignal.timeout(cancel ? 1300 : 15000),
        ...(cancel ? [] : [signal]),
      ]),
    })
    if (cancel) {
      await res.body?.cancel()
      return
    }
    if (res.status === 503 && route === path) {
      await res.body?.cancel()
      return { starting: true }
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok && data.code !== 'subscription_required')
      throw fail(
        res.status === 404
          ? 'unsupported'
          : res.status === 401
            ? 'expired'
            : res.status === 403
              ? 'denied'
              : 'network',
      )
    return data
  }
  try {
    const startup = AbortSignal.any([signal, ended.signal, AbortSignal.timeout(18000)])
    let buffer = ''
    function read(chunk) {
      buffer += chunk.toString('utf8')
      if (buffer.length > 32768) throw fail('unsupported')
      const port = buffer.match(
        /(?:^|\n)qwen serve listening on http:\/\/127\.0\.0\.1:(\d{1,5})(?=\s|\/)/,
      )?.[1]
      if (port && +port > 0 && +port < 65536) origin = 'http://127.0.0.1:' + port
    }
    while (!origin) {
      const [chunk] = await once(child.stdout, 'data', { signal: startup })
      read(chunk)
    }
    child.stdout.resume()
    // Refuse clients that silently ignore --require-auth or start an open service.
    const unauthenticated = await fetch(origin + path, { signal: startup, redirect: 'error' })
    await unauthenticated.body?.cancel()
    if (unauthenticated.status !== 401) throw fail('unsupported')
    return { request, close }
  } catch {
    await close()
    throw fail('unsupported')
  }
}

export function createQwenLogin({
  launch = launchQwen,
  open = openPage,
  interval = 900,
  now = Date.now,
  choiceFile,
  offline = false,
} = {}) {
  let active, model, reason, checkingModel
  let retryAt = 0,
    retries = 0
  // A failed or cancelled subscription must not silently redirect a saved
  // task to a metered API key configured separately in the CLI.
  // Remember the chosen billing route only. A previous process is never
  // evidence of a subscription or permission to use a particular model.
  let resume = !!choiceFile && existsSync(choiceFile)
  let subscriptionSelected = resume
  async function remember() {
    if (!choiceFile) return
    await mkdir(dirname(choiceFile), { recursive: true, mode: 0o700 })
    try {
      await writeFile(choiceFile, 'subscription', { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  async function flow(job) {
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(5 * 60_000)])
    let daemon, route, verified
    try {
      daemon = await launch(signal)
      const { request } = daemon
      let info
      for (let i = 0; i < 60; i++) {
        info = await request(path)
        if (!info.starting) break
        await pause(250, undefined, { signal })
      }
      if (!info.enabled) throw fail('unsupported')
      if (job.check && !info.signedIn) throw fail('expired')
      if (!info.signedIn || job.retry) {
        const { id } = await request(path + '/flows?paywallScene=cli', 'POST')
        if (typeof id !== 'string' || !uuid.test(id)) throw fail('unsupported')
        route = path + '/flows/' + id
        for (;;) {
          signal.throwIfAborted()
          const status = await request(route)
          signal.throwIfAborted()
          if (status.status === 'ready') break
          if (status.status !== 'waiting')
            throw fail(
              status.errorCode === 'expired_token'
                ? 'expired'
                : status.errorCode === 'access_denied'
                  ? 'denied'
                  : 'network',
            )
          if (status.authorizationUrl && !job.url) {
            job.url = authorizationUrl(status.authorizationUrl)
            // If the OS failed to start its URL handler, the user can retry or
            // fall back to the interactive terminal without leaking the code.
            await open(job.url).catch(() => {
              job.openFailed = true
            })
          }
          await pause(interval, undefined, { signal })
        }
      }
      job.url = undefined
      // The read-only default-model query does not set settingsScope. Leave the
      // user's other Qwen API and workspace configurations untouched.
      signal.throwIfAborted()
      checkingModel = true
      const data = await request(path + '/model', 'POST')
      if (data.code === 'subscription_required') throw fail('subscription')
      if (typeof data.modelId !== 'string' || !validModel.test(data.modelId)) throw fail('failed')
      verified = data.modelId
    } catch (error) {
      if (active === job) reason = signal.aborted ? 'expired' : error?.reason || 'network'
    } finally {
      job.url = undefined
      if (daemon) {
        if (route && !verified) await daemon.request(route, 'DELETE').catch(() => {})
        await daemon.close()
      }
      if (active === job) {
        active = undefined
        model = verified
        // Only renew a previously selected subscription check. Do not start
        // a new interactive flow, open a page or fall back to API billing.
        resume = job.check && reason === 'network'
        const delay = [5000, 15000, 60000][retries]
        retryAt = resume && delay ? now() + delay : 0
        if (retryAt) retries++
      }
    }
  }
  async function cancel() {
    const job = active
    resume = false
    retries = retryAt = 0
    active = undefined
    model = reason = checkingModel = undefined
    if (job) {
      job.abort.abort()
      await job.done
    }
  }
  // Losing sight of a formerly verified CLI is not an explicit cancellation.
  // Drop all permissions now, but allow a read-only check when it reappears.
  function unavailable() {
    const recheck = !!(model || resume || active?.check)
    const stopped = cancel()
    resume = recheck
    return stopped
  }
  function begin(check) {
    const job = { abort: new AbortController(), check, retry: !check && reason === 'subscription' }
    subscriptionSelected = true
    resume = false
    retryAt = 0
    reason = model = checkingModel = undefined
    active = job
    job.done = flow(job)
    return job.done
  }
  return {
    cancel,
    unavailable,
    offline,
    busy: () => !!active,
    retryIfDue() {
      if (retryAt && now() >= retryAt && !offline && resume && !active) void begin(true)
    },
    blocked: () => subscriptionSelected && !model,
    async revalidate() {
      if (!offline && (model || resume) && !active) {
        retries = 0
        await begin(true)
      }
    },
    model: () => model,
    decorate(row) {
      if (row.status === 'missing') {
        void unavailable()
        return row
      }
      if (subscriptionSelected && !model) row = { ...row, qwenBlocked: true, verifiedModels: [] }
      if (offline) return { ...row, qwenLogin: 'offline' }
      if (checkingModel && !model) row = { ...row, qwenModelCheck: true }
      if (active)
        return {
          ...row,
          qwenLogin: active.url ? 'waiting' : 'starting',
          ...(active.openFailed && { qwenError: 'failed' }),
        }
      if (reason) return { ...row, qwenLogin: 'failed', qwenError: reason }
      if (!model) return { ...row, qwenLogin: 'available' }
      return {
        ...row,
        qwenLogin: 'connected',
        status: 'ready',
        verifiedModels: [model],
        workspaceDefault: true,
        detail: '已检测到客户端登录状态',
      }
    },
    async request(body) {
      if (
        !body ||
        Object.keys(body).length !== 1 ||
        !['start', 'open', 'cancel', 'default'].includes(body.action)
      )
        return 400
      if (body.action === 'cancel' || body.action === 'default') {
        await cancel()
        if (body.action === 'default') {
          if (choiceFile) await rm(choiceFile, { force: true })
          subscriptionSelected = resume = false
        }
        return 200
      }
      if (offline) return 409
      if (body.action === 'open') {
        if (!active?.url) return 409
        const job = active
        if (Date.now() - job.lastOpen < 1500) return 429
        job.lastOpen = Date.now()
        try {
          await open(job.url)
          job.openFailed = false
          return 200
        } catch {
          job.openFailed = true
          return 503
        }
      }
      if (active) return 409
      await remember()
      if (active) return 409
      retries = 0
      void begin(false)
      return 200
    },
  }
}
