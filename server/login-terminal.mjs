import childProcess from 'node:child_process'
import { join } from 'node:path'
import { isatty } from 'node:tty'

export function loginTarget(platform = process.platform, isTerminal = isatty) {
  if (platform === 'win32') return 'window'
  if (['darwin', 'linux'].includes(platform) && [0, 1, 2].every((fd) => isTerminal(fd))) return 'terminal'
  return null
}

// Only the provider adapter supplies argv. Never route login prompts through
// the HTTP server, redirected streams, or a shell.
let foreground
export function spawnLogin(target, [file, ...args], cwd) {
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
