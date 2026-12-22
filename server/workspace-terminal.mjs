import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { snapshotFiles, WorkspaceFileError } from './workspace-files.mjs'

const maxOutput = 64 * 1024
const flags = process.allowedNodeEnvironmentFlags
const permission = flags.has('--permission') ? '--permission' : '--experimental-permission'
const isolation = flags.has('--test-isolation')
  ? '--test-isolation=none'
  : '--experimental-test-isolation=none'

// Only run code explicitly chosen by the user. Node permissions limit accidental
// local access but are not an OS sandbox and may still permit network traffic.
export async function runTerminal(root, request, signal) {
  const { kind, path, paths = [], confirm, language } = request ?? {}
  if (confirm !== true || !['check', 'run', 'test'].includes(kind)) {
    throw new WorkspaceFileError('请确认要执行的 Node 命令。', 'Confirm the Node command to run.')
  }
  // Never pass a wildcard permission or let the test runner expand a file glob.
  if (
    typeof path !== 'string' ||
    !/\.[cm]?js$/i.test(path) ||
    /[*?,]/.test(root) ||
    !Array.isArray(paths) ||
    paths.length > 32 ||
    [path, ...paths].some(
      (p) => typeof p !== 'string' || /[*,?\[\]{}]/.test(p) || !/\.(?:[cm]?js|json)$/i.test(p),
    )
  ) {
    throw new WorkspaceFileError(
      '请选择 JavaScript 文件，依赖仅支持 JavaScript 或 JSON 文件。',
      'Select a JavaScript file and only JavaScript or JSON dependencies.',
    )
  }
  signal?.throwIfAborted()
  const files = await snapshotFiles(root, [...new Set([path, ...paths])])
  if (files.some((file) => file.content === null)) {
    throw new WorkspaceFileError('文件已不存在，请刷新目录。', 'File no longer exists. Refresh the folder.')
  }
  const entry = './' + path
  const action = kind === 'check' ? ['--check'] : kind === 'test' ? ['--test'] : []
  const command = ['node', ...action, /\s/.test(entry) ? JSON.stringify(entry) : entry].join(' ')
  const args = [
    permission,
    '--no-addons',
    '--no-global-search-paths',
    '--max-old-space-size=128',
    ...(flags.has('--disable-sigusr1') ? ['--disable-sigusr1'] : []),
    ...files.map((file) => '--allow-fs-read=' + join(root, file.path)),
    ...action,
    // The default test runner forks a child per file. Keep child process access disabled.
    ...(kind === 'test' ? [isolation, '--test-reporter=spec'] : []),
    '--',
    entry,
  ]
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const failure = new WorkspaceFileError('无法启动 Node 命令。', 'Could not start the Node command.')
    let child
    try {
      child = spawn(process.execPath, args, {
        cwd: root,
        shell: false,
        windowsHide: true,
        env: { NO_COLOR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      return reject(failure)
    }
    const output = []
    let size = 0
    let stopped
    function stop(reason) {
      if (stopped) return
      stopped = reason
      child.stdout.destroy()
      child.stderr.destroy()
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    const abort = () => stop(signal.reason)
    const timeout = language === 'en' ? 'Timed out after 15s.' : '运行超时，已在 15 秒后停止。'
    const timer = setTimeout(() => stop(timeout), 15000)
    signal?.addEventListener('abort', abort, { once: true })
    child.on('error', () => stop(failure))
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.setEncoding('utf8')
      pipe.on('error', () => stop(failure))
      pipe.on('data', (chunk) => {
        if (stopped) return
        output.push(chunk)
        size += Buffer.byteLength(chunk)
        if (size > maxOutput)
          stop(language === 'en' ? 'Output exceeded 64 KiB.' : '输出超过 64 KiB，已停止。')
      })
    }
    child.once('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) return reject(signal.reason)
      if (stopped === failure) return reject(failure)
      let text = output.join('')
      if (stopped) {
        // Leave space for the reason and drop any unfinished UTF-8 character.
        const suffix = '\n' + stopped
        const bytes = Buffer.from(text).subarray(0, maxOutput - Buffer.byteLength(suffix))
        text = new TextDecoder().decode(bytes, { stream: true }) + suffix
      }
      resolve({ command, output: text, exitCode: stopped ? null : code })
    })
  })
}
