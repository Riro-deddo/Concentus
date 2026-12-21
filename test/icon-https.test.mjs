import assert from 'node:assert/strict'
import dns from 'node:dns'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { isIP } from 'node:net'
import { PassThrough, Readable } from 'node:stream'
import test from 'node:test'
import { readPublic } from '../server/icon-https.mjs'

const site = 'https://brand.example.org:443/logo.png?v=2'
const publicIPs = ['93.184.216.34', '2606:4700:4700::1111']

// Exercise the lookup supplied to TLS without opening sockets or using real DNS.
function fixture(t) {
  const f = {
    ips: publicIPs,
    all: true,
    headers: {},
    status: 200,
    chunks: [Buffer.from('logo')],
    connected: [],
  }
  f.dns = t.mock.method(dns, 'lookup', (host, options, callback) => {
    callback(
      null,
      f.ips.map((address) => ({ address, family: isIP(address) })),
    )
  })
  f.get = t.mock.method(https, 'get', (url, options, deliver) => {
    const req = new EventEmitter()
    queueMicrotask(() =>
      options.lookup(url.hostname, { all: f.all }, (error, result, family) => {
        if (error) return req.emit('error', error)
        f.connected.push({ url, options, result, family })
        const res = f.stream ?? Readable.from(f.chunks)
        f.response = Object.assign(res, { statusCode: f.status, headers: f.headers })
        if (f.status === 101) return req.emit('upgrade', {}, res)
        options.signal.addEventListener('abort', () => res.destroy(options.signal.reason), { once: true })
        deliver(res)
      }),
    )
    return req
  })
  return f
}

test('HTTPS preserves the public host and pins all validated IPs without cookies or access tokens', async (t) => {
  const f = fixture(t)
  f.headers = { 'content-type': 'Image/PNG; charset=binary', 'content-length': '4' }
  const result = await readPublic(new URL(site), { accept: 'image/*', limit: 4 })
  assert.deepEqual(result, { bytes: Buffer.from('logo'), type: 'image/png' })
  assert.equal(f.dns.mock.callCount(), 1)
  assert.deepEqual(f.dns.mock.calls[0].arguments.slice(0, 2), ['brand.example.org.', { all: true }])
  const call = f.connected[0]
  assert.equal(call.url.href, new URL(site).href)
  assert.equal(call.options.servername, 'brand.example.org')
  assert.equal(call.options.rejectUnauthorized, true)
  assert.equal(call.options.agent, false)
  assert.deepEqual(call.options.headers, { Accept: 'image/*', 'Accept-Encoding': 'identity' })
  assert.deepEqual(
    call.result.map((ip) => ip.address),
    publicIPs,
  )
  f.all = false
  f.ips = [publicIPs[1]]
  await readPublic(site)
  assert.equal(f.connected[1].result, publicIPs[1])
  assert.equal(f.connected[1].family, 6)
})

test('rejects credentials, private domains, IP literals, custom ports and invalid limits before DNS', async (t) => {
  const f = fixture(t)
  for (const url of [
    'http://brand.example.org',
    'file:///logo',
    'https://brand.example.org:8443',
    'https://a:b@brand.example.org',
    'https://localhost',
    'https://logo.local',
    'https://a.internal',
    'https://host..example.org',
    'https://127.1',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]',
    'https://8.8.8.8',
  ])
    await assert.rejects(readPublic(url))
  for (const limit of [0, -1, NaN, Infinity, 1.2]) await assert.rejects(readPublic(site, { limit }))
  await assert.rejects(readPublic(site, { signal: AbortSignal.abort() }))
  assert.equal(f.get.mock.callCount(), 0)
  assert.equal(f.dns.mock.callCount(), 0)
})

test('an empty or mixed answer containing any special IPv4 or IPv6 blocks the entire site', async (t) => {
  const f = fixture(t)
  f.ips = []
  await assert.rejects(readPublic(site))
  for (const address of [
    '0.0.0.0',
    '10.1.2.3',
    '100.95.0.7',
    '127.1.2.3',
    '168.63.129.16',
    '169.254.169.254',
    '172.31.0.1',
    '192.0.2.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::ffff:127.0.0.1',
    '64:ff9b::a00:1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001::1',
    '2001:db8::1',
    '2002::1',
    '3fff::1',
  ]) {
    f.ips = [...publicIPs, address]
    await assert.rejects(readPublic(site), /公网地址/, address)
  }
  assert.equal(f.connected.length, 0)
})

test('blocks redirects, upgrades, compression, partial bodies and both declared and streamed oversize', async (t) => {
  const f = fixture(t)
  for (const [status, headers] of [
    [302, { location: 'https://other.example.org' }],
    [101, {}],
    [206, {}],
    [200, { 'content-encoding': 'gzip' }],
    [200, { 'transfer-encoding': 'gzip, chunked' }],
    [200, { 'content-length': 'wrong' }],
    [200, { 'content-length': '6' }],
    [200, { 'content-length': '5' }],
  ]) {
    f.status = status
    f.headers = headers
    const before = f.get.mock.callCount()
    await assert.rejects(readPublic(site, { limit: 5 }))
    assert.equal(f.get.mock.callCount(), before + 1)
    assert.ok(f.response.destroyed)
  }
  f.headers = { 'content-encoding': 'identity' }
  f.chunks = [Buffer.alloc(3), Buffer.alloc(3)]
  await assert.rejects(readPublic(site, { limit: 5 }), /大小限制/)
  assert.ok(f.response.destroyed)
})

test('the caller can abort a pending HTTPS download while the response is streaming', async (t) => {
  const f = fixture(t)
  f.stream = new PassThrough()
  const controller = new AbortController()
  const pending = readPublic(site, { signal: controller.signal })
  await new Promise((resolve) => setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(f.stream.destroyed)
})

test('native HTTPS cancels a stalled name lookup at the download deadline', async (t) => {
  const controller = new AbortController()
  const started = Promise.withResolvers()
  t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  t.mock.method(dns, 'lookup', (host, options) => started.resolve({ host, options }))
  const pending = readPublic(site)
  assert.deepEqual(await started.promise, { host: 'brand.example.org.', options: { all: true } })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
