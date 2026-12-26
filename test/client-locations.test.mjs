import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import childProcess from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnLogin } from '../server/login-terminal.mjs'
import {
  createClientInspector,
  inspectClient,
  locateClient,
  managedRoot,
} from '../server/client-locations.mjs'
import { invoke, probeOllama } from '../server/providers.mjs'

async function fixture(platform) {
  const files = new Set()
  const links = new Map()
  const windows = platform === 'win32'
  const env = { PATH: windows ? 'C:\\old;relative;\\root;C:local' : '/usr/bin:relative' }
  const registry = { user: '', system: '' }
  const inspect = createClientInspector({
    platform,
    home: windows ? 'C:\\Users\\X' : '/Users/X',
    env,
    windowsInfo: async () => registry,
    resolveFile: async (path) => {
      const target = links.get(path)
      if (target instanceof Error) throw target
      return target ?? path
    },
    file: async (path) =>
      windows ? [...files].some((name) => name.toLowerCase() === path.toLowerCase()) : files.has(path),
  })
  return { files, env, registry, inspect, links }
}

test('managed and system commands can be selected explicitly without fallback on disappearance', async () => {
  const { inspect, files } = await fixture('darwin')
  const managed = '/Users/X/.concentus/clients/agy/agy'
  const system = '/usr/bin/agy'
  files.add(managed)
  files.add(system)
  const both = await inspect('agy', { details: true })
  assert.equal(both.cliSource, 'managed')
  assert.equal(both.cliAlternative, 'system')
  const choice = { source: 'system' }
  assert.deepEqual((await inspect('agy', { commandOnly: true, choice })).command, [system])
  files.delete(system)
  const missing = await inspect('agy', { details: true, choice })
  assert.equal(missing.command, undefined)
  assert.equal(missing.cliAlternative, 'managed')
})

test('a desktop link in PATH yields to the next CLI on disk', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-desktop-link-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const win = process.platform === 'win32'
  const alias = join(root, 'shortcuts')
  const bin = join(root, 'CLI')
  const gui = win
    ? join(root, 'Programs', 'Claude', 'claude.exe')
    : join(root, 'Applications', 'Claude.app', 'Contents', 'MacOS', 'Claude')
  const cli = join(bin, win ? 'claude.exe' : 'claude')
  await mkdir(dirname(gui), { recursive: true })
  await mkdir(bin)
  await writeFile(gui, 'desktop', { mode: 0o700 })
  await writeFile(cli, 'cli', { mode: 0o700 })
  try {
    if (win) await symlink(dirname(gui), alias, 'junction')
    else {
      await mkdir(alias)
      await symlink(gui, join(alias, 'claude'))
    }
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('This account cannot create links')
    throw error
  }
  const inspect = createClientInspector({
    platform: win ? 'win32' : 'darwin',
    home: root,
    env: { LOCALAPPDATA: root, PATH: [alias, bin].join(win ? ';' : ':') },
    windowsInfo: async () => ({}),
  })
  assert.deepEqual(await inspect('claude'), { desktopInstalled: true, cliInstalled: true, command: [cli] })
})

test('Finder skips desktop shortcuts and keeps valid CLI aliases and embedded tools', async () => {
  const { files, env, inspect, links } = await fixture('darwin')
  env.PATH = '/usr/local/bin'
  for (const [id, name, path] of [
    ['codex', 'Codex', 'codex'],
    ['agy', 'Antigravity', 'bin/agy'],
  ]) {
    const shortcut = '/usr/local/bin/' + id
    const app = '/Applications/' + name + '.app/Contents'
    const gui = app + '/MacOS/' + name
    const cli = app + '/Resources/' + path
    files.add(gui)
    files.add(shortcut)
    links.set(shortcut, gui)
    assert.deepEqual(await inspect(id), { desktopInstalled: true, cliInstalled: false, command: undefined })
    files.add(cli)
    assert.deepEqual((await inspect(id)).command, [cli])
    links.set(shortcut, cli)
    assert.deepEqual((await inspect(id)).command, [shortcut])
  }
})

