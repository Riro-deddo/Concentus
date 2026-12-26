import assert from 'node:assert/strict'
import dns from 'node:dns'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import test from 'node:test'
import tls from 'node:tls'
import { apiFetch, testApiTransport } from '../server/api-transport.mjs'
import { createConnections } from '../server/connections.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }
import { endpoints } from '../server/discovery.mjs'
import { requestParts } from '../server/protocols.mjs'
import { checkTimeZones, respond } from './api-timezone.test.mjs'

// Public, throwaway loopback fixtures. Neither certificate is trusted by the
// application. Only this test process injects them, preserving hostname checks.
const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgnVS2Oueb8ZpN4xQq
T070uGGWQZx0F+OlIYtvz1MKgeehRANCAARzeAtBHdi9UtlZxj15hxUKTV2RW3Xm
dxwufmX2BMQPnvoAlUc1WYs4Dtng/fxbkMPc6yKo9+ZWyhjgzkT7w5rs
-----END PRIVATE KEY-----`
const cert = `-----BEGIN CERTIFICATE-----
MIIBhjCCAS2gAwIBAgIIPE3fEagNpQ4wCgYIKoZIzj0EAwIwGzEZMBcGA1UEAxMQ
bG9vcGJhY2suaW52YWxpZDAgFw0yMDAxMDEwMDAwMDBaGA8yMDgwMDEwMTAwMDAw
MFowGzEZMBcGA1UEAxMQbG9vcGJhY2suaW52YWxpZDBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABHN4C0Ed2L1S2VnGPXmHFQpNXZFbdeZ3HC5+ZfYExA+e+gCVRzVZ
izgO2eD9/FuQw9zrIqj35lbKGODORPvDmuyjWTBXMFUGA1UdEQROMEyCEWFwaS5h
bnRocm9waWMuY29tgg5hcGkub3BlbmFpLmNvbYIhZ2VuZXJhdGl2ZWxhbmd1YWdl
Lmdvb2dsZWFwaXMuY29thwR/AAABMAoGCCqGSM49BAMCA0cAMEQCIEzuqzSyhH7h
85sXFNmt/zUuEg3nK9oX9r6c49VO2OWMAiBYCfQ4zfGCpTamEKVaM71FtR8NqPKs
FyI2WFNs0Cg0Cw==
-----END CERTIFICATE-----`
const wrong = `-----BEGIN CERTIFICATE-----
MIIBRDCB66ADAgECAgkA/0OG6V2tpYUwCgYIKoZIzj0EAwIwGDEWMBQGA1UEAxMN
b3RoZXIuaW52YWxpZDAgFw0yMDAxMDEwMDAwMDBaGA8yMDgwMDEwMTAwMDAwMFow
GDEWMBQGA1UEAxMNb3RoZXIuaW52YWxpZDBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABHN4C0Ed2L1S2VnGPXmHFQpNXZFbdeZ3HC5+ZfYExA+e+gCVRzVZizgO2eD9
/FuQw9zrIqj35lbKGODORPvDmuyjHDAaMBgGA1UdEQQRMA+CDW90aGVyLmludmFs
aWQwCgYIKoZIzj0EAwIDSAAwRQIgVGj6cJHT4Dzo9loolUsQmG7B5eX+ZOnToN+H
kMuX5noCIQDXLEQJlmhN8tcWPIcyNzjufZO6aDqXRHu12R05WNsLhw==
-----END CERTIFICATE-----`
const host = '127.0.0.1'
const api = 'https://api.anthropic.com'
const list = api + '/v1/models?limit=1000&after_id=abc'
const send = api + '/v1/messages'
const headers = { 'x-api-key': 'api-marker', 'anthropic-version': 'version-marker' }
const message = { method: 'POST', headers, body: 'message-marker' }
const invoke = (url, init, route, direct) => apiFetch(url, init, route, direct, 'anthropic')
const probe = (route) => testApiTransport(route, undefined, 'anthropic')

async function listen(t, server) {
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
  })
  server.listen(0, host)
  await once(server, 'listening')
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return server.address().port
}

async function fixture(t, options = {}) {
  const tunnels = []
  const requests = []
  const origin = https.createServer({ key, cert: options.targetCert ?? cert }, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ method: req.method, path: req.url, headers: req.headers, body })
    if (options.respond) return options.respond(res, body)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  const originPort = await listen(t, origin)
  const proxy = options.plain
    ? http.createServer()
    : https.createServer({ key, cert: options.proxyCert ?? cert })
  proxy.on('connect', (req, socket, head) => {
    tunnels.push({ url: req.url, headers: req.headers, head: head.toString() })
    socket.on('error', () => {})
    if (options.refuse) return options.refuse(socket)
    const peer = net.connect(originPort, host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.pipe(peer).pipe(socket)
    })
    peer.on('error', () => socket.destroy())
    socket.on('close', () => peer.destroy())
  })
  const port = await listen(t, proxy)
  const connect = tls.connect
  t.mock.method(tls, 'connect', (params, ...args) => {
    assert.equal(params.rejectUnauthorized, true)
    if (!params.socket && params.host !== host) {
      assert.equal(options.direct, true, 'unexpected direct connection')
      params = { ...params, host, port: originPort }
    }
    return connect({ ...params, ca: [cert, wrong] }, ...args)
  })
  const route = options.plain
    ? { type: 'http', host, port, auth: false }
    : { type: 'https', host, port, auth: true, username: 'proxy-user', password: 'proxy-password' }
  return { proxy, origin, originPort, route, tunnels, requests }
}

test('HTTPS CONNECT and provider requests are identical in Shanghai and London', async (t) => {
  const { requests, tunnels, route } = await fixture(t, { respond })
  await checkTimeZones({ requests, tunnels, route, port: route.port, cert })
})

for (const plain of [true, false]) {
  test(
    (plain ? 'HTTP' : 'HTTPS') + ' proxy IP owns target resolution for probes, lists and messages',
    async (t) => {
      const { route, originPort, origin, requests, tunnels } = await fixture(t, { plain })
      // No external service or DNS. Record the actual socket destinations, including
      // the test proxy's separate loopback connection to the simulated provider.
      const lookup = t.mock.method(dns, 'lookup', () => assert.fail('Unexpected DNS resolution'))
      const dial = net.Socket.prototype.connect
      const destinations = []
      t.mock.method(net.Socket.prototype, 'connect', function (...args) {
        const opts = Array.isArray(args[0]) ? args[0][0] : args[0]
        if (opts?.port) {
          destinations.push([opts.host, Number(opts.port)])
          assert.equal(opts.host, host)
          assert.ok([route.port, originPort].includes(Number(opts.port)))
        }
        return dial.apply(this, args)
      })
      const direct = t.mock.fn()
      const connected = once(origin, 'secureConnection')
      await probe(route)
      await connected
      await (await invoke(list, { headers }, route, direct)).json()
      await (await invoke(send, message, route, direct)).json()
      assert.equal(lookup.mock.callCount(), 0)
      assert.equal(direct.mock.callCount(), 0)
      assert.deepEqual(
        destinations,
        Array(3)
          .fill([
            [host, route.port],
            [host, originPort],
          ])
          .flat(),
      )
      assert.deepEqual(
        tunnels.map((entry) => entry.url),
        Array(3).fill('api.anthropic.com:443'),
      )
      assert.equal(requests.length, 2)
      for (const { headers } of [...requests, ...tunnels]) {
        assert.doesNotMatch(
          JSON.stringify(headers),
          /forwarded|real-ip|client-ip|connecting-ip|via|127\.0\.0\.1/i,
        )
      }
    },
  )
}

test('the real API adapter sends only approved text through a loopback tunnel and stops accidental secrets before dialing', async (t) => {
  const { route, requests, tunnels } = await fixture(t, {
    respond(res) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }))
    },
  })
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: () => assert.fail('unexpected direct call'),
  })
  t.after(() => clients.clear())
  const provider = 'anthropic'
  const apiKey = 'fake-provider-123456'
  const step = {
    provider,
    model: 'example-model',
    prompt: 'Only this message.',
    workingDirectory: 'sample-workspace',
    hostname: 'test-host',
    ip: '192.0.2.10',
    cookie: 'cookie-marker',
    env: 'env-marker',
  }
  await clients.connect({ provider, apiKey })
  await clients.configureApi(provider, {
    action: 'save',
    revision: clients.apiSettings(provider).settings.revision,
    settings: { ...route, enabled: true, autoRefresh: false },
  })
  for (const value of [apiKey, route.password, 'DB_PASSWORD=throwaway-123456789']) {
    await assert.rejects(clients.invoke({ ...step, prompt: 'Review: ' + value }), { code: 'sensitive' })
  }
  assert.equal(tunnels.length, 0)
  assert.equal(await clients.invoke(step), 'ok')
  assert.equal(tunnels.length, 1)
  assert.equal(requests.length, 1)
  const received = requests[0]
  assert.equal(received.headers['x-api-key'], apiKey)
  assert.deepEqual(JSON.parse(received.body), {
    model: step.model,
    messages: [{ role: 'user', content: step.prompt }],
    max_tokens: 8192,
    stream: false,
  })
  assert.doesNotMatch(
    JSON.stringify(received),
    /test-host|sample-workspace|192\.0\.2\.10|cookie-marker|env-marker|proxy-password|proxy-user|proxy-authorization|forwarded|real-ip/i,
  )
  assert.doesNotMatch(JSON.stringify(tunnels), /fake-provider|Only this message|cookie-marker|test-host/)
})

test('sender address and forwarding metadata are rejected before any connection', async (t) => {
  const { route, tunnels } = await fixture(t)
  const direct = t.mock.fn()
  for (const name of [
    'Forwarded',
    'X-Forwarded-For',
    'X-Real-IP',
    'CF-Connecting-IP',
    'True-Client-IP',
    'Via',
  ]) {
    const init = { ...message, headers: { ...headers, [name]: '192.0.2.7' } }
    await assert.rejects(invoke(send, init, route, direct), { code: 'API_TARGET' })
    await assert.rejects(invoke(send, init, null, direct), { code: 'API_TARGET' })
  }
  assert.equal(direct.mock.callCount(), 0)
  assert.equal(tunnels.length, 0)
})

test('only the validated header snapshot can be sent through the tunnel', async (t) => {
  const { route, requests } = await fixture(t)
  let reads = 0
  const init = {
    ...message,
    get headers() {
      return ++reads === 1 ? headers : { ...headers, 'X-Forwarded-For': '192.0.2.7' }
    },
  }
  await (await invoke(send, init, route)).json()
  assert.equal(reads, 1)
  assert.equal(requests[0].headers['x-forwarded-for'], undefined)
})

test(
  'cancellation during inner TLS closes the CONNECT tunnel and prevents retries',
  { timeout: 10000 },
  async (t) => {
    const started = Promise.withResolvers()
    const closed = Promise.withResolvers()
    const { route, requests, tunnels } = await fixture(t, {
      plain: true,
      refuse(socket) {
        socket.once('data', () => started.resolve())
        socket.once('end', () => socket.end())
        socket.once('close', () => closed.resolve())
        socket.write('HTTP/1.1 200 OK\r\n\r\n')
      },
    })
    const direct = t.mock.fn()
    const stop = new AbortController()
    const result = invoke(send, { ...message, signal: stop.signal }, route, direct)
    await started.promise
    stop.abort()
    await assert.rejects(result, { name: 'AbortError' })
    await closed.promise
    assert.equal(tunnels.length, 1)
    assert.equal(requests.length, 0)
    assert.equal(direct.mock.callCount(), 0)
  },
)

test('an HTTPS proxy sees CONNECT with only its own credentials, and probes send no HTTP request', async (t) => {
  const { origin, route, requests, tunnels } = await fixture(t)
  const probed = once(origin, 'secureConnection')
  await probe(route)
  await probed
  assert.equal(requests.length, 0)
  const page = await invoke(list, { headers }, route)
  assert.deepEqual(await page.json(), { ok: true })
  const answer = await invoke(send, message, route)
  assert.deepEqual(await answer.json(), { ok: true })
  assert.equal(tunnels.length, 3)
  assert.equal(requests.length, 2)
  for (const { url, headers, head } of tunnels) {
    assert.equal(url, 'api.anthropic.com:443')
    assert.equal(headers.host, url)
    assert.equal(
      headers['proxy-authorization'],
      'Basic ' + Buffer.from('proxy-user:proxy-password').toString('base64'),
    )
    assert.equal(head, '')
  }
  assert.doesNotMatch(JSON.stringify(tunnels), /api-marker|version-marker|message-marker/)
  assert.doesNotMatch(JSON.stringify(requests), /proxy-authorization|proxy-user|proxy-password/)
  assert.equal(requests[0].path, '/v1/models?limit=1000&after_id=abc')
  assert.equal(requests[0].body, '')
  assert.equal(requests[1].path, '/v1/messages')
  assert.equal(requests[1].body, message.body)
  for (const request of requests) assert.equal(request.headers['x-api-key'], 'api-marker')
})

test('HTTP proxy supports an unauthenticated tunnel and streams until an abort', async (t) => {
  const { route, tunnels } = await fixture(t, {
    plain: true,
    respond(res) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'first' })
      res.write('data: first\n\n')
    },
  })
  const stop = new AbortController()
  const response = await invoke(send, { ...message, signal: stop.signal }, route)
  assert.equal(response.headers.get('request-id'), 'first')
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  const reader = response.body.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: first\n\n')
  stop.abort()
  await assert.rejects(reader.read(), { name: 'AbortError' })
  assert.equal(tunnels.length, 1)
  assert.equal(tunnels[0].headers['proxy-authorization'], undefined)
})

test('a rejected CONNECT never reaches the target or falls back to direct fetch', async (t) => {
  const { route, tunnels, requests } = await fixture(t, {
    refuse: (socket) => socket.end('HTTP/1.1 407 proxy-secret\r\nContent-Length: 0\r\n\r\n'),
  })
  const fallback = t.mock.fn()
  await assert.rejects(invoke(send, message, route, fallback), (error) => {
    assert.equal(error.code, 'PROXY_AUTH')
    assert.doesNotMatch(String(error), /proxy-secret|127\.0\.0\.1|proxy-password|api-marker/)
    return true
  })
  assert.equal(tunnels.length, 1)
  assert.equal(requests.length, 0)
  assert.equal(fallback.mock.callCount(), 0)
})

for (const side of ['proxy', 'target']) {
  test('reject an invalid ' + side + ' TLS identity before any model data is sent', async (t) => {
    const { route, tunnels, requests } = await fixture(t, { [side + 'Cert']: wrong })
    await assert.rejects(invoke(send, message, route), {
      code: side === 'proxy' ? 'PROXY_TLS' : 'API_TLS',
    })
    assert.equal(tunnels.length, side === 'proxy' ? 0 : 1)
    assert.equal(requests.length, 0)
  })
}

test('stop on model redirects and keep provider rate limits separate from proxy failures', async (t) => {
  let count = 0
  const { route, requests } = await fixture(t, {
    respond(res) {
      if (!count++) res.writeHead(307, { Location: api + '/v1/models' })
      else res.writeHead(429, { 'retry-after': '777' })
      res.end()
    },
  })
  await assert.rejects(invoke(send, message, route), { code: 'API_REDIRECT' })
  const response = await invoke(send, message, route)
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), '777')
  await response.body.cancel()
  assert.equal(requests.length, 2)
})

test('cancellation during CONNECT stops before the origin request', async (t) => {
  const { route, proxy, requests } = await fixture(t, { refuse() {} })
  const stop = new AbortController()
  const connected = once(proxy, 'connect')
  const pending = invoke(send, { ...message, signal: stop.signal }, route)
  await connected
  stop.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(requests.length, 0)
})

test('direct handshake needs no API key and never uses the proxy', async (t) => {
  const { origin, requests, tunnels } = await fixture(t, { direct: true })
  const probed = once(origin, 'secureConnection')
  await probe(null)
  await probed
  assert.equal(requests.length, 0)
  assert.equal(tunnels.length, 0)
  const direct = t.mock.fn(() => Response.json({ ok: true }))
  const response = await invoke(send, message, null, direct)
  assert.equal(direct.mock.callCount(), 1)
  assert.equal(direct.mock.calls[0].arguments[1].redirect, 'error')
  assert.deepEqual(await response.json(), { ok: true })
})

test('reject unsupported destinations, unsafe credentials and malformed routes without dialing', async (t) => {
  const { route, tunnels } = await fixture(t)
  for (const url of [
    'http://api.anthropic.com/v1/messages',
    send + '?q=bad',
    api + '/login',
    list,
    'https://other.invalid/v1/messages',
  ]) {
    await assert.rejects(invoke(url, message, route), { code: 'API_TARGET' })
  }
  await assert.rejects(invoke(send, { ...message, headers: { 'Proxy-Authorization': 'bad' } }, route), {
    code: 'API_TARGET',
  })
  for (const override of [{ host: 'username@host' }, { port: 65536 }, { type: 'http' }, { type: 'socks' }]) {
    await assert.rejects(probe({ ...route, ...override }), { code: 'PROXY_CONFIG' })
  }
  await assert.rejects(probe({ ...route, password: '' }), { code: 'PROXY_AUTH' })
  assert.equal(tunnels.length, 0)
})

test('the selected provider determines CONNECT, SNI, target and credentials independently', async (t) => {
  const { route, tunnels, requests } = await fixture(t)
  const direct = t.mock.fn()
  const openai = 'https://api.openai.com/v1/responses'
  const google = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=a%2Fb'
  const auth = { Authorization: 'Bearer openai-key-marker' }
  const googleKey = { 'x-goog-api-key': 'google-key-marker' }
  await testApiTransport(route, undefined, 'openai')
  await (await apiFetch(openai, { ...message, headers: auth }, route, direct, 'openai')).json()
  await (await apiFetch(google, { headers: googleKey }, route, direct, 'google')).json()
  await assert.rejects(apiFetch(openai, message, route, direct, 'anthropic'), { code: 'API_TARGET' })
  await assert.rejects(apiFetch(list, { headers }, route, direct, 'openai'), { code: 'API_TARGET' })
  await assert.rejects(testApiTransport(route, undefined, 'codex'), { code: 'API_TARGET' })
  await assert.rejects(testApiTransport(route, undefined, '__proto__'), { code: 'API_TARGET' })
  assert.deepEqual(
    tunnels.map((entry) => entry.url),
    ['api.openai.com:443', 'api.openai.com:443', 'generativelanguage.googleapis.com:443'],
  )
  assert.equal(requests.length, 2)
  assert.equal(requests[0].headers.host, 'api.openai.com')
  assert.equal(requests[0].headers.authorization, 'Bearer openai-key-marker')
  assert.equal(requests[1].headers.host, 'generativelanguage.googleapis.com')
  assert.equal(requests[1].headers['x-goog-api-key'], 'google-key-marker')
  assert.doesNotMatch(JSON.stringify(tunnels), /key-marker|message-marker/)
  assert.doesNotMatch(JSON.stringify(requests), /proxy-authorization|proxy-user|proxy-password/)
  assert.equal(direct.mock.callCount(), 0)
})

test('only the anonymous OpenRouter catalog can share its proxy without provider credentials', async (t) => {
  const { route, tunnels } = await fixture(t, { refuse: (socket) => socket.destroy() })
  const catalog = 'https://openrouter.ai/api/v1/models'
  const options = { method: 'GET', headers: { Accept: 'application/json' } }
  const direct = t.mock.fn(() => Response.json({ data: [] }))
  await apiFetch(catalog, options, null, direct, 'openrouter')
  assert.equal(direct.mock.callCount(), 1)
  const [sent, init] = direct.mock.calls[0].arguments
  assert.equal(sent, catalog)
  assert.deepEqual(init.headers, options.headers)
  assert.equal(init.redirect, 'error')
  assert.equal(init.body, undefined)
  for (const override of [
    { method: 'POST' },
    { body: '' },
    { headers: { Authorization: 'Bearer key' } },
    { headers: { 'x-api-key': 'key' } },
    { headers: { 'x-goog-api-key': 'key' } },
    { headers: { 'Content-Type': 'application/json' } },
    { headers: { Cookie: 'tracking-id' } },
  ]) {
    await assert.rejects(apiFetch(catalog, { ...options, ...override }, route, direct, 'openrouter'), {
      code: 'API_TARGET',
    })
  }
  for (const url of [catalog + '?q=model', catalog + '?', catalog + '#id', catalog + '/']) {
    await assert.rejects(apiFetch(url, {}, route, direct, 'openrouter'), { code: 'API_TARGET' })
  }
  for (const id of Object.keys(cloud).filter((id) => id !== 'openrouter')) {
    await assert.rejects(apiFetch(catalog, {}, route, direct, id), { code: 'API_TARGET' })
  }
  assert.equal(tunnels.length, 0)
  await assert.rejects(apiFetch(catalog, options, route, direct, 'openrouter'), { code: 'PROXY_UNAVAILABLE' })
  assert.equal(tunnels.length, 1)
  assert.equal(tunnels[0].url, 'openrouter.ai:443')
  assert.equal(direct.mock.callCount(), 1)
})

test('all shipped cloud providers use their exact message and discovery routes', async (t) => {
  const direct = t.mock.fn(() => new Response(null, { status: 204 }))
  for (const [provider, { endpoint, models }] of Object.entries(cloud)) {
    const { body, headers } = requestParts(provider, models[0], 'text', 'key')
    const init = { method: 'POST', headers, body: JSON.stringify(body) }
    await apiFetch(endpoint, init, null, direct, provider)
    assert.equal(direct.mock.calls.at(-1).arguments[0], endpoint)
    if (Object.hasOwn(endpoints, provider)) {
      await apiFetch(endpoints[provider], {}, null, direct, provider)
      assert.equal(direct.mock.calls.at(-1).arguments[0], endpoints[provider])
    }
  }
  assert.equal(direct.mock.callCount(), Object.keys(cloud).length + Object.keys(endpoints).length)
})

test('connection loss during CONNECT fails closed and never uses direct mode', async (t) => {
  const { route, tunnels, requests } = await fixture(t, { refuse: (socket) => socket.destroy() })
  const direct = t.mock.fn()
  await assert.rejects(invoke(send, message, route, direct), { code: 'PROXY_UNAVAILABLE' })
  assert.equal(tunnels.length, 1)
  assert.equal(requests.length, 0)
  assert.equal(direct.mock.callCount(), 0)
})

test('an interrupted answer preserves the initial chunk and returns a redacted stream error', async (t) => {
  let disconnect
  const { route, requests } = await fixture(t, {
    respond(res) {
      disconnect = () => res.destroy()
      res.write('data: first\n\n')
    },
  })
  const response = await invoke(send, message, route)
  const reader = response.body.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: first\n\n')
  disconnect()
  await assert.rejects(reader.read(), { code: 'API_INTERRUPTED' })
  assert.equal(requests.length, 1)
})

test('unexpected protocol upgrades close the tunnel without replaying the request', async (t) => {
  const { route, requests } = await fixture(t, {
    respond(res) {
      res.writeHead(101, { Connection: 'Upgrade', Upgrade: 'websocket' })
      res.end()
    },
  })
  await assert.rejects(invoke(send, message, route), { code: 'API_INTERRUPTED' })
  assert.equal(requests.length, 1)
})
