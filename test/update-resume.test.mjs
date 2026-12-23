// Also runs against the bundled updater and Node runtime on Windows and both
// Mac architectures. The only network traffic is a real loopback download.
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createUpdates } from '../server/desktop-updates.mjs'
import { feed, project, signingBytes, targets } from '../server/update-manifest.mjs'

const version = '1.0.1'
const release = 'https://github.com/' + project + '/releases/'
// Keep the suffix larger than fetch's read-ahead buffer so the client can
// observe the entire prefix without waiting for the server to close.
const cut = 256 * 1024 + 17
const bytes = (name) => Buffer.from(name.repeat(32768))
const files = {}
for (const name of Object.values(targets)) {
  const data = bytes(name)
  files[name] = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
}
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const manifest = { schema: 1, project, version, notes: '', notesEn: '', files }
const signature = sign(null, signingBytes(manifest), privateKey).toString('base64')

async function waitFor(client, expected) {
  for (let i = 0; i < 1000; i++) {
    const state = client.snapshot()
    if (expected(state)) return
    if (state.phase === 'error') break
    await delay(10)
  }
  assert.fail('Unexpected download state ' + JSON.stringify(client.snapshot()))
}

for (const [target, name] of Object.entries(targets)) {
  test(target + ' resumes a broken HTTP connection with Range and verifies the complete file', async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'resume-'))
    const data = bytes(name)
    const sent = [],
      ranges = []
    let first
    const server = createServer((req, res) => {
      ranges.push(req.headers.range)
      if (ranges.length === 1) {
        first = res
        res.writeHead(200, { 'Content-Length': data.length, 'Accept-Ranges': 'bytes' })
        res.write(data.subarray(0, cut))
      } else if (req.headers.range === 'bytes=' + cut + '-') {
        res.writeHead(206, {
          'Content-Range': 'bytes ' + cut + '-' + (data.length - 1) + '/' + data.length,
          'Content-Length': data.length - cut,
        })
        res.end(data.subarray(cut))
      } else {
        res.writeHead(400).end()
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const cdn = 'https://release-assets.githubusercontent.com/' + name
    const client = createUpdates({
      target,
      current: '1.0.0',
      dataDir,
      key: publicKey,
      send: (item) => sent.push(item),
      retryDelays: [50, 100, 200],
      fetchImpl: async (url, options) => {
        if (url === release + 'latest/download/' + feed) return Response.json({ manifest, signature })
        if (url === release + 'download/v' + version + '/' + name) return Response.redirect(cdn)
        assert.equal(url, cdn)
        return fetch('http://127.0.0.1:' + server.address().port + '/' + name, options)
      },
    })
    t.after(async () => {
      client.close()
      server.close()
      server.closeAllConnections()
      await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
    })
    client.request({ action: 'check' })
    await waitFor(client, (s) => s.phase === 'available')
    client.request({ action: 'download', version })
    // Cut the connection only after the updater has persisted the prefix.
    await waitFor(client, (s) => s.received === cut)
    first.destroy()
    await waitFor(client, (s) => s.phase === 'ready')
    assert.deepEqual(ranges, [undefined, 'bytes=' + cut + '-'])
    assert.equal(client.snapshot().received, data.length)
    assert.equal(sent.length, 0)
    client.request({ action: 'install', version })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].version, version)
    assert.equal(sent[0].sha256, files[name].sha256)
    assert.equal(dirname(sent[0].path), join(dataDir, 'updates'))
    assert.equal(extname(sent[0].path), extname(name))
    assert.deepEqual(await readFile(sent[0].path), data)
  })
}