test('Windows distinguishes a Store desktop link from a working CLI execution alias', async () => {
  const { files, env, registry, inspect, links } = await fixture('win32')
  const apps = 'C:\\Users\\X\\AppData\\Local\\Microsoft\\WindowsApps'
  const alias = apps + '\\codex.exe'
  registry.codex = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3'
  env.PATH = apps
  const desktop = registry.codex + '\\app\\Codex.exe'
  const cli = registry.codex + '\\app\\resources\\codex.exe'
  for (const file of [alias, desktop, cli]) files.add(file)
  links.set(alias, desktop)
  assert.deepEqual((await inspect('codex')).command, [cli])
  links.set(alias, cli)
  assert.deepEqual((await inspect('codex')).command, [alias])
  links.set(alias, Error('App execution alias has no resolvable target'))
  assert.deepEqual((await inspect('codex')).command, [alias])
})

test('Windows Claude desktop execution aliases never shadow the native CLI', async () => {
  const { files, env, inspect, links } = await fixture('win32')
  const apps = 'C:\\Users\\X\\AppData\\Local\\Microsoft\\WindowsApps'
  const alias = apps + '\\claude.exe'
  const cli = 'C:\\Users\\X\\.local\\bin\\claude.exe'
  env.PATH = apps
  files.add(alias)
  files.add(cli)
  for (const target of [alias, Error('Opaque Store alias')]) {
    links.set(alias, target)
    assert.deepEqual((await inspect('claude')).command, [cli])
    assert.deepEqual((await inspect('claude', { commandOnly: true })).command, [cli])
  }
  files.delete(cli)
  assert.equal((await inspect('claude')).cliInstalled, false)
})

test('Windows recognizes Claude Desktop MSIX and Squirrel paths, including linked targets', async () => {
  for (const dir of [
    'C:\\Program Files\\WindowsApps\\Claude_1.2.0.0_x64__pzs8sxrjxfjjc\\app',
    'C:\\Users\\X\\AppData\\Local\\AnthropicClaude',
    'C:\\Users\\X\\AppData\\Local\\AnthropicClaude\\app-1.2.3',
  ]) {
    const { files, env, inspect, links } = await fixture('win32')
    const gui = dir + '\\Claude.exe'
    const alias = 'C:\\old\\claude.exe'
    files.add(gui)
    files.add(alias)
    links.set(alias, gui)
    for (const path of ['C:\\old', dir]) {
      env.PATH = path
      assert.deepEqual(await inspect('claude'), {
        desktopInstalled: true,
        cliInstalled: false,
        command: undefined,
      })
    }
  }
})

test('Windows keeps a resolved Claude CLI alias and gives a managed CLI first priority', async () => {
  const { files, env, inspect, links } = await fixture('win32')
  env.PATH = 'C:\\Users\\X\\AppData\\Local\\Microsoft\\WindowsApps'
  const alias = env.PATH + '\\claude.exe'
  const cli = 'D:\\Tools\\ClaudeCode\\claude.exe'
  const managed = 'C:\\Users\\X\\.concentus\\clients\\claude\\claude.exe'
  files.add(cli)
  files.add(alias)
  links.set(alias, cli)
  assert.deepEqual((await inspect('claude')).command, [alias])
  files.add(managed)
  assert.deepEqual((await inspect('claude')).command, [managed])
})

test('Windows detects a standalone Claude desktop install outside PATH without hiding the managed CLI', async () => {
  const { files, inspect } = await fixture('win32')
  const managed = 'C:\\Users\\X\\.concentus\\clients\\claude\\claude.exe'
  files.add('C:\\Users\\X\\AppData\\Local\\AnthropicClaude\\Claude.exe')
  files.add(managed)
  assert.deepEqual(await inspect('claude'), {
    desktopInstalled: true,
    cliInstalled: true,
    command: [managed],
  })
})

test('Windows skips a managed GUI link and still checks a CLI installed beside the desktop app', async () => {
  const { files, env, inspect, links } = await fixture('win32')
  const dir = 'C:\\Users\\X\\AppData\\Local\\Programs\\Claude'
  const gui = dir + '\\Claude.exe'
  const shortcut = 'C:\\Users\\X\\.concentus\\clients\\claude\\claude.exe'
  env.PATH = dir
  files.add(gui)
  files.add(shortcut)
  links.set(shortcut, gui)
  assert.deepEqual(await inspect('claude'), {
    desktopInstalled: true,
    cliInstalled: false,
    command: undefined,
  })
  const cli = dir + '\\node_modules\\@anthropic-ai\\claude-code\\cli.js'
  files.add(dir + '\\claude.cmd')
  files.add(cli)
  assert.deepEqual((await inspect('claude')).command, [process.execPath, cli])
})

