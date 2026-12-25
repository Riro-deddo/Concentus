import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { snapshotFiles, WorkspaceFileError } from './workspace-files.mjs'

const maxOutput = 64 * 1024
const flags = process.allowedNodeEnvironmentFlags
const permission = flags.has('--permission') ? '--permission' : '--experimental-permission'

// Even root-level --test entries can trigger directory scans on Node 22.
// Give the built-in runner one literal entry without granting access to
// unselected siblings. This script is fixed:
// only argv contains the reviewed path, never evaluated source from a request.
const singleTest = `
const { run } = require('node:test')
const { spec } = require('node:test/reporters')
const { relative, sep } = require('node:path')
const { createHash } = require('node:crypto')
const tests = run({ files: [process.argv[1]], isolation: 'none' })
tests.on('test:fail', () => { process.exitCode = 1 })
// Reporter output can contain arbitrary test text and varies between Node
// releases. Keep the runner's structured summary on a separate channel.
let fileOnly = false
const names = []
const files = new Set()
const parents = []
tests.on('test:start', ({ name, nesting }) => { parents[nesting] = name })
const fileTest = ({ name, nesting, file, details, skip, todo }) => {
  if (nesting === 0 && name === process.argv[1]) fileOnly = true
  if (details?.type === 'suite' || skip || todo) return
  const source = file ? relative(process.cwd(), file).split(sep).join('/') : ''
  if (source) files.add(source)
  // Count repeated names separately. Ignore line numbers and temporary roots.
  const id = JSON.stringify([source, ...parents.slice(0, nesting), name])
  names.push(createHash('sha256').update(id).digest('hex'))
}
tests.on('test:pass',fileTest)
tests.on('test:fail',fileTest)
tests.on('test:summary', ({ counts }) => process.send({ ...counts, fileOnly, names, files: [...files] }))
tests.compose(spec).pipe(process.stdout)
`

function testCounts(message) {
  const fields = ['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo']
  if (!fields.every((key) => Number.isSafeInteger(message?.[key]) && message[key] >= 0)) return
  const { tests, passed, failed, cancelled, skipped, todo } = message
  if (tests === passed + failed + cancelled + skipped + todo)
    return {
      tests,
      passed,
      failed,
      cancelled,
      skipped,
      todo,
      ...(message.fileOnly && tests === 1 && { fileOnly: true }),
    }
}

// Never pass a wildcard permission or let the test runner expand a file glob.
export function terminalPath(path, dependency = false) {
  return (
    typeof path === 'string' &&
    !/[*,?\[\]{}]/.test(path) &&
    (dependency ? /\.(?:[cm]?js|json)$/i : /\.[cm]?js$/i).test(path)
  )
}

export function terminalCommand(kind, path) {
  const entry = './' + path
  const action = kind === 'check' ? ['--check'] : kind === 'test' ? ['--test'] : []
  return {
    entry,
    action,
    command: ['node', ...action, /\s/.test(entry) ? JSON.stringify(entry) : entry].join(' '),
  }
}

// Only run code explicitly chosen by the user. Node permissions limit accidental
// local access but are not an OS sandbox and may still permit network traffic.
export async function runTerminal(root, request, signal, evidence) {
  const { kind, path, paths = [], confirm, language } = request ?? {}
  if (confirm !== true || !['check', 'run', 'test'].includes(kind)) {
    throw new WorkspaceFileError('请确认要执行的 Node 命令。', 'Confirm the Node command to run.')
  }
  if (
    !terminalPath(path) ||
    /[*?,]/.test(root) ||
    !Array.isArray(paths) ||
    paths.length > 32 ||
    paths.some((p) => !terminalPath(p, true))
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
  const { entry, action, command } = terminalCommand(kind, path)
  const args = [
    permission,
    '--no-addons',
    '--no-global-search-paths',
    '--max-old-space-size=128',
    ...(flags.has('--disable-sigusr1') ? ['--disable-sigusr1'] : []),
    ...files.map((file) => '--allow-fs-read=' + join(root, file.path)),
    // The default test runner forks a child per file. Keep child process access disabled.
    ...(kind === 'test' ? ['--eval', singleTest] : action),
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
        stdio: ['ignore', 'pipe', 'pipe', ...(kind === 'test' ? ['ipc'] : [])],
      })
    } catch {
      return reject(failure)
    }
    const output = []
    let counts
    let received = false
    if (kind === 'test')
      child.on('message', (message) => {
        counts = received ? undefined : testCounts(message)
        if (
          counts &&
          evidence &&
          Array.isArray(message.names) &&
          Array.isArray(message.files) &&
          message.names.length === counts.passed + counts.failed + counts.cancelled
        ) {
          evidence.names = message.names
          evidence.files = message.files
        }
        received = true
      })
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
      resolve({
        command,
        output: text,
        exitCode: stopped ? null : code,
        ...(counts && { counts }),
        ...(stopped && { reason: stopped === timeout ? 'timeout' : 'output' }),
      })
    })
  })
}
