import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createConnection,
  validateBaseURL,
  isUnauthorized,
  containsConnectionKey,
  beginOpenRouterLogin,
  consumeOpenRouterLogin,
} from '../pages/api.mjs'

// Synthetic API responses only. No ambient credentials, network or clipboard.
const key = 'sk-or-test-example-memory-only'
const alternate = 'test-gateway-key'
const root = 'https://openrouter.ai/api/v1'
const endpoint = 'https://gateway.example/v1'
const router = () => createConnection({ kind: 'openrouter', key, lang: 'en' })
const gateway = () =>
  createConnection({ kind: 'gateway', baseURL: endpoint, key: alternate, models: ['local/one'], lang: 'en' })
const row = {
  id: 'example/model',
  name: 'Example Model',
  context_length: 8192,
  pricing: { prompt: '0.000002', completion: '0.000008' },
}
const request = { model: 'local/one', prompt: 'Summarize the excerpt.', maxTokens: 256 }
function safeFetch(init) {
  assert.equal(init.credentials, 'omit')
  assert.equal(init.mode, 'cors')
  assert.equal(init.referrerPolicy, 'no-referrer')
  assert.equal(init.redirect, 'error')
  assert.equal(init.cache, 'no-store')
}
function sse(text) {
  return new Response(text, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
}
const delta = (content, finish_reason = null) =>
  'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\r\n\r\n'
const done = 'data: [DONE]\n\n'
const eachByte = (text) =>
  new ReadableStream({
    start(stream) {
      for (const byte of new TextEncoder().encode(text)) stream.enqueue(new Uint8Array([byte]))
      stream.close()
    },
  })
test('OpenRouter refresh accepts only text candidates and measured list prices, with no key or private metadata in records', async (t) => {
  const client = router()
  t.after(() => client.dispose())
  const modelWithSecret = { id: 'example/other', name: 'echo ' + key, internal: key }
  const reject = [
    { id: key },
    { id: 'asr', architecture: { input_modalities: ['audio'] } },
    { id: 'embedding', architecture: { output_modalities: ['embeddings'] } },
    { id: 'a\nb' },
    null,
    row,
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, root + '/models/user')
    safeFetch(init)
    assert.deepEqual(init.headers, { Authorization: 'Bearer ' + key })
    assert.equal(init.method, 'GET')
    return Response.json({ data: [row, modelWithSecret, ...reject] })
  })
  assert(containsConnectionKey('the key ' + key))
  assert.equal(client.manual, false)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await client.refresh(), [
    { id: row.id, name: row.name, context: 8192, inputPrice: 2, outputPrice: 8 },
    { id: 'example/other', name: 'example/other' },
  ])
  assert.equal(fetch.mock.callCount(), 1)
  assert(!JSON.stringify([client, client.models]).includes(key))
  assert.throws(() => client.models.push({ id: 'surprise' }))
  assert.throws(() => (client.models[0].price = 0))
  assert.throws(() => {
    client.baseURL = endpoint
  })
  client.dispose()
  assert(!containsConnectionKey(key))
  assert.equal(client.models.length, 0)
  await assert.rejects(client.refresh(), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('personal gateways require a clean HTTPS or loopback root, a dedicated token, and isolated identities', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail())
  for (const url of [
    'http://localhost:8910/v1',
    'http://127.0.0.1:9345',
    'http://[::1]:8778/private/v1',
    endpoint,
  ]) {
    assert.equal(validateBaseURL(url + '///'), url)
  }
  for (const url of [
    'http://other.example/v1',
    'file:///Users/test',
    'data:text/plain,hello',
    'https://u:p@localhost/v1',
    'https://example.org/v1?q=secret',
    'https://example.org/v1#private',
    'https://example.org/%40',
    'https://evil.test\\other',
    'https://example.org/../v1',
    'https://api.openai.com/v1',
    root,
    'https://api.anthropic.com/v1',
  ]) {
    assert.throws(() => validateBaseURL(url))
  }
  for (const bad of [
    { key },
    { key: 'key\n1' },
    { key: 'sk-proj-example' },
    { key: 'sk-ant-example' },
    { key: alternate, label: alternate },
    { key: alternate, baseURL: endpoint + '/' + alternate },
    { key: alternate, models: [alternate] },
  ]) {
    assert.throws(() => createConnection({ kind: 'gateway', baseURL: endpoint, ...bad }))
  }
  assert(!containsConnectionKey(alternate))
  const a = gateway(),
    b = gateway()
  t.after(() => {
    a.dispose()
    b.dispose()
  })
  assert.notEqual(a.id, b.id)
  assert.equal(a.manual, true)
  assert.deepEqual(JSON.parse(JSON.stringify(a)), { id: a.id, kind: a.kind })
  assert.deepEqual(await a.refresh(), [{ id: 'local/one', name: 'local/one' }])
  a.dispose()
  assert(containsConnectionKey(alternate))
  b.dispose()
  assert(!containsConnectionKey(alternate))
  assert.equal(fetch.mock.callCount(), 0)
})