test('a Windows desktop installation is visible without ever executing it as a command', async () => {
  const { inspect, files, env } = await fixture('win32')
  const root = 'C:\\Users\\X\\AppData\\Local\\Programs'
  files.add(root + '\\antigravity\\Antigravity.exe')
  files.add(root + '\\antigravity\\resources\\bin\\agy-desktop-helper.exe')
  files.add(root + '\\Claude\\claude.exe')
  env.PATH = root + '\\Claude;' + env.PATH
  for (const id of ['agy', 'claude'])
    assert.deepEqual(await inspect(id), { desktopInstalled: true, cliInstalled: false, command: undefined })
  const agy = 'C:\\Users\\X\\AppData\\Local\\agy\\bin\\agy.exe'
  files.add(agy)
  assert.deepEqual(await inspect('agy'), { desktopInstalled: true, cliInstalled: true, command: [agy] })
  files.delete(agy)
  assert.equal((await inspect('agy')).cliInstalled, false)
})

test('Windows user and machine paths refresh after launch, expand anchored paths, reject relative roots and wrappers', async () => {
  const { inspect, files, registry } = await fixture('win32')
  for (const path of [
    'relative\\agy.exe',
    '\\root\\agy.exe',
    'C:local\\agy.exe',
    'C:\\old\\agy.cmd',
    'C:\\old\\agy.bat',
    'C:\\old\\agy.ps1',
    'C:\\old\\agy-desktop-helper.exe',
  ])
    files.add(path)
  assert.equal((await inspect('agy')).command, undefined)
  const user = 'C:\\Users\\X\\AppData\\Local\\New Tools\\agy.exe',
    machine = 'D:\\Programs\\agy.exe'
  files.add(machine)
  files.add(user)
  registry.system = 'D:\\Programs'
  assert.deepEqual((await inspect('agy')).command, [machine])
  registry.user = '"%localappdata%\\New Tools"'
  assert.deepEqual((await inspect('agy')).command, [user])
  registry.user = ''
  assert.deepEqual((await inspect('agy')).command, [machine])
  for (const id of ['constructor', '__proto__', '../agy', 'agy login', ['agy']])
    assert.equal((await inspect(id)).command, undefined)
})

test('Windows AppX and vendor defaults keep the GUI separate from bundled CLIs', async () => {
  const { inspect, registry, files, env } = await fixture('win32')
  registry.codex = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex'
  env.PATH = registry.codex + '\\app'
  const codex = registry.codex + '\\app\\resources\\codex.exe'
  files.add(codex)
  files.add(registry.codex + '\\app\\Codex.exe')
  assert.deepEqual(await inspect('codex'), { command: [codex], desktopInstalled: true, cliInstalled: true })
  const base = 'C:\\Users\\X\\AppData\\Local\\Programs\\Ollama\\'
  files.add(base + 'ollama app.exe')
  files.add(base + 'ollama.exe')
  assert.deepEqual(await inspect('ollama'), {
    command: [base + 'ollama.exe'],
    desktopInstalled: true,
    cliInstalled: true,
  })
})

test('managed npm invocation uses this Node and offline Ollama retains its installation flag', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'concentus-client-home-'))
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const saved = process.env[key]
  process.env[key] = home
  t.after(async () => {
    if (saved === undefined) delete process.env[key]
    else process.env[key] = saved
    await rm(home, { recursive: true, force: true })
  })
  assert.equal(managedRoot(), join(home, '.concentus', 'clients'))
  const script = join(managedRoot(), 'gemini', 'node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js')
  await mkdir(dirname(script), { recursive: true })
  await writeFile(script, 'console.log(JSON.stringify({response:"fixture only"}))')
  assert.deepEqual(await locateClient('gemini'), [process.execPath, script])
  const { cliIdentity } = await inspectClient('gemini')
  assert.ok(cliIdentity)
  const task = { provider: 'gemini', prompt: 'offline fixture', cliIdentity, language: 'en' }
  assert.equal(await invoke(task), 'fixture only')
  await writeFile(script, 'console.log(JSON.stringify({response:"in-place replacement"}))')
  await assert.rejects(invoke(task), /client changed/i)
  const fresh = await inspectClient('gemini')
  assert.notEqual(fresh.cliIdentity, cliIdentity)
  assert.equal(await invoke({ ...task, cliIdentity: fresh.cliIdentity }), 'in-place replacement')
  const ollama = join(managedRoot(), 'ollama', process.platform === 'win32' ? 'ollama.exe' : 'ollama')
  await mkdir(dirname(ollama), { recursive: true })
  await writeFile(ollama, '', { mode: 0o700 })
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline')
  })
  const service = await probeOllama()
  assert.equal(service.status, 'missing')
  assert.equal(service.cliInstalled, true)
  assert.ok(!JSON.stringify(service).includes('concentus-client-home-'))
})

