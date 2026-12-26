import { execFile } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { access, constants, realpath, stat, lstat } from 'node:fs/promises'
import { clientDirectory, installedVersion, readChoice } from './client-selection.mjs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
// Only an opaque, process-local identity may leave the CLI adapter. Include
// both the launched alias and the resolved program so retargeting is visible.
const identityKey = randomBytes(32)
const windowsRoot = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const windowsOptions = { timeout: 3000, maxBuffer: 256 * 1024, windowsHide: true, shell: false }
const powershell = join(windowsRoot, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const programs = {
  codex: 'codex',
  agy: 'agy',
  claude: 'claude',
  gemini: 'gemini',
  qwencli: 'qwen',
  ollama: 'ollama',
}
const desktopNames = {
  codex: 'Codex',
  agy: 'Antigravity',
  claude: 'Claude',
  gemini: 'Gemini',
  qwencli: 'Qwen',
  ollama: 'Ollama',
}
export const npmEntries = {
  codex: ['@openai/codex/bin/codex.js'],
  gemini: ['@google/gemini-cli/bundle/gemini.js', '@google/gemini-cli/dist/index.js'],
  qwencli: ['@qwen-code/qwen-code/cli-entry.js', '@qwen-code/qwen-code/cli.js'],
  claude: ['@anthropic-ai/claude-code/bin/claude.exe', '@anthropic-ai/claude-code/cli.js'],
}

export function managedRoot() {
  return join(homedir(), '.concentus', 'clients')
}

// macOS Terminal may only launch the same fixed JS entry points as discovery.
export function npmLoginProgram(entry) {
  if (
    typeof entry !== 'string' ||
    !posix.isAbsolute(entry) ||
    posix.normalize(entry) !== entry ||
    /[\r\n\0]/.test(entry)
  )
    return
  for (const [id, paths] of Object.entries(npmEntries)) {
    if (paths.some((p) => p.endsWith('.js') && entry.endsWith('/node_modules/' + p))) return programs[id]
  }
}

async function usableFile(path, mode = constants.X_OK) {
  try {
    const info = await stat(path, { bigint: true })
    if (!info.isFile()) return false
    await access(path, mode)
    return [info.dev, info.ino, info.mtimeNs, info.size].join(':')
  } catch {
    return false
  }
}

// The host's own process environment is a snapshot from launch. Query the
// current PATH values without loading shell profiles or altering process.env.
async function registryPath(key, scope) {
  try {
    const { stdout } = await execute(
      join(windowsRoot, 'reg.exe'),
      ['query', key, '/v', 'Path'],
      windowsOptions,
    )
    // reg.exe writes in the active code page. Ask for UTF-8 explicitly
    // when the user's directory contains characters it could not encode.
    if (/[\uFFFD?]/.test(stdout)) {
      const query =
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path','" +
        scope +
        "')"
      const utf8 = await execute(
        powershell,
        ['-NoProfile', '-NonInteractive', '-Command', query],
        windowsOptions,
      )
      return utf8.stdout.trim()
    }
    return /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.+)$/im.exec(stdout)?.[1] ?? ''
  } catch {
    return ''
  }
}
let readingPaths
function readWindowsInfo() {
  return (readingPaths ??= Promise.all([
    registryPath('HKCU\\Environment', 'User'),
    registryPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'Machine'),
  ])
    .then(([user, system]) => ({ user, system }))
    .finally(() => {
      readingPaths = undefined
    }))
}
async function codexAppX() {
  const query =
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-AppxPackage OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation'
  const result = await execute(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', query],
    windowsOptions,
  ).catch(() => null)
  return result?.stdout.trim()
}