test('only an actual HTTP 401 marks an authorization invalid, with no raw service output', async (t) => {
  const client = router()
  t.after(() => client.dispose())
  let status
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: key }, { status }))
  for (status of [401, 402, 403, 429, 502]) {
    await assert.rejects(client.refresh(), (error) => {
      assert(!String(error).includes(key))
      assert.equal(isUnauthorized(error), status === 401)
      return true
    })
  }
  assert.equal(isUnauthorized(new Error('HTTP 401')), false)
  assert.equal(isUnauthorized({ status: 401 }), false)
})

test('OpenRouter chat sends a single explicit prompt and streams only answer text across arbitrary UTF-8 boundaries', async (t) => {
  const client = router()
  t.after(() => client.dispose())
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    safeFetch(init)
    if (url === root + '/models/user') return Response.json({ data: [row] })
    assert.equal(url, root + '/chat/completions')
    assert.equal(init.method, 'POST')
    assert.deepEqual(init.headers, { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(init.body), {
      model: row.id,
      stream: true,
      max_tokens: 256,
      messages: [{ role: 'user', content: request.prompt }],
    })
    return sse(
      eachByte(
        ': OPENROUTER PROCESSING\r\n\r\n' +
          'data: {"choices":[{"index":0,"delta":{"role":"assistant","reasoning":"unwanted"}}]}\n\n' +
          delta('和') +
          delta('声🎵') +
          delta('', 'stop') +
          'data: {"choices":[],"usage":{"prompt_tokens":23,"completion_tokens":2,"cost":0.0012}}\n\n' +
          done,
      ),
    )
  })
  await client.refresh()
  const events = []
  const result = await client.chat({ ...request, model: row.id, onDelta: (value) => events.push(value) })
  assert.deepEqual(events, ['和', '声🎵'])
  assert.deepEqual(result, { text: '和声🎵', inputTokens: 23, outputTokens: 2, cost: 0.0012 })
  assert.equal(fetch.mock.callCount(), 2)
})

test('OpenAI-compatible completed JSON preserves actual usage and flags length-limited answers, never fabricating USD or tokens', async (t) => {
  const client = gateway()
  t.after(() => client.dispose())
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, endpoint + '/chat/completions')
    safeFetch(init)
    assert.equal(init.headers.Authorization, 'Bearer ' + alternate)
    return Response.json({
      choices: [{ message: { content: 'Partial.' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 5, completion_tokens: -4 },
    })
  })
  const events = []
  assert.deepEqual(await client.chat({ ...request, onDelta: (v) => events.push(v) }), {
    text: 'Partial.',
    limited: true,
    inputTokens: 5,
  })
  assert.deepEqual(events, ['Partial.'])
})