test('managed binaries and only known npm entries win over PATH and never go through shell shims', async () => {
  const { inspect, files } = await fixture('win32')
  const root = 'C:\\Users\\X\\.concentus\\clients\\'
  for (const id of ['agy', 'ollama', 'claude']) {
    const path = root + id + '\\' + id + '.exe'
    files.add('C:\\old\\' + id + '.exe')
    files.add(path)
    assert.deepEqual((await inspect(id)).command, [path])
    files.delete(path)
  }
  for (const [id, entry] of Object.entries({
    codex: '@openai/codex/bin/codex.js',
    gemini: '@google/gemini-cli/dist/index.js',
    qwencli: '@qwen-code/qwen-code/cli.js',
    claude: '@anthropic-ai/claude-code/cli.js',
  })) {
    const path = root + id + '\\node_modules\\' + entry.replaceAll('/', '\\')
    files.add(path)
    assert.deepEqual((await inspect(id)).command, [process.execPath, path])
  }
})

test('new npm layouts include Gemini bundles, Qwen CLI entries and Claude native binaries', async () => {
  const { inspect, files } = await fixture('win32')
  for (const [id, entry] of Object.entries({
    gemini: '@google/gemini-cli/bundle/gemini.js',
    qwencli: '@qwen-code/qwen-code/cli-entry.js',
    claude: '@anthropic-ai/claude-code/bin/claude.exe',
  })) {
    const path = 'C:\\Users\\X\\.concentus\\clients\\' + id + '\\node_modules\\' + entry.replaceAll('/', '\\')
    files.add(path)
    assert.deepEqual((await inspect(id)).command, id === 'claude' ? [path] : [process.execPath, path])
  }
})

test('macOS Finder searches both Applications folders and supports Homebrew and npm without a login shell', async () => {
  const { inspect, files } = await fixture('darwin')
  const codex = '/Applications/Codex.app/Contents/Resources/codex'
  files.add(codex)
  files.add('/Applications/Codex.app/Contents/MacOS/Codex')
  files.add('/Users/X/Applications/Antigravity.app/Contents/MacOS/Antigravity')
  files.add('/opt/homebrew/bin/agy')
  const gemini = '/Users/X/.npm-global/lib/node_modules/@google/gemini-cli/dist/index.js'
  files.add(gemini)
  files.add('/Users/X/.npm-global/bin/gemini')
  assert.deepEqual(await inspect('codex'), { command: [codex], desktopInstalled: true, cliInstalled: true })
  assert.deepEqual(await inspect('agy'), {
    command: ['/opt/homebrew/bin/agy'],
    desktopInstalled: true,
    cliInstalled: true,
  })
  assert.deepEqual((await inspect('gemini')).command, [process.execPath, gemini])
})

test('Finder npm login permits only the current Node executable, exact entry and fixed login arguments', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'concentus-login-npm-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  t.mock.method(childProcess, 'spawn', () => new EventEmitter())
  const entry = "/Users/With space '$(echo bad)/node_modules/@openai/codex/bin/codex.js"
  for (const argv of [
    ['/bin/node', entry, 'login'],
    [process.execPath, entry, 'login; exit'],
    [process.execPath, '../' + entry, 'login'],
    [process.execPath, entry + 'x', 'login'],
    [process.execPath, '/tmp/../' + entry, 'login'],
    [process.execPath, '/tmp/\n' + entry, 'login'],
  ])
    assert.throws(() => spawnLogin('mac-window', argv, cwd), /无效/)
  const child = spawnLogin('mac-window', [process.execPath, entry, 'login'], cwd)
  const script = await readFile(join(cwd, 'SignIn.command'), 'utf8')
  assert.ok(!script.includes(entry))
  assert.match(script, /"\$client" "\$entry" login/)
  assert.equal((await readFile(join(cwd, 'paths'), 'utf8')).split('\n')[2], entry)
  child.emit('close', 1)
})
