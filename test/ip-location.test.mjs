import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import tls from 'node:tls'
import { apiFetch, fetchProxyLocation } from '../server/api-transport.mjs'
import { createConnections } from '../server/connections.mjs'
import { createApp } from '../server/http.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }

const provider = 'anthropic'
const plain = {
  enabled: true,
  type: 'http',
  host: 'proxy.invalid',
  port: 8080,
  auth: false,
  autoRefresh: false,
}
const secure = { ...plain, type: 'https', auth: true, username: 'login-marker', password: 'password-marker' }
const location = { ip: '203.0.113.5', countryCode: 'BR', country: 'Brazil', region: 'São Paulo', city: 'Itu' }
const geo = {
  ip: location.ip,
  country_code: 'BR',
  country: location.country,
  region: location.region,
  city: location.city,
  organization_name: 'discard-marker',
  latitude: 'discard-marker',
  longitude: 'discard-marker',
}

function setup(t, overrides = {}) {
  const unexpected = t.mock.fn(() => assert.fail('Unexpected direct or provider request'))
  const lookup = t.mock.fn(overrides.locationTransport ?? (async () => Response.json(geo)))
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: unexpected,
    transport: unexpected,
    ...overrides,
    locationTransport: lookup,
  })
  t.after(async () => {
    await clients.clear()
    assert.equal(unexpected.mock.callCount(), 0)
  })
  const read = (id = provider) => clients.apiSettings(id).settings
  const act = (action, extra = {}, id = provider) =>
    clients.configureApi(id, { action, revision: read(id).revision, ...extra })
  const save = (settings = plain, id) => act('save', { settings }, id)
  return { clients, lookup, read, act, save }
}

test('each provider checks only its own saved proxy on request, even before sign-in', async (t) => {
  const { clients, lookup, save, act } = setup(t, { testTransport: async () => {} })
  const ids = Object.keys(cloud)
  for (const id of ids) {
    await save({ ...plain, host: id + '.invalid' }, id)
    await act('test', { settings: plain }, id)
  }
  await clients.discover()
  await clients.refreshModels()
  assert.equal(lookup.mock.callCount(), 0)
  for (const [index, id] of ids.entries()) {
    const before = clients.apiSettings(id)
    assert.deepEqual(await act('location', {}, id), { location })
    const args = lookup.mock.calls[index].arguments
    assert.equal(args.length, 2)
    assert.deepEqual(args[0], { type: 'http', host: id + '.invalid', port: 8080, auth: false })
    assert.ok(args[1] instanceof AbortSignal)
    assert.deepEqual(clients.apiSettings(id), before)
  }
  assert.equal(lookup.mock.callCount(), ids.length)
})

test('disabled, untrusted, paused, offline or stale requests never start a lookup', async (t) => {
  const { clients, lookup, save, act, read } = setup(t)
  const old = read().revision
  await assert.rejects(act('location'), { code: 'locationProxy' })
  await save()
  await assert.rejects(act('location', { revision: old }), { code: 'stale' })
  for (const extra of [
    { settings: secure },
    { settings: null },
    { url: 'https://other.invalid' },
    { prompt: 'x' },
  ])
    await assert.rejects(act('location', extra), { code: 'invalid' })
  await assert.rejects(clients.configureApi('codex', { action: 'location' }), { code: 'invalid' })
  await act('pause')
  await assert.rejects(act('location'), { code: 'paused' })
  await act('resume')
  await save({ ...plain, enabled: false })
  await assert.rejects(act('location'), { code: 'locationProxy' })
  assert.equal(lookup.mock.callCount(), 0)
  const offline = setup(t, { offline: true })
  await offline.save()
  await assert.rejects(offline.act('location'), { code: 'offline' })
  assert.equal(offline.lookup.mock.callCount(), 0)
})

test('an exit address is never persisted and lost proxy credentials or corrupt settings fail closed', async (t) => {
  const networkDir = await mkdtemp(join(tmpdir(), 'concentus-ip-'))
  const file = join(networkDir, provider + '.json')
  t.after(async () => {
    await unlink(file)
    await rmdir(networkDir)
  })
  const original = setup(t, { networkDir })
  await original.save(secure)
  const before = await readFile(file, 'utf8')
  assert.deepEqual(await original.act('location'), { location })
  assert.equal(await readFile(file, 'utf8'), before)
  assert.doesNotMatch(before, /203\.0\.113|Itu|Brazil|marker/)
  const restarted = setup(t, { networkDir })
  await assert.rejects(restarted.act('location'), { code: 'credentials' })
  assert.equal(restarted.lookup.mock.callCount(), 0)
  await writeFile(file, '{')
  const corrupt = setup(t, { networkDir })
  await assert.rejects(corrupt.act('location'), { code: 'corrupt' })
  assert.equal(corrupt.lookup.mock.callCount(), 0)
})

