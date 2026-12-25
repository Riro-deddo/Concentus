import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { execute, validate } from '../server/engine.mjs'
import { createApp } from '../server/http.mjs'

const step = { provider: 'deepseek', model: 'public-model' }
const task = { mode: 'single', prompt: 'Hello', steps: [step] }

async function localApi(t, clients) {
  const server = createApp(clients)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.emit('shutdown')
    server.closeAllConnections()
    server.close()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  return (body, path = 'run') =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { origin, 'x-local-client': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
}

test('single streams public text before completion on the approved call', { timeout: 5000 }, async (t) => {
  const calls = []
  const feed = new TransformStream()
  const writer = feed.writable.getWriter()
  const send = (data) => writer.write(Buffer.from('data: ' + JSON.stringify(data) + '\n\n'))
  const clients = createConnections({
    fetchImpl: async (_, options) => {
      calls.push(JSON.parse(options.body))
      return new Response(feed.readable, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  await clients.connect({ provider: step.provider, apiKey: 'fixture-only-secret' })
  const post = await localApi(t, clients)
  const spec = { ...task, limits: { calls: 1 } }
  const { stamp } = await (await post(spec, 'budget-preview')).json()
  const response = await post(
    { ...spec, budgetStamp: stamp, executionDetails: true, streamAnswers: true },
    'budget-run',
  )
  assert.equal(response.status, 200)
  const rows = createInterface({ input: Readable.fromWeb(response.body) })[Symbol.asyncIterator]()
  const next = async () => JSON.parse((await rows.next()).value)
  assert.equal((await next()).budget.calls, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].stream, true)
  await send({ choices: [{ delta: { reasoning_content: 'hidden', content: 'Hi' } }] })
  assert.deepEqual(await next(), { index: 0, status: 'running', delta: 'Hi' })
  await send({ choices: [{ delta: { content: '!' }, finish_reason: 'stop' }] })
  await send({ usage: { prompt_tokens: 3, completion_tokens: 2 } })
  await writer.close()
  assert.equal((await next()).delta, '!')
  assert.equal((await next()).outputTokens, 2)
  const done = await next()
  assert.equal(done.status, 'done')
  assert.equal(done.output, 'Hi!')
  assert.equal(done.inputTokens, 3)
  assert.equal(done.outputTokens, 2)
  assert.equal(done.budget.calls, 1)
  assert.deepEqual(await next(), { finished: true })
  assert.equal(calls.length, 1)
})

test('independent streams keep separate rows and close on success or failure', async () => {
  const events = []
  const callbacks = []
  const spec = validate({ ...task, mode: 'parallel', steps: [step, { provider: 'codex' }, step] })
  await execute(spec, {
    signal: new AbortController().signal,
    streamAnswers: true,
    emit: (event) => events.push(event),
    async invoke({ onDelta }) {
      const index = callbacks.push(onDelta) - 1
      if (index === 1) return 'complete only'
      onDelta('')
      onDelta({ internal: 'hidden' })
      onDelta('preview ' + index)
      if (index === 2) throw Error('failed')
      return 'final answer'
    },
  })
  assert.equal(callbacks.length, 3)
  for (const callback of callbacks) callback('late')
  assert.deepEqual(
    events.filter((e) => e.delta !== undefined),
    [
      { index: 0, status: 'running', delta: 'preview 0' },
      { index: 2, status: 'running', delta: 'preview 2' },
    ],
  )
  assert.deepEqual(
    spec.steps.map((_, i) => events.findLast((e) => e.index === i)),
    [
      { index: 0, status: 'done', output: 'final answer' },
      { index: 1, status: 'done', output: 'complete only' },
      { index: 2, status: 'error', error: 'failed' },
    ],
  )
})

test('stopping a stream ignores any subsequent provider text', async () => {
  const events = []
  const controller = new AbortController()
  await assert.rejects(
    execute(validate(task), {
      signal: controller.signal,
      streamAnswers: true,
      emit: (event) => events.push(event),
      async invoke({ onDelta }) {
        onDelta('before')
        controller.abort()
        onDelta('after')
        return 'discard'
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(events, [
    { index: 0, status: 'running' },
    { index: 0, status: 'running', delta: 'before' },
  ])
})

test('old clients, handoff requests and relays receive only settled output', async (t) => {
  const callbacks = []
  const post = await localApi(t, {
    async invoke({ onDelta }) {
      callbacks.push(onDelta)
      return 'answer'
    },
  })
  for (const options of [
    {},
    { streamAnswers: 'true' },
    { streamAnswers: true, handoff: true },
    { streamAnswers: true, mode: 'relay', steps: [step, step] },
  ]) {
    const response = await post({ ...task, ...options })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /"output":"answer"/)
  }
  assert.deepEqual(callbacks, Array(5).fill(undefined))
})
