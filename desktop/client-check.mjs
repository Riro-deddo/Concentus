// Run the packaged service with a disposable user profile. Windows opens a
// short-lived fixture console, while macOS substitutes the Terminal boundary.
import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import fs, { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const windows = process.platform === 'win32'
const model = 'gemini-concentus-fixture'
const catalog = JSON.stringify({
  status: 'SUCCESS',
  command: { name: 'models', data: { models: [{ id: model, label: 'Fixture' }] } },
})

async function makeClient(bin, file) {
  if (windows) {
    const source = join(bin, 'Fixture.cs')
    await writeFile(
      source,
      `using System;
using System.IO;
using System.Runtime.InteropServices;
class Fixture {
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    static int SignIn(string marker) {
        if (Console.IsInputRedirected || Console.IsOutputRedirected || Console.IsErrorRedirected) return 3;
        for (int i = 0; i < 50 && !IsWindowVisible(GetConsoleWindow()); ++i)
            System.Threading.Thread.Sleep(10);
        if (!IsWindowVisible(GetConsoleWindow())) return 4;
        File.WriteAllText(marker, "fixture");
        return 0;
    }
    static int Main(string[] args) {
        var marker = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "signed-in");
        switch (String.Join(" ", args)) {
            case "auth login":
            case "login":
                if (!Console.IsInputRedirected) return SignIn(marker);
                Console.Error.WriteLine("Opening browser to sign in: https://example.invalid/private-session");
                System.Threading.Thread.Sleep(250);
                File.WriteAllText(marker, "browser");
                return 0;
            case "login status":
            case "auth status":
                if (Environment.GetEnvironmentVariable("CONCENTUS_TEST_AUTH") != "1") return 2;
                return File.Exists(marker) ? 0 : 1;
            case "login --status": return File.Exists(marker) ? 0 : 1;
            case "--output-format json models":
                if (!File.Exists(marker)) return 1;
                Console.WriteLine(${JSON.stringify(catalog)}); return 0;
            default: return 2;
        }
    }
}`,
    )
    const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    execFileSync(csc, ['/nologo', '/out:' + file, source], { windowsHide: true })
  } else {
    await writeFile(
      file,
      `#!/bin/sh
set -eu
cd -P "\${0%/*}"
case "$*" in
  login|'auth login')
    if [ "\${CONCENTUS_TEST_TERMINAL:-}" != 1 ]; then
      echo 'Opening browser to sign in: https://example.invalid/private-session' >&2
      sleep 0.25
      printf browser > signed-in
    else
      printf fixture > signed-in
    fi ;;
  'login --status')
    test -f signed-in || exit 1
    if [ -f smoke-refresh ]; then
      # A transient status error, once only, even if two scans overlap.
      if [ ! -d smoke-once ] && /bin/mkdir smoke-once 2>/dev/null; then
        echo 2 >> smoke-status
        exit 2
      fi
      echo 0 >> smoke-status
    fi ;;
  'login status'|'auth status') [ "\${CONCENTUS_TEST_AUTH:-}" = 1 ] || exit 2; test -f signed-in ;;
  '--output-format json models') test -f signed-in && printf '%s\\n' '${catalog}' ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o700 },
    )
  }
  // The offline native WebViews reuse this PATH. Do not probe real sign-ins.
  for (const name of ['codex', 'claude']) await copyFile(file, join(bin, name + (windows ? '.exe' : '')))
}

async function service(file) {
  // Even with an isolated PATH, registry entries and /Applications can point
  // to real tools. Limit file probes in this child to its own staged trees.
  const bin = dirname(file)
  const roots = [bin, process.cwd()].map((dir) => dir + sep)
  const stat = fs.stat
  fs.stat = async (path, ...args) => {
    if (typeof path === 'string' && !roots.some((root) => resolve(path).startsWith(root)))
      throw Object.assign(Error('Outside test profile'), { code: 'ENOENT' })
    return stat(path, ...args)
  }
  const original = childProcess.spawn
  childProcess.spawn = (command, args, options) => {
    if (windows && command.toLowerCase().endsWith('\\conhost.exe')) {
      assert.deepEqual(args, ['--', file, 'login'])
      return original(command, args, options)
    }
    if (!windows && command === '/usr/bin/open') {
      const launcher = join(options.cwd, 'SignIn.command')
      assert.deepEqual(args, ['-a', '/System/Applications/Utilities/Terminal.app', launcher])
      assert.equal(readFileSync(join(options.cwd, 'paths'), 'utf8').split('\n')[0], file)
      return original('/bin/sh', [launcher], {
        ...options,
        env: { ...process.env, CONCENTUS_TEST_TERMINAL: '1' },
      })
    }
    assert.equal(dirname(command), bin, 'unexpected external CLI')
    return original(command, args, options)
  }
  syncBuiltinESMExports()
  await import(pathToFileURL(resolve('server/desktop.mjs')))
}

async function check(app, bin, file) {
  await mkdir(bin)
  const home = join(bin, 'home')
  const dataDir = join(home, 'data')
  const marker = join(bin, 'signed-in')
  const pending = file + (windows ? '.pending.exe' : '.pending')
  await mkdir(dataDir, { recursive: true })
  await makeClient(bin, pending)
  // Offline mode hides account models. Disable external catalog fetches
  // while allowing local CLI model discovery for the fixture.
  await writeFile(
    join(dataDir, 'catalog-v1.json'),
    JSON.stringify({ schema: 1, auto: false, accounts: true, icons: false }),
  )
  const system = process.env.SystemRoot
  const child = spawn(process.execPath, [import.meta.filename, '--service', bin], {
    cwd: app,
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    env: {
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TMPDIR: home,
      TEMP: home,
      TMP: home,
      PATH: windows ? bin + ';' + join(system, 'System32') : bin + ':/usr/bin:/bin',
      ...(windows ? { SystemRoot: system } : { CONCENTUS_MAC_APP: '1' }),
      CONCENTUS_DESKTOP_DATA: dataDir,
      CONCENTUS_TEST_AUTH: '1',
    },
  })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  const timeout = AbortSignal.timeout(60000)
  const stop = () => child.kill()
  timeout.addEventListener('abort', stop, { once: true })
  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      closed.then(() => {
        throw Error('Packaged client stopped before startup')
      }),
    ])
    const { port, secret } = JSON.parse(line)
    assert.ok(port && secret)
    const origin = 'http://127.0.0.1:' + port
    const headers = {
      'x-concentus-desktop': secret,
      'x-local-client': '1',
      'content-type': 'application/json',
      origin,
    }
    if (!windows) {
      const response = await fetch(origin, { headers, signal: timeout })
      assert.ok(response.ok)
      headers.cookie = response.headers.get('set-cookie').split(';')[0]
      delete headers['x-concentus-desktop']
      await response.body.cancel()
    }
    async function api(route, body) {
      const response = await fetch(origin + '/api/' + route, {
        headers,
        signal: timeout,
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      assert.equal(response.status, 200, route)
      return response.json()
    }
    let revision
    async function status(expected, desktopInstalled, models = []) {
      const data = await api('clients/refresh', { accounts: true })
      assert.ok(data.desktop && data.canLogin)
      assert.notEqual(data.revision, revision, 'client change not reflected in revision')
      revision = data.revision
      const row = data.clients.find((client) => client.id === 'agy')
      assert.equal(row.status, expected)
      assert.equal(row.cliInstalled, expected !== 'missing')
      assert.equal(row.desktopInstalled, desktopInstalled)
      assert.deepEqual(row.verifiedModels ?? [], models)
      assert.equal(await readFile(join(dataDir, 'service-port'), 'utf8'), String(port))
    }
    await status('missing', false)
    // A desktop application alone must not grant CLI access.
    const desktop = windows
      ? join(home, 'Programs', 'Antigravity', 'Antigravity.exe')
      : join(home, 'Applications', 'Antigravity.app', 'Contents', 'MacOS', 'Antigravity')
    await mkdir(dirname(desktop), { recursive: true })
    await writeFile(desktop, '', { mode: 0o700 })
    await status('missing', true)
    await rename(pending, file)
    await status('login', true)
    assert.equal((await api('login', { provider: 'agy' })).ok, true)
    for (let i = 0; i < 100; i++) {
      if ((await readFile(marker, 'utf8').catch(() => '')) === 'fixture') break
      await delay(50)
    }
    assert.equal(await readFile(marker, 'utf8'), 'fixture')
    await status('ready', true, [model])
    await rm(marker)
    await status('login', true)
    console.log(
      'Packaged service verified desktop-only detection, hot CLI login, model discovery and sign-out.',
    )
    for (const provider of ['claude', 'codex', 'agy']) {
      const start = await api('browser-login', { provider, action: 'start' })
      assert.deepEqual(start, { ok: true })
      let row
      for (let i = 0; i < 100; i++) {
        const data = await api('clients')
        assert.ok(!JSON.stringify(data).includes('private-session'))
        row = data.clients.find((c) => c.id === provider)
        if (row?.status === 'ready' && row.browserLogin === 'available') break
        await delay(50)
      }
      assert.equal(row?.status, 'ready', provider)
      assert.equal(row.browserLogin, 'available')
      assert.equal(await readFile(marker, 'utf8'), 'browser')
      await rm(marker)
      await api('clients/refresh', { accounts: false })
      console.log('Packaged browser sign-in, status verification and sign-out passed for ' + provider)
    }
    // Run through the packaged loopback service in the same isolated profile.
    // Revoke discovery before configuring a disposable synthetic account.
    await api('catalog', { action: 'settings', auto: false, accounts: false, icons: false })
    const before = await api('privacy-check', { probe: true })
    const provider = 'deepseek'
    const apiKey = 'fixture-only-privacy-3310'
    const { client } = await api('connect', { provider, apiKey, model: 'deepseek-chat' })
    assert.match(client.apiStatus.accountLabel, /^[a-f0-9]{6}$/)
    const probe = await api('privacy-check', { probe: true })
    assert.ok(probe.needed && probe.routeStamp && before.routeStamp !== probe.routeStamp)
    const checked = await api('privacy-check', { fields: ['ordinary task', apiKey] })
    assert.deepEqual(checked.blocked, [false, true])
    assert.equal(checked.routeStamp, probe.routeStamp)
    const activity = await api('network-activity')
    assert.ok(Array.isArray(activity.rows))
    for (const key of ['accounts', 'icons', 'auto']) assert.equal(activity.policy[key], false)
    assert.ok(!JSON.stringify([checked, client, activity]).includes(apiKey))
    assert.ok(!JSON.stringify(activity).includes(client.apiStatus.accountLabel))
    await api('disconnect', { provider })
    assert.notEqual((await api('privacy-check', { probe: true })).routeStamp, probe.routeStamp)
    console.log(
      'Packaged service verified background pause, activity privacy and credential review invalidation.',
    )
  } finally {
    lines.close()
    child.stdin.end()
    await closed
    timeout.removeEventListener('abort', stop)
  }
}

const [app, folder] = process.argv.slice(2)
assert.ok(folder && (windows || process.platform === 'darwin'))
const bin = resolve(folder)
const file = join(bin, windows ? 'agy.exe' : 'agy')
if (app === '--service') await service(file)
else await check(resolve(app), bin, file)