test('invalid, overlong and failed responses never affect model credentials or billing state', async (t) => {
  let reply
  const { clients, save, act } = setup(t, { locationTransport: () => reply })
  await clients.connect({ provider, apiKey: 'key-marker' })
  await save()
  const before = clients.apiSettings(provider)
  const invalid = async (response, code = 'locationInvalid') => {
    reply = response
    await assert.rejects(act('location'), (error) => {
      assert.equal(error.code, code)
      assert.doesNotMatch(error.message, /marker|proxy\.invalid|203\.0\.113/)
      return true
    })
    assert.deepEqual(clients.apiSettings(provider), before)
  }
  for (const ip of [null, 123, '256.0.0.1', '127.0.0.1', '::1', 'fe80::5%2', '::ffff:10.1.2.3'])
    await invalid(Response.json({ ip }))
  for (const patch of [
    { city: '<script>' },
    { region: 'a'.repeat(101) },
    { country: {} },
    { country_code: 'USA' },
  ])
    await invalid(Response.json({ ...geo, ...patch }))
  await invalid(new Response(JSON.stringify(geo)))
  await invalid(new Response('{', { headers: { 'content-type': 'application/json' } }))
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(Buffer.alloc(4096))
    },
    cancel() {
      cancelled = true
    },
  })
  await invalid(new Response(stream, { headers: { 'content-type': 'application/json' } }))
  assert.ok(cancelled)
  for (const status of [401, 402, 403, 503])
    await invalid(new Response('marker', { status }), 'locationUnavailable')
  await invalid(new Response('marker', { status: 429 }), 'locationLimit')
  await invalid(Response.redirect('https://redirect.invalid'), 'locationRedirect')
  reply = Response.json({ ip: '2001:db8::5', region: null, city: 'Unknown' })
  assert.deepEqual(await act('location'), {
    location: { ip: '2001:db8::5', country: '', countryCode: '', region: '', city: '' },
  })
})

test('route or policy edits, client cancellation and timeout discard late results without retry', async (t) => {
  let release, stop, timer
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 12_000)
    timer = new AbortController()
    return timer.signal
  })
  const { clients, lookup, read, act, save } = setup(t, {
    locationTransport: async (_proxy, signal) => {
      stop = signal
      release = Promise.withResolvers()
      await release.promise
      return Response.json(geo)
    },
  })
  await save()
  const client = new AbortController()
  const cancel = [
    () => save({ ...plain, maxCalls: 2 }),
    () => save(secure),
    () => client.abort(),
    () => timer.abort(),
  ]
  for (const [i, action] of cancel.entries()) {
    const input = { action: 'location', revision: read().revision }
    const result = clients.configureApi(provider, input, false, i === 2 ? client.signal : undefined)
    await assert.rejects(act('location'), { code: 'locationBusy' })
    await action()
    assert.ok(stop.aborted)
    release.resolve()
    await assert.rejects(result, { code: i === 3 ? 'locationTimeout' : 'stale' })
  }
  assert.equal(lookup.mock.callCount(), cancel.length)
})