test('bad credentials, response errors, redirects, incomplete streams and echoed keys fail closed without retries', async (t) => {
  const client = gateway()
  const other = router()
  t.after(() => {
    client.dispose()
    other.dispose()
  })
  let next
  const fetch = t.mock.method(globalThis, 'fetch', async () => next())
  for (const bad of [
    { model: 'not/checked' },
    { prompt: key },
    { prompt: alternate },
    { maxTokens: 0 },
    { maxTokens: NaN },
    { maxTokens: 131073 },
  ]) {
    await assert.rejects(client.chat({ ...request, ...bad }))
  }
  assert.equal(fetch.mock.callCount(), 0)
  for (const response of [
    () => Response.json({ error: { message: key } }, { status: 401 }),
    () => new Response(key, { status: 302, headers: { Location: 'https://other.example' } }),
    () => {
      throw Error(key)
    },
    () => Response.json({ error: { message: alternate } }),
    () => sse(delta('missing terminator')),
    () => sse('data: invalid\n\n' + done),
    () => sse('data: {"error":{"message":"' + key + '"}}\n\n' + done),
    () => sse(delta('private ' + alternate.slice(0, 4)) + delta(alternate.slice(4)) + done),
    () => sse(delta(key.slice(0, 8)) + delta(key.slice(8)) + done),
    () => sse(delta('partial') + delta('', 'error') + done),
    () => Response.json({ choices: [{ message: { content: alternate } }] }),
    () => new Response('not json'),
  ]) {
    next = response
    const before = fetch.mock.callCount()
    const events = []
    await assert.rejects(
      client.chat({ ...request, onDelta: (v) => events.push(v) }),
      (e) => !String(e).includes(key) && !String(e).includes(alternate),
    )
    assert(!events.join('').includes(key))
    assert(!events.join('').includes(alternate))
    assert.equal(fetch.mock.callCount(), before + 1)
  }
})

test('aborting a single request stops the stream; disposing a connection also cancels readers and prevents reconnect', async (t) => {
  const client = gateway()
  t.after(() => client.dispose())
  let cancelled = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    sse(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(delta('first')))
        },
        cancel() {
          cancelled++
        },
      }),
    ),
  )
  const controller = new AbortController()
  await assert.rejects(
    client.chat({ ...request, signal: controller.signal, onDelta: () => controller.abort(Error(key)) }),
    { name: 'AbortError' },
  )
  await assert.rejects(client.chat({ ...request, onDelta: () => client.dispose() }), { name: 'AbortError' })
  await assert.rejects(client.chat(request), { name: 'AbortError' })
  assert.equal(cancelled, 2)
  assert.equal(fetch.mock.callCount(), 2)
})

test('stale model refreshes and failed requests cannot replace a newer successful catalogue', async (t) => {
  const client = router()
  t.after(() => client.dispose())
  const first = Promise.withResolvers()
  let times = 0
  t.mock.method(globalThis, 'fetch', async () => {
    times++
    if (times === 1) return first.promise
    if (times === 2)
      return Response.json({ data: [{ id: 'new', pricing: { prompt: '0', completion: '-1' } }] })
    return Response.json({ error: { message: key } }, { status: 403 })
  })
  const old = client.refresh()
  const fresh = await client.refresh()
  first.resolve(Response.json({ data: [row] }))
  await old
  await assert.rejects(client.refresh())
  assert.deepEqual(client.models, [{ id: 'new', name: 'new', inputPrice: 0 }])
  assert.equal(client.models, fresh)
})

