import childProcess from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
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
  const script = `#!/bin/sh
set -eu
cd -P "\${0%/*}"
base="$PWD"
trap 'cd /; /bin/rm -f "$base/paths" "$base/SignIn.command"; /bin/rmdir "$base" 2>/dev/null || :' EXIT
{ IFS= read -r client; IFS= read -r runtime; ${npm ? 'IFS= read -r entry;' : ''} } < ./paths
export PATH="$PATH:$runtime"
"$client"${npm ? ' "$entry"' : ''} ${allowed.join(' ')}
`
  // The caller owns a new private directory. Keep it nonempty until the
  // actual login ends, even though /usr/bin/open returns much earlier.
  const lines = [file, dirname(process.execPath)]
  if (npm) lines.push(entry)
  writeFileSync(paths, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  const cleanup = () => {
    for (const path of [launcher, paths]) {
      try {
        rmSync(path, { force: true })
      } catch {}
    }
  }
  try {
    writeFileSync(launcher, script, { flag: 'wx', mode: 0o700 })
    const child = childProcess.spawn(
      '/usr/bin/open',
      ['-a', '/System/Applications/Utilities/Terminal.app', launcher],
      {
        cwd,
        shell: false,
        stdio: 'ignore',
      },
    )
    child.once('close', (code) => {
      if (code !== 0) cleanup()
    })
    return child
  } catch (error) {
    cleanup()
    throw error
  }
}

// Only the provider adapter supplies argv. Never route login prompts through
// the HTTP server or its redirected streams.
let foreground
export function spawnLogin(target, [file, ...args], cwd) {
  if (target === 'mac-window') return macLogin(file, args, cwd)
  if (target === 'window') {
    const conhost = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe')
    return childProcess.spawn(conhost, ['--', file, ...args], {
      cwd,
      detached: true,
      shell: false,
      stdio: 'ignore',
      windowsHide: false,
    })
  }
  if (target !== 'terminal' || foreground) throw Error('没有空闲的交互终端。')
  const child = childProcess.spawn(file, args, { cwd, shell: false, stdio: 'inherit' })
  foreground = child
  child.once('close', () => {
    foreground = undefined
  })
  return child
}