test('only the fixed GeoJS GET travels inside CONNECT, with proxy credentials confined to HTTPS CONNECT', async (t) => {
  const tunnels = [],
    requests = [],
    handshakes = []
  const socket = () => Object.assign(new EventEmitter(), { destroy() {} })
  let tunnelStatus = 200,
    status = 200
  function request(target, options) {
    const req = new EventEmitter()
    req.end = (body) => {
      if (!options) {
        const peer = socket()
        tunnels.push({ ...target, peer, body })
        req.emit('connect', { statusCode: tunnelStatus }, peer, Buffer.alloc(0))
        return
      }
      requests.push({ url: target.href, ...options, body })
      req.emit(
        'response',
        Object.assign(Readable.from([Buffer.from(JSON.stringify(geo))]), {
          statusCode: status,
          headers: { 'content-type': 'application/json', location: 'https://other.invalid/' },
        }),
      )
    }
    return req
  }
  t.mock.method(http, 'request', request)
  t.mock.method(https, 'request', request)
  t.mock.method(tls, 'connect', (options) => {
    const inner = socket()
    handshakes.push({ ...options, inner })
    queueMicrotask(() => inner.emit('secureConnect'))
    return inner
  })
  const direct = t.mock.method(globalThis, 'fetch', () => assert.fail('Direct network access'))
  const { clients, act, save } = setup(t, { locationTransport: fetchProxyLocation })
  await clients.connect({ provider, model: 'model-marker', apiKey: 'key-marker' })
  for (const proxy of [null, undefined, {}, { ...secure, auth: undefined }])
    await assert.rejects(fetchProxyLocation(proxy), { code: 'PROXY_CONFIG' })
  await assert.rejects(fetchProxyLocation({ ...secure, password: '' }), { code: 'PROXY_AUTH' })
  assert.equal(tunnels.length, 0)
  for (const route of [plain, secure]) {
    await save(route)
    assert.deepEqual(await act('location'), { location })
    const tunnel = tunnels.at(-1)
    const tlsOptions = handshakes.at(-1)
    const sent = requests.at(-1)
    assert.equal(tunnel.hostname, route.host)
    assert.equal(tunnel.port, route.port)
    assert.equal(tunnel.method, 'CONNECT')
    assert.equal(tunnel.path, 'get.geojs.io:443')
    assert.equal(tunnel.body, undefined)
    const auth = 'Basic ' + Buffer.from('login-marker:password-marker').toString('base64')
    assert.deepEqual(tunnel.headers, {
      Host: tunnel.path,
      ...(route.auth && { 'Proxy-Authorization': auth }),
    })
    if (route.auth) assert.equal(tunnel.rejectUnauthorized, true)
    assert.equal(tlsOptions.socket, tunnel.peer)
    assert.equal(tlsOptions.rejectUnauthorized, true)
    assert.equal(tlsOptions.servername, 'get.geojs.io')
    assert.equal(sent.createConnection(), tlsOptions.inner)
    assert.equal(sent.method, 'GET')
    assert.equal(sent.url, 'https://get.geojs.io/v1/ip/geo.json')
    assert.equal(sent.body, undefined)
    assert.deepEqual(sent.headers, { Accept: 'application/json', 'Accept-Encoding': 'identity' })
    await assert.rejects(apiFetch(sent.url, {}, route, direct, provider), { code: 'API_TARGET' })
  }
  status = 307
  await assert.rejects(act('location'), { code: 'locationRedirect' })
  tunnelStatus = 407
  await assert.rejects(act('location'), { code: 'proxyAuth' })
  tunnelStatus = 502
  await assert.rejects(act('location'), { code: 'locationConnect' })
  assert.equal(tunnels.length, 5)
  assert.equal(requests.length, 3)
  assert.equal(direct.mock.callCount(), 0)
})

test(
  'the authenticated local POST never caches a result and cancels a disconnected lookup',
  { timeout: 10000 },
  async (t) => {
    const started = Promise.withResolvers()
    const cancelled = Promise.withResolvers()
    let wait = false
    const { clients, lookup, save, read } = setup(t, {
      async locationTransport(_proxy, signal) {
        if (wait) {
          signal.addEventListener('abort', () => cancelled.resolve(), { once: true })
          started.resolve()
          await cancelled.promise
        }
        return Response.json(geo)
      },
    })
    await save(secure)
    const desktopSecret = 'b'.repeat(64)
    const server = createApp(clients, undefined, { desktopSecret })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.emit('shutdown')
      server.close()
      server.closeAllConnections()
    })
    const origin = 'http://127.0.0.1:' + server.address().port
    const url = origin + '/api/network/' + provider
    const headers = {
      origin,
      'content-type': 'application/json',
      'x-local-client': '1',
      'x-concentus-desktop': desktopSecret,
      cookie: 'cookie-marker',
      'x-forwarded-for': '192.0.2.1',
    }
    const body = JSON.stringify({ action: 'location', revision: read().revision })
    const post = (extra) => fetch(url, { method: 'POST', headers, body, ...extra })
    assert.equal((await fetch(url, { headers })).status, 200)
    assert.equal((await post({ headers: { ...headers, 'x-concentus-desktop': '' } })).status, 403)
    assert.equal((await post({ headers: { ...headers, origin: 'https://other.invalid' } })).status, 403)
    assert.equal(lookup.mock.callCount(), 0)
    const response = await post()
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), { location })
    assert.doesNotMatch(JSON.stringify(lookup.mock.calls[0].arguments), /cookie-marker|192\.0\.2/)
    wait = true
    const controller = new AbortController()
    const pending = post({ signal: controller.signal })
    await started.promise
    controller.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    await cancelled.promise
    assert.equal(lookup.mock.callCount(), 2)
  },
)
