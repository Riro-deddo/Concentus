import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import * as providers from '../server/providers.mjs'

const model = 'qwen2.5-coder:1.5b'
const host = 'http://127.0.0.1:11434/api/'

test('preloading verifies a current local tag and sends only an empty chat to loopback', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async (url) =>
    url === host + 'tags'
      ? Response.json({ models: [{ name: model }] })
      : Response.json({ done: true, done_reason: 'load' }),
  )
  assert.equal(await providers.warmOllama(model), true)
  const [tags, chat] = request.mock.calls.map((call) => call.arguments)
  assert.equal(request.mock.callCount(), 2)
  assert.equal(tags[0], host + 'tags')
  assert.equal(tags[1].body, undefined)
  assert.equal(tags[1].redirect, 'error')
  assert.equal(chat[0], host + 'chat')
  assert.equal(chat[1].redirect, 'error')
  assert.equal(chat[1].method, 'POST')
  assert.deepEqual(JSON.parse(chat[1].body), { model, messages: [], stream: false, keep_alive: '5m' })
})

test('unavailable, remote, cloud and cancelled warmups never send a chat or a pull request', async (t) => {
  const requests = []
  const stop = new AbortController()
  let abortOnRead = false
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url)
    if (abortOnRead) stop.abort()
    return Response.json({
      models: [
        { name: 'alias', remote_host: 'cloud.example' },
        { name: 'remote', remote_model: 'other' },
        { name: 'coder:8b-cloud' },
        { name: model },
      ],
    })
  })
  for (const name of ['', 'bad id', null, {}, 'alias', 'remote', 'coder:8b-cloud', 'absent'])
    assert.equal(await providers.warmOllama(name), false)
  abortOnRead = true
  assert.equal(await providers.warmOllama(model, stop.signal), false)
  assert.equal(await providers.warmOllama(model, stop.signal), false)
  assert.deepEqual(requests, Array(5).fill(host + 'tags'))
})

test('offline or incomplete load is best effort and does not imply model readiness', async (t) => {
  const replies = [
    () => {
      throw Error('offline')
    },
    () => new Response(null, { status: 503 }),
    () => Response.json({ done: false }),
    () => Response.json({ done: true, done_reason: 'unload' }),
    () => Response.json({ done: true, error: 'invalid model' }),
  ]
  const send = t.mock.method(globalThis, 'fetch')
  for (const reply of replies) {
    send.mock.mockImplementation(async (url) =>
      url === host + 'tags' ? Response.json({ models: [{ name: model }] }) : reply(),
    )
    assert.equal(await providers.warmOllama(model), false)
  }
  assert.equal(send.mock.callCount(), 2 * replies.length)
  const clients = createConnections({ native: {} })
  assert.equal(await clients.warmOllama(model), false)
  await clients.clear()
})

test('one local warmup can have several independent subscribers and a short-lived result', async (t) => {
  const time = t.mock.method(Date, 'now', () => 100)
  const loaded = Promise.withResolvers()
  const warmOllama = t.mock.fn(() => loaded.promise)
  const clients = createConnections({ native: { warmOllama } })
  const first = new AbortController()
  const a = clients.warmOllama(model, first.signal)
  const b = clients.warmOllama(model)
  first.abort()
  assert.equal(await a, false)
  assert.equal(warmOllama.mock.calls[0].arguments[1].aborted, false)
  assert.equal(await clients.warmOllama('different'), false)
  loaded.resolve(true)
  assert.equal(await b, true)
  assert.equal(await clients.warmOllama(model), true)
  assert.equal(warmOllama.mock.callCount(), 1)
  time.mock.mockImplementation(() => 300_100)
  assert.equal(await clients.warmOllama(model), true)
  assert.equal(warmOllama.mock.callCount(), 2)
  await clients.clear()
  assert.equal(await clients.warmOllama(model), false)
})

test('warmup failure has a cooldown and cannot block inference or replace an active model', async (t) => {
  const reply = Promise.withResolvers()
  const warmOllama = t.mock.fn(async () => {
    throw Error('offline')
  })
  const clients = createConnections({ native: { warmOllama, invoke: () => reply.promise } })
  assert.equal(await clients.warmOllama(model), false)
  assert.equal(await clients.warmOllama(model), false)
  const actual = clients.invoke({ provider: 'ollama', model, prompt: 'private task' })
  assert.equal(await clients.warmOllama('another:7b'), false)
  assert.equal(warmOllama.mock.callCount(), 1)
  reply.resolve('answer')
  assert.equal(await actual, 'answer')
  await clients.clear()
})

test('a real request for a different model preempts loading without sharing its abort signal', async (t) => {
  const late = Promise.withResolvers()
  const warmOllama = t.mock.fn(() => late.promise)
  const invoke = t.mock.fn(async () => 'ok')
  const clients = createConnections({ native: { warmOllama, invoke } })
  const pending = clients.warmOllama(model)
  await Promise.resolve()
  const step = { provider: 'ollama', model: 'other', prompt: 'private', signal: new AbortController().signal }
  assert.equal(await clients.invoke(step), 'ok')
  assert.equal(await pending, false)
  assert.equal(warmOllama.mock.calls[0].arguments[1].aborted, true)
  assert.equal(invoke.mock.calls[0].arguments[0], step)
  assert.equal(step.signal.aborted, false)
  late.resolve(true)
  await clients.clear()
})

test('last subscriber cancellation or shutdown stops speculative work and ignores late success', async (t) => {
  const late = Promise.withResolvers()
  const warmOllama = t.mock.fn(() => late.promise)
  const clients = createConnections({ native: { warmOllama } })
  const stop = new AbortController()
  const pending = clients.warmOllama(model, stop.signal)
  await Promise.resolve()
  stop.abort()
  assert.equal(await pending, false)
  assert.equal(warmOllama.mock.calls[0].arguments[1].aborted, true)
  const next = clients.warmOllama(model)
  await Promise.resolve()
  await clients.clear()
  assert.equal(await next, false)
  assert.equal(warmOllama.mock.calls[1].arguments[1].aborted, true)
  late.resolve(true)
  assert.equal(await clients.warmOllama(model), false)
})