// Every scan builds fresh candidates. Fixtures inject virtual files on other
// operating systems. Command paths stay in this module and the CLI adapter.
export function createClientInspector({
  platform = process.platform,
  home = homedir(),
  env = process.env,
  file = usableFile,
  resolveFile = file === usableFile ? realpath : undefined,
  windowsInfo = readWindowsInfo,
} = {}) {
  const windows = platform === 'win32',
    mac = platform === 'darwin'
  const path = windows ? win32 : posix
  const absolute = (value) =>
    typeof value === 'string' &&
    !/[\r\n\0\uFFFD]/.test(value) &&
    (windows ? /^[a-z]:[\\/]/i.test(value) : path.isAbsolute(value))
  const under = (dir, ...parts) => (absolute(dir) ? path.join(dir, ...parts) : undefined)
  const unique = (values) => [...new Set(values.filter(absolute).map((v) => path.normalize(v)))]
  const managed = under(home, '.concentus', 'clients')

  return async function inspect(id, { commandOnly = false, details = false, choice = {} } = {}) {
    const empty = { desktopInstalled: false, cliInstalled: false, command: undefined }
    if (typeof id !== 'string' || !Object.hasOwn(programs, id)) return empty
    const exe = programs[id] + (windows ? '.exe' : '')
    const name = desktopNames[id]
    const local = under(home, 'AppData', 'Local')
    const locals = unique([env.LOCALAPPDATA, local])
    const roaming = under(home, 'AppData', 'Roaming')
    const vars = {
      userprofile: home,
      localappdata: locals[0],
      appdata: env.APPDATA || roaming,
      programfiles: env.ProgramFiles,
      systemroot: env.SystemRoot,
    }
    const directories = (value) =>
      (value ?? '').split(path.delimiter).map((part) => {
        const raw = part.trim().replace(/^"|"$/g, '')
        if (!windows) return raw
        const expanded = raw.replace(/%([^%]+)%/g, (token, key) => vars[key.toLowerCase()] ?? token)
        if (!expanded.includes('%')) return expanded
      })
    const apps = mac
      ? unique(['/Applications', under(home, 'Applications')]).map((dir) =>
          under(dir, name + '.app', 'Contents'),
        )
      : []
    const roots = windows
      ? unique([
          ...locals.flatMap((l) => [l, under(l, 'Programs')]),
          env.ProgramFiles,
          env['ProgramFiles(x86)'],
        ])
      : []
    const desktops = windows
      ? roots.flatMap((dir) => [under(dir, name, id === 'ollama' ? 'ollama app.exe' : name + '.exe')])
      : apps.map((dir) => under(dir, 'MacOS', name))
    const windowsClaude = windows && id === 'claude'
    if (windowsClaude) desktops.push(...locals.map((dir) => under(dir, 'AnthropicClaude', 'Claude.exe')))
    const isDesktop = (p) =>
      desktops.some((d) => d.toLowerCase() === p.toLowerCase()) ||
      (windows && /\\WindowsApps\\OpenAI\.Codex[^\\]*\\app\\codex\.exe$/i.test(p)) ||
      (mac && /\.app\/Contents\/MacOS\//i.test(p))
    const claudeDesktop = (p) =>
      /\\(?:WindowsApps\\Claude_[^\\]+\\app|AnthropicClaude(?:\\app-[^\\]+)?)\\claude\.exe$/i.test(p)
    let linkedDesktop = false
    const targets = new Map()
    async function cliFile(candidate, mode) {
      if (isDesktop(candidate)) return false
      const identity = await file(candidate, mode)
      if (!identity) return false
      // Resolve only existing candidates, including links in parent directories.
      // Keep the original argv so npm and multicall CLI aliases retain their name.
      let target = candidate
      try {
        if (resolveFile) target = await resolveFile(candidate)
      } catch {
        // Store execution aliases can be usable without a readable target.
        if (!windows || !/\\Microsoft\\WindowsApps\\(?:[^\\]+\\)?[^\\]+\.exe$/i.test(candidate)) return false
      }
      if (windowsClaude) {
        if (claudeDesktop(candidate) || claudeDesktop(target)) {
          linkedDesktop = true
          return false
        }
        // Claude Desktop claims this execution alias ahead of ~/.local/bin.
        // Only trust it as a CLI if it resolves to a distinct, non-desktop path.
        if (/\\Microsoft\\WindowsApps\\(?:Claude_[^\\]+\\)?claude\.exe$/i.test(target)) return false
      }
      if (isDesktop(target)) return false
      targets.set(candidate, [target, identity])
      return true
    }
    async function npm(modules) {
      if (!modules) return
      for (const suffix of npmEntries[id] ?? []) {
        const entry = under(modules, suffix)
        if (suffix.endsWith('.exe')) {
          if (windows && (await cliFile(entry))) return [entry]
        } else if (await cliFile(entry, constants.R_OK)) return [process.execPath, entry]
      }
    }
    async function find(dirs) {
      for (const dir of unique(dirs)) {
        const executable = under(dir, exe)
        if (mac && path.basename(dir) === 'bin' && npmEntries[id]) {
          const entry = await npm(under(dir, '..', 'lib', 'node_modules'))
          if (entry) return entry
        }
        if (await cliFile(executable)) return [executable]
        if (windows && npmEntries[id] && (await file(under(dir, programs[id] + '.cmd'), constants.R_OK))) {
          const entry = await npm(under(dir, 'node_modules'))
          if (entry) return entry
        }
      }
    }

    const managedPath = under(managed, clientDirectory(id, choice.copy))
    const direct = under(managedPath, exe)
    const bundled =
      direct && ['agy', 'ollama', 'claude'].includes(id) && (await cliFile(direct))
        ? [direct]
        : await npm(under(managedPath, 'node_modules'))
    let command = details || choice.source === 'system' ? undefined : bundled
    command ??= await find(directories(env.PATH ?? env.Path))
    if (windows && (!command || (id === 'codex' && !commandOnly))) {
      const { user, system, codex } = await windowsInfo()
      command ??= await find([...directories(user), ...directories(system)])
      if (id === 'codex') {
        const root = codex ?? (windowsInfo === readWindowsInfo ? await codexAppX() : undefined)
        if (absolute(root)) {
          desktops.push(under(root, 'app', 'Codex.exe'))
          command ??= await find([under(root, 'app', 'resources')])
        }
      }
    }
    const fallback = [
      under(home, '.local', 'bin'),
      under(home, '.volta', 'bin'),
      under(home, '.npm-global', 'bin'),
      under(home, '.bun', 'bin'),
    ]
    if (windows) {
      if (id === 'agy') fallback.push(...locals.map((l) => under(l, 'agy', 'bin')))
      fallback.push(...roots.map((r) => under(r, name, 'bin')))
      if (id === 'ollama') fallback.push(...roots.map((r) => under(r, name)))
      if (id === 'codex') fallback.push(...roots.map((r) => under(r, name, 'resources')))
      fallback.push(under(env.APPDATA, 'npm'), under(roaming, 'npm'), env.NPM_CONFIG_PREFIX)
    } else {
      fallback.push('/opt/homebrew/bin', '/usr/local/bin', under(env.NPM_CONFIG_PREFIX, 'bin'))
      if (mac) for (const app of apps) fallback.push(under(app, 'Resources', 'bin'), under(app, 'Resources'))
    }
    command ??= await find(fallback)
    const system = command
    const source = choice.source ?? (bundled ? 'managed' : 'system')
    command = source === 'managed' ? bundled : source === 'system' ? system : undefined
    const desktopInstalled =
      !commandOnly &&
      (linkedDesktop || (await Promise.all(unique(desktops).map((p) => file(p)))).some(Boolean))
    const result = { desktopInstalled, cliInstalled: !!command, command }
    if (command && (details || commandOnly))
      result.cliIdentity = createHmac('sha256', identityKey)
        .update(JSON.stringify([id, source, command, targets.get(command.at(-1))]))
        .digest('hex')
    if (details) {
      if (command) {
        result.cliSource = source
        const version = await installedVersion(id, command, source === 'managed' ? managedPath : undefined)
        if (version) result.cliVersion = version
      }
      if (source !== 'managed' && bundled) result.cliAlternative = 'managed'
      else if (source !== 'system' && system) result.cliAlternative = 'system'
      if (
        managedPath &&
        (choice.copy ||
          bundled ||
          (await lstat(managedPath)
            .then((s) => s.isDirectory() && !s.isSymbolicLink())
            .catch(() => false)))
      )
        result.cliRepairable = true
    }
    return result
  }
}

export async function inspectClient(id) {
  return createClientInspector()(id, { details: true, choice: await readChoice(managedRoot(), id) })
}
export async function locateClient(id, expectedIdentity) {
  const found = await createClientInspector()(id, {
    commandOnly: true,
    choice: await readChoice(managedRoot(), id),
  })
  if (expectedIdentity && expectedIdentity !== found.cliIdentity) return
  return found.command
}
