// Native release gate. Use the unpacked app's own Node and server code, a throwaway
// home and real vendor packages. Never authorize an account or download a model.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, delimiter } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const asset = (name) => import(pathToFileURL(resolve(process.argv[2] || '.', 'server', name)).href)
const all = process.env.CONCENTUS_CHECK_CLIENTS === 'all'
const ids = all ? ['agy', 'codex', 'claude', 'gemini', 'qwencli', 'ollama'] : ['agy']
const win = process.platform === 'win32'
const home = await mkdtemp(join(tmpdir(), 'Concentus clients '))
const bind = '127.0.0.1'
let server, setup
try {
  const dirs = {
    LOCALAPPDATA: join(home, 'Local'),
    APPDATA: join(home, 'Roaming'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    CODEX_HOME: join(home, '.codex'),
    OLLAMA_MODELS: join(home, 'models'),
  }
  for (const dir of Object.values(dirs)) await mkdir(dir)
  const paths = [
    dirname(process.execPath),
    // Gemini uses /usr/sbin/sysctl on Intel Macs to detect translation.
    ...(win ? [join(process.env.SystemRoot, 'System32')] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin']),
  ]
  for (const key of Object.keys(process.env)) {
    if (
      !/^(SystemRoot|WINDIR|TMP|TEMP|TMPDIR|COMSPEC|PATHEXT|LANG|LC_ALL|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|ProgramData|USERNAME|USER|PROCESSOR_ARCHITECTURE)$/i.test(
        key,
      )
    )
      delete process.env[key]
  }
  Object.assign(process.env, dirs, {
    HOME: home,
    USERPROFILE: home,
    PATH: paths.join(delimiter),
    NO_COLOR: '1',
    CI: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
  })
  assert.equal(homedir(), home)
  const { createApp } = await asset('http.mjs')
  const { createClientSetup, packagePlan } = await asset('client-setup.mjs')
  const { managedRoot, locateClient } = await asset('client-locations.mjs')
  const { probeClients, probeOllama } = await asset('providers.mjs')
  assert.equal(managedRoot(), join(home, '.concentus', 'clients'))
  if (all) {
    const port = createServer().listen(11434, bind)
    await once(port, 'listening')
    await new Promise((done) => port.close(done))
  }
  setup = createClientSetup()
  // Exclude globally installed tools on the host. Only the managed copy can satisfy this check.
  let current, verified
  async function discover() {
    const id = current
    if (!id) return []
    if (verified?.id === id) return [verified]
    const entry = join(managedRoot(), id, packagePlan(id).entry)
    const cmd = await locateClient(id)
    if (cmd?.at(-1) !== entry) return [{ id, models: [], cliInstalled: false, status: 'missing' }]
    if (id === 'ollama') return [await probeOllama()]
    return [{ id, models: [], cliInstalled: true, status: 'installed' }]
  }
  server = createApp({ discover }, undefined, { setup })
  server.listen(0, bind)
  await once(server, 'listening')
  const base = 'http://' + bind + ':' + server.address().port
  const headers = { Origin: base, 'Content-Type': 'application/json', 'X-Local-Client': '1' }
  const read = async () => (await (await fetch(base + '/api/clients', { headers })).json()).clients[0]
  for (const id of ids) {
    current = id
    const row = await read()
    assert.equal(row.setupAction, 'install')
    console.log('Checking official ' + id + ' installation, ' + row.setupBytes + ' bytes')
    const res = await fetch(base + '/api/clients/setup', {
      headers,
      method: 'POST',
      body: JSON.stringify({ provider: id, action: 'install' }),
    })
    assert.equal(res.status, 200)
    const until = Date.now() + 15 * 60_000
    while (setup.busy() && Date.now() < until) await pause(250)
    verified = await read()
    const info = verified.setupInfo
    if (info)
      console.log(
        'Component diagnostics ' +
          JSON.stringify({
            client: id,
            status: verified.setupStatus,
            error: verified.setupError,
            operation: info.id,
            version: info.version,
            phase: info.stage,
            received: info.received,
            attempts: info.attempts,
            retries: info.retries,
            waitSeconds: info.waitSeconds,
            elapsedMs: info.elapsedMs,
            issue: info.issue,
          }),
      )
    assert.equal(
      verified.setupStatus,
      'complete',
      id + ' installation: ' + (verified.setupError ?? verified.setupStatus),
    )
    assert.ok(verified.cliInstalled)
    assert.equal(info?.received, packagePlan(id).bytes, id + ' incorrect downloaded size')
    assert.ok(info.attempts.length > 0, id + ' missing transfer evidence')
    const [exe, ...args] = await locateClient(id)
    assert.equal(args.at(-1) ?? exe, join(managedRoot(), id, packagePlan(id).entry))
    const { stdout, stderr } = await promisify(execFile)(exe, [...args, '--version'], {
      cwd: home,
      timeout: 45000,
      windowsHide: true,
    })
    const version = (stdout + ' ' + stderr).match(/\d+\.\d+\.\d+/)?.[0]
    assert.ok(version, id + ' returned no version')
    if (id === 'agy') assert.equal(version, packagePlan(id).version, 'unexpected Antigravity version')
    if (id === 'qwencli') {
      // Check the actual protected loopback endpoint without requesting a
      // device code, opening a browser or sending a model prompt.
      const { launchQwen } = await asset('qwen-login.mjs')
      const daemon = await launchQwen(AbortSignal.timeout(60000))
      try {
        let info
        for (let i = 0; i < 60; i++) {
          info = await daemon.request('/auth/subscription')
          if (!info.starting) break
          await pause(250)
        }
        assert.equal(info.enabled, true)
        assert.equal(info.signedIn, false)
        console.log('Qwen Code protected subscription endpoint verified in an unsigned-in profile')
      } finally {
        await daemon.close()
      }
    }
    if (id === 'ollama') assert.equal(verified.status, 'installed')
    console.log(id + ' ' + version + ' installed and executable in the same session')
  }
  if (all) {
    // All five lookups have been verified to be inside this disposable profile.
    for (const c of await probeClients(false)) {
      assert.ok(
        c.cliInstalled && ['login', 'installed'].includes(c.status),
        c.id + ' must not claim an authorized account: ' + c.status,
      )
      console.log(c.id + ' official CLI sign-in state: ' + c.status)
    }
  }
} finally {
  server?.emit('shutdown')
  server?.closeAllConnections()
  server?.close()
  await setup?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 6 })
}