test('OpenRouter authorization uses an isolated popup, fresh state, in-memory S256 verifier and one code exchange', async (t) => {
  const original = 'https://riro-deddo.github.io/Concentus/'
  const auth = Promise.withResolvers()
  let closed = false
  const popup = {
    opener: true,
    location: { replace: (url) => auth.resolve(new URL(url)) },
    close: () => {
      closed = true
    },
  }
  const host = {
    open: (url, target) => {
      assert.equal(url, 'about:blank')
      assert.equal(target, '_blank')
      return popup
    },
    location: { href: original + '?unrelated=private#hash' },
    history: { replaceState: (_s, _n, href) => (host.location.href = href) },
    close: () => {
      closed = true
    },
  }
  globalThis.window = host
  t.after(() => delete globalThis.window)
  const fakeCode = 'example-authorization-code'
  let settings
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    safeFetch(init)
    assert.equal(url, root + '/auth/keys')
    assert.equal(init.method, 'POST')
    assert.deepEqual(init.headers, { 'Content-Type': 'application/json' })
    const { code, code_challenge_method, code_verifier } = JSON.parse(init.body)
    assert.equal(code, fakeCode)
    assert.equal(code_challenge_method, 'S256')
    assert.match(code_verifier, /^[\w-]{43}$/)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code_verifier))
    assert.equal(settings.get('code_challenge'), Buffer.from(digest).toString('base64url'))
    assert(!settings.toString().includes(code_verifier))
    return Response.json({ key })
  })
  assert.equal(await consumeOpenRouterLogin(), undefined)
  assert.equal(fetch.mock.callCount(), 0)
  const controller = new AbortController()
  const pending = beginOpenRouterLogin('en', controller.signal)
  t.after(() => controller.abort())
  const url = await auth.promise
  settings = url.searchParams
  assert.equal(url.origin, 'https://openrouter.ai')
  assert.equal(url.pathname, '/auth')
  assert.equal(settings.get('callback_url'), original)
  const state = settings.get('state')
  assert.match(state, /^[\w-]{43}$/)
  assert.equal(settings.get('code_challenge_method'), 'S256')
  assert.equal(settings.get('limit'), '1')
  assert.equal(settings.get('expiration'), '1-hour')
  assert.equal(popup.opener, null)
  const channel = new BroadcastChannel('concentus:openrouter:v1:' + state)
  channel.postMessage({ state, callback: original + 'different/', code: fakeCode })
  channel.postMessage({ state: 'ignored', callback: original, code: fakeCode })
  channel.close()
  host.location.href = original + '?code=' + fakeCode + '&state=' + state + '&state=' + state
  await assert.rejects(consumeOpenRouterLogin('en'), /cancelled/)
  assert.equal(host.location.href, original)
  assert.equal(fetch.mock.callCount(), 0)
  host.location.href = original + '?code=' + fakeCode + '&state=' + state
  assert.equal(await consumeOpenRouterLogin('en'), true)
  assert.equal(host.location.href, original)
  assert(closed)
  const client = await pending
  assert.equal(client.kind, 'openrouter')
  client.dispose()
  await consumeOpenRouterLogin()
  assert.equal(fetch.mock.callCount(), 1)
})

test('blocked popup, missing state, expired user intent or cancelled exchange cannot leave an active key', async (t) => {
  const location = { href: 'https://example.org/Concentus/' }
  const host = {
    location,
    history: {
      replaceState: (_a, _b, url) => {
        location.href = url
      },
    },
    open: () => null,
  }
  globalThis.window = host
  t.after(() => delete globalThis.window)
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail())
  await assert.rejects(beginOpenRouterLogin('en'), /popups/)
  location.href += '?code=one-use'
  await assert.rejects(consumeOpenRouterLogin('en'), /cancelled/)
  assert.equal(location.href, 'https://example.org/Concentus/')
  const states = new Set()
  for (let n = 0; n < 2; n++) {
    const controller = new AbortController()
    host.open = () => ({
      location: {
        replace: (url) => {
          states.add(new URL(url).searchParams.get('state'))
          controller.abort(Error(key))
        },
      },
      close() {},
    })
    await assert.rejects(beginOpenRouterLogin('en', controller.signal), { name: 'AbortError' })
  }
  assert.equal(states.size, 2)
  assert.equal(fetch.mock.callCount(), 0)
  assert(!containsConnectionKey(key))
})
