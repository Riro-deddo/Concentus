import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { createUpdates } from './desktop-updates.mjs'
import { createRuntime } from './runtime.mjs'
import { createNetworkActivity } from './network-activity.mjs'

// The WebView profile keys local history by origin. Reserve a random loopback
// port on the first launch, then either reclaim this exact port or fail closed.
async function savedPort(file) {
  try {
    const text = (await readFile(file, 'utf8')).trim()
    if (!/^[1-9]\d{0,4}$/.test(text) || Number(text) > 65535) throw Error()
    return Number(text)
  } catch (error) {
    if (error.code === 'ENOENT') return 0
    throw error
  }
}

let runtime,
  closed = false
function shutdown() {
  if (closed) return
  closed = true
  process.stdin.destroy()
  runtime?.close()
  // Give cancelled tasks time to close their child processes or sessions.
  setTimeout(() => process.exit(process.exitCode ?? 0), 2500).unref()
}

// Closing the parent window (or losing its pipe) also stops this service.
process.stdin.once('end', shutdown)
process.stdin.once('close', shutdown)
process.stdin.once('error', shutdown)
process.stdout.once('error', shutdown)
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
process.stdin.resume()

async function launch() {
  const dataDir = process.env.CONCENTUS_DESKTOP_DATA
  const target = process.env.CONCENTUS_UPDATE_TARGET
  delete process.env.CONCENTUS_UPDATE_TARGET
  delete process.env.CONCENTUS_DESKTOP_DATA
  if (!dataDir || !isAbsolute(dataDir) || !existsSync(new URL('../dist/index.html', import.meta.url)))
    throw Error()
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const file = join(dataDir, 'service-port')
  const preferred = await savedPort(file)
  if (closed) return
  const secret = randomBytes(32).toString('hex')
  const webKit = process.platform === 'darwin' && process.env.CONCENTUS_MAC_APP === '1'
  let updates
  const activity = createNetworkActivity()
  if (target) {
    const { version: current } = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    )
    updates = createUpdates({
      activity,
      current,
      target,
      dataDir,
      offline: process.env.CONCENTUS_OFFLINE === '1',
      send: (payload) => process.stdout.write('UPDATE ' + JSON.stringify(payload) + '\n'),
    })
    createInterface({ input: process.stdin, terminal: false }).on('line', (line) => {
      if (line === 'UPDATE_CONFIRMED') updates.confirm()
      if (line.startsWith('UPDATE_STAGE ')) updates.stage(line.slice(13))
      if (line === 'UPDATE_FAILED') updates.installFailed()
      if (line === 'UPDATE_PAUSED') updates.installPaused()
    })
  }
  runtime = createRuntime({ dataDir, desktopSecret: secret, webKit, updates, activity })
  const { app } = runtime
  app.listen(preferred, '127.0.0.1')
  await once(app, 'listening')
  if (closed) return
  const { port } = app.address()
  if (!preferred) {
    // A simultaneous first launch must never replace the winning profile's port.
    try {
      await writeFile(file, String(port), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code === 'EEXIST') error.code = 'EADDRINUSE'
      throw error
    }
  }
  if (closed) return
  await runtime.start()
  if (!closed) process.stdout.write(JSON.stringify({ port, secret }) + '\n')
}

launch().catch((error) => {
  if (closed) return
  const busy = error.code === 'EADDRINUSE'
  process.exitCode = 1
  process.stdout.write(JSON.stringify({ error: busy ? 'PORT_IN_USE' : 'START_FAILED' }) + '\n')
  shutdown()
})
