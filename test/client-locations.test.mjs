import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import childProcess from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnLogin } from '../server/login-terminal.mjs'
import { createClientInspector, locateClient, managedRoot } from '../server/client-locations.mjs'
import { invoke, probeOllama } from '../server/providers.mjs'

async function fixture(platform) {
  const files = new Set()
  const windows = platform === 'win32'
  const env = { PATH: windows ? 'C:\\old;relative;\\root;C:local' : '/usr/bin:relative' }
  const registry = { user: '', system: '' }
  const inspect = createClientInspector({
    platform,
    home: windows ? 'C:\\Users\\X' : '/Users/X',
    env,
    windowsInfo: async () => registry,
    file: async (path) =>
      windows ? [...files].some((name) => name.toLowerCase() === path.toLowerCase()) : files.has(path),
  })
  return { files, env, registry, inspect }
}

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
  assert.equal(await invoke({ provider: 'gemini', prompt: 'offline fixture' }), 'fixture only')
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
