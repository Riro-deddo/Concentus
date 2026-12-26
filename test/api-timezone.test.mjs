import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import test from 'node:test'
import tls from 'node:tls'
import { promisify } from 'node:util'
import { createConnections } from '../server/connections.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }

const host = '127.0.0.1'
const cases = [
  { prompt: 'Summarize this.', stream: false },
  { prompt: 'Keep 2026-07-01T09:30:00+08:00 exactly as written.', stream: false },
  { prompt: 'Stream this answer.', stream: true },
]
const key = (provider) => 'fixture-key-' + provider
const providers = (route) => (route ? ['openai', 'anthropic', 'google'] : Object.keys(cloud))

// Exercise the real adapter in a fresh process per TZ. Only the loopback
// destination may be dialed, even if the machine has a system proxy.
async function send({ port, route, cert }) {
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const opts = Array.isArray(args[0]) ? args[0][0] : args[0]
    assert.equal(opts.host, host)
    assert.equal(Number(opts.port), port)
    return connect.apply(this, args)
  }
  if (route) {
    const secure = tls.connect
    tls.connect = (params, ...args) => {
      assert.equal(params.rejectUnauthorized, true)
      return secure({ ...params, ca: cert }, ...args)
    }
  }
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl(url, init) {
      assert.ok(!route, 'unexpected proxy bypass')
      // Preserve the final URL for inspection and send the unmodified options
      // through native fetch to observe its automatic request headers too.
      return fetch('http://' + host + ':' + port + '/' + encodeURIComponent(url), init)
    },
  })
  try {
    for (const provider of providers(route)) {
      await clients.connect({ provider, apiKey: key(provider) })
      if (route)
        await clients.configureApi(provider, {
          action: 'save',
          revision: clients.apiSettings(provider).settings.revision,
          settings: { ...route, enabled: true, autoRefresh: false },
        })
      for (const { prompt, stream } of cases) {
        const chunks = []
        const answer = await clients.invoke({
          provider,
          model: cloud[provider].models[0],
          prompt,
          timezone: process.env.TZ,
          timezoneOffset: new Date().getTimezoneOffset(),
          ...(stream && { onDelta: (text) => chunks.push(text) }),
        })
        assert.equal(answer, 'ok')
        if (stream) assert.equal(chunks.join(''), 'ok')
      }
    }
  } finally {
    await clients.clear()
  }
}

export function respond(res, body) {
  const { model, stream } = JSON.parse(body)
  const item = { type: 'message', id: 'm', role: 'assistant' }
  let answer, events
  if (model === cloud.openai.models[0]) {
    answer = { output: [{ ...item, content: [{ type: 'output_text', text: 'ok' }] }] }
    events = [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', output_index: 0, item_id: 'm', delta: 'ok' },
      { type: 'response.completed', response: answer },
    ]
  } else if (model === cloud.anthropic.models[0]) {
    answer = { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }
    events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ]
  } else {
    answer = { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }
    events = [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]
  }
  res.writeHead(200, { 'content-type': stream ? 'text/event-stream' : 'application/json' })
  res.end(
    stream
      ? events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
      : JSON.stringify(answer),
  )
}

export async function checkTimeZones({ port, route, cert, requests, tunnels = [] }) {
  async function capture(TZ) {
    const args = [import.meta.filename, '--capture', JSON.stringify({ port, route, cert })]
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      env: { TZ },
      timeout: 20_000,
      windowsHide: true,
    })
    return { offset: JSON.parse(stdout), requests: requests.splice(0), tunnels: tunnels.splice(0) }
  }
  const shanghai = await capture('Asia/Shanghai')
  const london = await capture('Europe/London')
  assert.equal(shanghai.offset, -480)
  assert.equal(london.offset, 0)
  assert.deepEqual(shanghai.requests, london.requests)
  assert.deepEqual(shanghai.tunnels, london.tunnels)

  // Equality alone would miss a constant or hard-coded device field.
  const ids = providers(route)
  assert.equal(shanghai.requests.length, ids.length * cases.length)
  assert.equal(shanghai.tunnels.length, route ? shanghai.requests.length : 0)
  let index = 0
  for (const provider of ids) {
    const { endpoint, models } = cloud[provider]
    const model = models[0]
    const url = new URL(endpoint)
    for (const { prompt, stream } of cases) {
      const { method, path, headers, body } = shanghai.requests[index]
      assert.equal(method, 'POST')
      assert.equal(path, route ? url.pathname + url.search : '/' + encodeURIComponent(endpoint))
      const messages = [{ role: 'user', content: prompt }]
      const expected =
        provider === 'openai' ? { model, input: prompt, store: false, stream } : { model, messages, stream }
      if (provider === 'anthropic') expected.max_tokens = 8192
      if (provider === 'bedrock') expected.max_completion_tokens = 8192
      assert.deepEqual(JSON.parse(body), expected)
      const auth =
        provider === 'anthropic'
          ? { 'x-api-key': key(provider), 'anthropic-version': '2026-10-21' }
          : { authorization: 'Bearer ' + key(provider) }
      assert.deepEqual(headers, {
        host: route ? url.host : host + ':' + port,
        ...auth,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        ...(route
          ? { connection: 'close', 'accept-encoding': 'identity' }
          : {
              connection: 'keep-alive',
              'accept-encoding': 'gzip, deflate',
              accept: '*/*',
              'accept-language': '*',
              'sec-fetch-mode': 'cors',
              'user-agent': 'node',
            }),
      })
      if (route) {
        const auth = Buffer.from(route.username + ':' + route.password).toString('base64')
        const authority = url.host + ':443'
        assert.deepEqual(shanghai.tunnels[index], {
          url: authority,
          headers: { host: authority, connection: 'close', 'proxy-authorization': 'Basic ' + auth },
          head: '',
        })
      }
      index++
    }
  }
}

if (process.argv[2] === '--capture') {
  await send(JSON.parse(process.argv[3]))
  // January is outside British Summer Time, regardless of when CI runs.
  console.log(new Date('2026-01-01T00:00:00Z').getTimezoneOffset())
} else if (realpathSync(process.argv[1]) === import.meta.filename) {
  test('all 20 APIs send identical requests in Shanghai and London and preserve explicit offsets', async (t) => {
    assert.equal(Object.keys(cloud).length, 20)
    const requests = []
    const origin = http.createServer(async (req, res) => {
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) body += chunk
      requests.push({ method: req.method, path: req.url, headers: req.headers, body })
      respond(res, body)
    })
    origin.listen(0, host)
    await once(origin, 'listening')
    t.after(() => origin.close())
    await checkTimeZones({ requests, port: origin.address().port })
  })
}
