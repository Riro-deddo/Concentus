import childProcess from 'node:child_process'
import { closeSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { isatty } from 'node:tty'
import { npmLoginProgram } from './client-locations.mjs'

export function loginTarget(
  platform = process.platform,
  isTerminal = isatty,
  macApp = process.env.CONCENTUS_MAC_APP === '1',
) {
  if (platform === 'win32') return 'window'
  if (['darwin', 'linux'].includes(platform) && [0, 1, 2].every((fd) => isTerminal(fd))) return 'terminal'
  if (platform === 'darwin' && macApp) return 'mac-window'
  return null
}

// Finder has no TTY. Let the system Terminal handle the entire interactive
// session. Only fixed arguments can enter the script. Paths are data, even
// when an installation directory contains spaces, quotes or shell syntax.
const macLogins = new Map([
  ['codex', ['login']],
  ['agy', ['login']],
  ['claude', ['auth', 'login']],
  ['gemini', []],
  ['qwen', []],
])

// Terminal launches the script independently of /usr/bin/open. Keep its small
// status file open so even a fast exit and unlink leaves a readable exit code.
const macStarts = new WeakMap()
async function checkMacStart(fd, cleanup) {
  const buffer = Buffer.alloc(4)
  let running = 0
  try {
    for (let i = 0; i < 65; i++) {
      const state = buffer.toString('ascii', 0, readSync(fd, buffer, 0, buffer.length, 0))
      if (state === '0' || (state === 'run' && ++running > 15)) return
      if (state && state !== 'run') throw Error('Terminal')
      await pause(100)
    }
    cleanup()
    throw Error('Terminal')
  } finally {
    closeSync(fd)
  }
}

function macLogin(file, args, cwd) {
  const npm = file === process.execPath
  const entry = npm ? args[0] : undefined
  const allowed = macLogins.get(npm ? npmLoginProgram(entry) : posix.basename(file))
  if (npm) args = args.slice(1)
  if (
    !allowed ||
    (!npm && !posix.isAbsolute(file)) ||
    /[\r\n\0]/.test(file + process.execPath) ||
    args.length !== allowed.length ||
    args.some((arg, i) => arg !== allowed[i])
  )
    throw Error('无效的登录命令。')
  const launcher = join(cwd, 'SignIn.command')
  const paths = join(cwd, 'paths')
  const status = join(cwd, 'status')
  const script = `#!/bin/sh
set -eu
cd -P "\${0%/*}"
base="$PWD"
trap 'printf "%s" "$?" > "$base/status"; cd /; /bin/rm -f "$base/paths" "$base/SignIn.command" "$base/status"; /bin/rmdir "$base" 2>/dev/null || :' EXIT
{ IFS= read -r client; IFS= read -r runtime; ${npm ? 'IFS= read -r entry;' : ''} } < ./paths
export PATH="$PATH:$runtime"
printf run > ./status
"$client"${npm ? ' "$entry"' : ''} ${allowed.join(' ')}
`
  // The caller owns a new private directory. Keep it nonempty until the
  // actual login ends, even though /usr/bin/open returns much earlier.
  const lines = [file, dirname(process.execPath)]
  if (npm) lines.push(entry)
  writeFileSync(paths, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  const cleanup = () => {
    for (const path of [launcher, paths, status]) {
      try {
        rmSync(path, { force: true })
      } catch {}
    }
  }
  let fd
  try {
    writeFileSync(launcher, script, { flag: 'wx', mode: 0o700 })
    fd = openSync(status, 'wx+', 0o600)
    const child = childProcess.spawn(
      '/usr/bin/open',
      ['-a', '/System/Applications/Utilities/Terminal.app', launcher],
      {
        cwd,
        shell: false,
        stdio: 'ignore',
      },
    )
    macStarts.set(child, () => checkMacStart(fd, cleanup))
    child.once('close', (code) => {
      if (code !== 0) {
        closeSync(fd)
        cleanup()
      }
    })
    return child
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    cleanup()
    throw error
  }
}

// A successful spawn only means the OS accepted the launcher. Catch an
// immediate failure without waiting for the user to finish signing in.
export function waitForLoginStart(target, child) {
  return new Promise((resolve, reject) => {
    if (target === 'mac-window') {
      // /usr/bin/open exits when Terminal accepts the request.
      child.once('error', reject)
      child.once('close', (code) => {
        const check = macStarts.get(child)
        if (code !== 0 || !check) reject(Error('Terminal'))
        else resolve(check())
      })
      return
    }
    let timer
    function finish(code, signal) {
      clearTimeout(timer)
      child.off('spawn', started)
      child.off('exit', finish)
      child.off('close', finish)
      // A client can hand off to a browser and exit successfully right away.
      if (code === 0 && !signal) resolve()
      else reject(Error('Terminal'))
    }
    function started() {
      timer = setTimeout(() => finish(child.exitCode ?? 0, child.signalCode), 1500)
    }
    child.once('error', () => finish(1))
    child.once('spawn', started)
    child.once('exit', finish)
    child.once('close', finish)
  })
}

// Only the provider adapter supplies argv. Never route login prompts through
// the HTTP server or its redirected streams.
let foreground
export function spawnLogin(target, [file, ...args], cwd) {
  if (target === 'mac-window') return macLogin(file, args, cwd)
  if (target === 'window') {
    const conhost = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe')
    // A NUL stdin lets conhost exit 0 without launching the requested CLI.
    // Keep a live handle for conhost only. The CLI gets the visible console's
    // own input and output, never the server's streams.
    const child = childProcess.spawn(conhost, ['--', file, ...args], {
      cwd,
      detached: true,
      shell: false,
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: false,
    })
    child.stdin?.unref()
    return child
  }
  if (target !== 'terminal' || foreground) throw Error('没有空闲的交互终端。')
  const child = childProcess.spawn(file, args, { cwd, shell: false, stdio: 'inherit' })
  foreground = child
  child.once('close', () => {
    foreground = undefined
  })
  return child
}
