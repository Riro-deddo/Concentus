import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { createInterface } from 'node:readline'
import { json, text } from 'node:stream/consumers'
import test from 'node:test'
import { createApp } from '../server/http.mjs'
import { createConnections } from '../server/connections.mjs'
import { createCatalog } from '../server/catalog.mjs'

const task = { mode: 'single', prompt: '写两行诗', steps: [{ provider: 'codex' }] }

test('cloud keys stay out of browser metadata and events and cannot be supplied as passwords', async (t) => {
  const secret = 'sample-only-key'
  const fetchImpl = t.mock.fn(async () => Response.json({ choices: [{ message: { content: '一行诗' } }] }))
  const clients = createConnections({ native: { discover: async () => [] }, fetchImpl })
  const post = await localApi(t, clients)
  const provider = 'deepseek'
  const model = 'deepseek-flash'
  const connect = (body, headers) => post({ provider, ...body }, headers, '/api/connect')
  const run = () => post({ ...task, steps: [{ provider, model }] })
  assert.equal((await connect({ apiKey: secret }, { origin: 'https://foreign.invalid' })).statusCode, 403)
  const wrong = await connect({ password: secret })
  assert.equal(wrong.statusCode, 400)
  assert.ok(!(await text(wrong)).includes(secret))
  assert.equal((await connect({ apiKey: secret, endpoint: 'https://foreign.invalid' })).statusCode, 400)
  const configured = await connect({ apiKey: secret })
  assert.equal(configured.headers['cache-control'], 'no-store')
  const metadata = await json(configured)
  assert.equal(metadata.client.status, 'configured')
  assert.ok(!JSON.stringify(metadata).includes(secret))
  assert.equal(fetchImpl.mock.callCount(), 0)
  const log = await text(await run())
  assert.match(log, /一行诗/)
  assert.ok(!log.includes(secret))
  assert.ok(!JSON.stringify(await clients.discover()).includes(secret))
  assert.equal((await json(await post({ provider }, {}, '/api/disconnect'))).client.status, 'missing')
  assert.match(await text(await run()), /请先/)
  assert.equal(fetchImpl.mock.callCount(), 1)
})

test('login is rate limited and unexpected adapter errors never reach the browser', async (t) => {
  const post = await localApi(t, {
    connect: async () => {
      throw Error('secret from upstream')
    },
  })
  const connect = () => post({ provider: 'openwebui' }, {}, '/api/connect')
  const denied = await connect()
  assert.equal(denied.statusCode, 400)
  assert.ok(!(await text(denied)).includes('secret'))
  assert.equal((await connect()).statusCode, 429)
})

test('connection changes cannot race with a run or another login', async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const post = await localApi(t, {
    connect: async () => {
      started.resolve()
      await finish.promise
      return { status: 'ready' }
    },
  })
  const pending = post({ provider: 'pangu' }, {}, '/api/connect')
  await started.promise
  try {
    for (const route of ['/api/run', '/api/disconnect', '/api/connect']) {
      const res = await post(task, {}, route)
      assert.equal(res.statusCode, 409)
      res.resume()
    }
  } finally {
    finish.resolve()
  }
  assert.equal((await pending).statusCode, 200)
})

test('blind review requires its own endpoint and keeps the author key in local events', async (t) => {
  const prompts = []
  const post = await localApi(t, {
    invoke: async ({ model, prompt }) => {
      prompts.push(prompt)
      return prompts.length === 1
        ? 'Criteria'
        : prompts.length === 6
          ? 'Final answer'
          : model === 'model-a'
            ? 'First'
            : 'Second'
    },
  })
  const spec = {
    mode: 'parallel',
    prompt: 'Compare two ideas',
    steps: [
      { provider: 'codex', model: 'model-a' },
      { provider: 'codex', model: 'model-b' },
    ],
    team: { lead: 0, reviewer: 1, rounds: 1, blind: true },
    language: 'en',
  }
  for (const [path, body] of [
    ['/api/discussion', spec],
    ['/api/run', spec],
    ['/api/blind-review', task],
  ]) {
    const rejected = await post(body, {}, path)
    assert.equal(rejected.statusCode, 400)
    rejected.resume()
  }
  assert.equal(prompts.length, 0)
  const stream = await post(spec, {}, '/api/blind-review')
  assert.equal(stream.statusCode, 200)
  const rows = (await text(stream))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(prompts.length, 6)
  assert.equal(prompts[1], prompts[2])
  assert.equal(rows.at(-1).finished, true)
  assert.equal(rows.find((r) => r.final)?.output, 'Final answer')
  assert.deepEqual(
    rows
      .filter((r) => r.alias)
      .map((r) => r.alias)
      .sort(),
    ['A', 'B'],
  )
})

test('resume endpoint validates the checkpoint before calling only the remaining model', async (t) => {
  const calls = []
  const post = await localApi(t, {
    invoke: async ({ prompt, provider, tokenLimit, onUsage }) => {
      calls.push(provider)
      assert.equal(tokenLimit, 900)
      assert.match(prompt, /last paragraph/)
      assert.match(prompt, /first paragraph/)
      onUsage({ inputTokens: 1024, outputTokens: 123, extra: 'do not persist' })
      return { text: 'rest of draft', limited: false }
    },
  })
  const relay = {
    mode: 'relay',
    steps: [{ provider: 'codex' }, { provider: 'agy' }],
    prompt: 'Continue the article',
    tokenLimit: 900,
  }
  const resume = [
    {
      text: 'first paragraph' + '中'.repeat(70000) + 'last paragraph',
      handoff: { progress: 'done', next: 'wrap up' },
    },
  ]
  const spec = { ...relay, resume }
  for (const [path, body] of [
    ['/api/resume-relay', relay],
    ['/api/resume-relay', { ...spec, resume: [{ text: '' }] }],
    ['/api/run', { ...spec, resume: [{ text: 'x' }] }],
    ['/api/workflow', { ...spec, resume: [{ text: 'x' }] }],
  ]) {
    const bad = await post(body, {}, path)
    assert.equal(bad.statusCode, 400)
    bad.resume()
  }
  assert.equal(calls.length, 0)
  const response = await post(spec, {}, '/api/resume-relay')
  assert.equal(response.statusCode, 200)
  const events = (await text(response))
    .trim()
    .split('\n')
    .map((r) => JSON.parse(r))
  assert.deepEqual(calls, ['agy'])
  assert.ok(events.filter((e) => !e.finished).every((e) => e.index === 1))
  const result = events.find((e) => e.final)
  assert.equal(result.output, resume[0].text + '\n\nrest of draft')
  assert.equal(result.inputTokens, 1024)
  assert.equal(result.outputTokens, 123)
  assert.ok(!JSON.stringify(events).includes('do not persist'))
})

async function localApi(t, clients, library, options) {
  const server = createApp(clients, library, options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.emit('shutdown')
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const base = 'http://127.0.0.1:' + server.address().port
  return (body = task, overrides = {}, path = '/api/run') =>
    new Promise((resolve, reject) => {
      const headers = {
        origin: base,
        'x-local-client': '1',
        'content-type': 'application/json',
        ...overrides,
      }
      const req = request(base + path, { method: 'POST', headers }, resolve)
      req.on('error', reject)
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
}

test('sync settings require the local origin, reject all custom endpoints, and control provider discovery', async (t) => {
  const urls = []
  const fetchImpl = async (url, options) => {
    urls.push(url)
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    return Response.json({ data: [{ id: 'new-model' }] })
  }
  const library = createCatalog({ file: null, fetchImpl })
  const clients = createConnections({ fetchImpl, routerModels: library.routerModels })
  await library.action({ action: 'settings', auto: false, accounts: false })
  await library.start(clients.refreshModels)
  const post = await localApi(t, clients, library)
  const connect = () => post({ provider: 'deepseek', apiKey: 'local-example-key' }, {}, '/api/connect')
  const settings = { action: 'settings', auto: false, accounts: true }
  const update = (body, headers = {}) => post(body, headers, '/api/catalog')
  assert.equal((await update(settings, { origin: 'https://foreign.invalid' })).statusCode, 403)
  assert.equal((await update(settings, { 'x-local-client': '0' })).statusCode, 403)
  assert.equal((await update({ ...settings, endpoint: 'https://foreign.invalid' })).statusCode, 400)
  assert.equal((await update({ action: 'key', apiKey: 'bad' })).statusCode, 400)
  assert.equal((await json(await connect())).client.accountModels, undefined)
  assert.equal(urls.length, 0)
  assert.equal((await json(await update(settings))).accounts, true)
  assert.equal((await json(await connect())).client.accountModels, undefined)
  assert.equal(urls.length, 0)
  const path = '/api/network/deepseek'
  const revision = clients.apiSettings('deepseek').settings.revision
  const { client } = await json(await post({ action: 'query', revision }, {}, path))
  assert.deepEqual(client.accountModels, ['new-model'])
  assert.deepEqual(urls, ['https://api.deepseek.com/models'])
  assert.doesNotMatch(JSON.stringify([library.snapshot(), client]), /local-example-key/)
})

test('a mixed relay can carry a large previous reply to exactly one automatic model', async (t) => {
  const invoke = t.mock.fn(async () => '已接收')
  const post = await localApi(t, { invoke })
  const spec = { ...task, prompt: '段'.repeat(50000), handoff: true }
  const accepted = await post(spec)
  assert.equal(accepted.statusCode, 200)
  assert.match(await text(accepted), /已接收/)
  assert.equal(invoke.mock.calls[0].arguments[0].prompt, spec.prompt)
  for (const input of [
    { ...spec, handoff: false },
    { ...spec, mode: 'parallel', steps: [...spec.steps, ...spec.steps] },
    { ...spec, prompt: '段'.repeat(400000) },
    { ...spec, steps: [{ provider: 'deepseekWeb' }] },
  ]) {
    const result = await post(input)
    assert.equal(result.statusCode, 400)
    result.resume()
  }
  assert.equal(invoke.mock.callCount(), 1)
})

test('requests require the local host, origin, client marker and JSON', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  for (const headers of [
    { host: 'other.invalid' },
    { origin: 'https://other.invalid' },
    { origin: '' },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-local-client': '' },
    { 'content-type': 'text/plain' },
  ]) {
    const res = await post(task, headers)
    assert.equal(res.statusCode, 403)
    assert.ok((await json(res)).error)
  }
  assert.equal(invoke.mock.callCount(), 0)
})

test('invalid JSON, oversized payloads and invalid models never reach the adapter', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  for (const invalid of [
    '{',
    { ...task, extra: 'x'.repeat(128 * 1024) },
    { ...task, steps: [{ provider: 'codex', model: '--exec' }] },
    { ...task, demo: 'false' },
  ]) {
    const res = await post(invalid)
    assert.equal(res.statusCode, 400)
    assert.ok((await json(res)).error)
  }
  assert.equal(invoke.mock.callCount(), 0)
})

test(
  'NDJSON streams running before completion and escapes multiline output',
  { timeout: 5000 },
  async (t) => {
    const answer = Promise.withResolvers()
    const post = await localApi(t, { invoke: () => answer.promise })
    const res = await post()
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'], /^application\/x-ndjson/)
    assert.equal(res.headers['cache-control'], 'no-store')
    const lines = createInterface({ input: res })[Symbol.asyncIterator]()
    assert.deepEqual(JSON.parse((await lines.next()).value), { index: 0, status: 'running' })
    const output = '第一行\n{"finished":true}'
    answer.resolve(output)
    assert.deepEqual(JSON.parse((await lines.next()).value), { index: 0, status: 'done', output })
    assert.deepEqual(JSON.parse((await lines.next()).value), { finished: true })
    assert.ok((await lines.next()).done)
  },
)

test('a disconnect cancels the active run and frees the busy slot', { timeout: 5000 }, async (t) => {
  const cancelled = Promise.withResolvers()
  let calls = 0
  const post = await localApi(t, {
    async invoke({ signal }) {
      if (++calls > 1) return '已恢复'
      await once(signal, 'abort')
      cancelled.resolve()
      throw signal.reason
    },
  })
  const active = await post()
  assert.equal(active.statusCode, 200)
  const busy = await post()
  assert.equal(busy.statusCode, 409)
  assert.ok((await json(busy)).error)
  assert.equal(calls, 1)
  active.destroy()
  await cancelled.promise
  const retry = await post()
  assert.equal(retry.statusCode, 200)
  assert.match(await text(retry), /已恢复/)
  assert.equal(calls, 2)
})

test('offline rehearsal finishes without dispatching any model', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  const res = await post({ ...task, demo: true })
  const events = (await text(res))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(invoke.mock.callCount(), 0)
  assert.equal(events[1].status, 'done')
  assert.match(events[1].output, /离线演练/)
  assert.deepEqual(events.at(-1), { finished: true })
})

test('login tells the user when to return to the server terminal', async (t) => {
  const post = await localApi(t, { openLogin: async () => 'terminal' })
  const response = await post({ provider: 'codex' }, {}, '/api/login')
  assert.deepEqual(await json(response), { ok: true, terminal: true })
})

test('workflow validates the plan before dispatch and refuses mismatched modes', async (t) => {
  const invoke = t.mock.fn()
  const post = await localApi(t, { invoke })
  const steps = [{ provider: 'codex' }, { provider: 'agy' }]
  const team = { lead: 0, reviewer: 1 }
  for (const malformed of [
    { mode: 'parallel', team: { lead: 0, reviewer: 2 } },
    { mode: 'parallel', team: { lead: '0', reviewer: 1 } },
    { mode: 'parallel', team, tokenLimit: 1024 },
    { mode: 'relay', team },
    { mode: 'relay', tokenLimit: -1 },
    { mode: 'relay', tokenLimit: 50000 },
    { mode: 'relay' },
  ]) {
    const res = await post({ ...task, steps, ...malformed }, {}, '/api/workflow')
    assert.equal(res.statusCode, 400)
    res.resume()
  }
  assert.equal(invoke.mock.callCount(), 0)
})

test(
  'discussion endpoint rejects legacy inputs, broadcasts each web reply only in the next round, then reviews',
  { timeout: 6000 },
  async (t) => {
    const prompts = []
    const post = await localApi(t, {
      invoke: async ({ prompt }) => {
        prompts.push(prompt)
        return [
          '{"tasks":[{"id":1,"task":"甲"},{"id":2,"task":"乙"}]}',
          '本机提案',
          '本机回应一',
          '本机回应二',
          '最终检验',
        ][prompts.length - 1]
      },
    })
    const discussion = (rounds) =>
      post(
        {
          ...task,
          mode: 'parallel',
          team: { lead: 0, reviewer: 0, rounds },
          steps: [{ provider: 'codex' }, { provider: 'moonshotWeb' }],
        },
        {},
        '/api/discussion',
      )
    for (const invalid of [undefined, 0, -1, 4, 1.5, '2', null]) {
      const bad = await discussion(invalid)
      assert.equal(bad.statusCode, 400)
      bad.resume()
    }
    assert.equal(prompts.length, 0)
    const stream = await discussion(2)
    assert.equal(stream.statusCode, 200)
    const events = []
    const handoffs = []
    for await (const line of createInterface({ input: stream })) {
      const event = JSON.parse(line)
      events.push(event)
      if (event.status !== 'handoff') continue
      handoffs.push(event)
      const output = { 2: '网页提案', 4: '网页回应一', 6: '网页回应二' }[event.index]
      const res = await post({ ticket: event.ticket, output }, {}, '/api/reply')
      assert.equal(res.statusCode, 200)
      res.resume()
    }
    assert.deepEqual(
      handoffs.map((e) => e.index),
      [2, 4, 6],
    )
    assert.doesNotMatch(handoffs[0].webPrompt, /本机提案/)
    assert.match(handoffs[1].webPrompt, /本机提案/)
    assert.doesNotMatch(handoffs[1].webPrompt, /本机回应一/)
    assert.match(handoffs[2].webPrompt, /本机回应一/)
    assert.match(prompts[2], /网页提案/)
    assert.match(prompts[3], /网页回应一/)
    assert.doesNotMatch(prompts[3], /网页回应二/)
    assert.match(prompts[4], /网页回应二/)
    assert.match(prompts[4], /本机回应二/)
    assert.equal(events.filter((e) => e.status === 'done').length, 8)
    assert.equal(events.at(-2).index, 7)
    assert.equal(events.at(-2).final, true)
    assert.equal(events.at(-1).finished, true)
  },
)

test(
  'live route sends public partial text before completion and broadcasts only finished messages',
  { timeout: 6000 },
  async (t) => {
    const release = Promise.withResolvers()
    const calls = []
    const post = await localApi(
      t,
      {
        invoke: async ({ prompt, model, onDelta }) => {
          calls.push(prompt)
          if (calls.length === 1) {
            assert.equal(onDelta, undefined)
            return '{"tasks":[{"id":1,"task":"体验"},{"id":2,"task":"设计"}]}'
          }
          onDelta('预览' + model)
          if (!prompt.includes('sequence')) await release.promise
          return '完整回答' + model
        },
      },
      undefined,
      {
        // This barrier waits for two partial results before releasing either model.
        // A low-memory host may otherwise correctly dispatch just one at a time.
        resources: () => ({ cores: 2, freeBytes: 2 * 1024 ** 3 }),
      },
    )
    const live = (rounds, live) =>
      post(
        {
          mode: 'parallel',
          prompt: '共同讨论',
          steps: [
            { provider: 'codex', model: 'one' },
            { provider: 'codex', model: 'two' },
          ],
          team: { lead: 0, reviewer: 1, rounds, live },
        },
        {},
        '/api/live',
      )
    for (const args of [
      [0, true],
      [2, 'yes'],
      [2, false],
      [undefined, true],
    ]) {
      const bad = await live(...args)
      assert.equal(bad.statusCode, 400)
      bad.resume()
    }
    assert.equal(calls.length, 0)
    const res = await live(1, true)
    const progress = []
    for await (const line of createInterface({ input: res })) {
      const event = JSON.parse(line)
      progress.push(event)
      if (event.delta && progress.filter((e) => e.delta).length === 2) {
        assert.equal(calls.length, 3)
        release.resolve()
      }
    }
    assert.equal(progress.filter((e) => e.delta).length, 5)
    assert.equal(progress.filter((e) => e.sequence).length, 4)
    assert.ok(calls.slice(3).every((p) => p.includes('完整回答') && !p.includes('预览')))
    assert.equal(progress.at(-2).output, '完整回答two')
    assert.equal(progress.at(-2).final, true)
    assert.ok(progress.at(-1).finished)
  },
)

test('budget-aware HTTP route rejects unbounded runs and enforces one review for a large group', async (t) => {
  const prompts = []
  const post = await localApi(t, {
    invoke: async ({ prompt, model }) => {
      prompts.push(prompt)
      return '答复 ' + model + ' / ' + prompts.length
    },
  })
  const request = (callBudget) =>
    post(
      {
        mode: 'parallel',
        prompt: '讨论校园开放日',
        steps: Array.from({ length: 9 }, (_, i) => ({ provider: 'codex', model: 'm-' + i })),
        team: { lead: 3, reviewer: 8, live: true, rounds: 3, callBudget },
      },
      {},
      '/api/live-budget',
    )
  for (const limit of [undefined, 10, '13', 11.5]) {
    const res = await request(limit)
    assert.equal(res.statusCode, 400)
    res.resume()
  }
  assert.equal(prompts.length, 0)
  const res = await request(14)
  assert.equal(res.statusCode, 200)
  const rows = []
  for await (const line of createInterface({ input: res })) {
    const event = JSON.parse(line)
    if (!event.finished) rows[event.index] = event
  }
  assert.equal(prompts.length, 14)
  assert.equal(prompts.filter((p) => p.includes('你负责最终检验')).length, 1)
  assert.equal(rows.filter((r) => r.attempted).length, 14)
  assert.equal(rows.at(-1).final, true)
  assert.match(rows.at(-1).output, /m-8/)
  assert.match(rows.at(-1).note, /调用预算/)
})

test('web replies belong to one stage only and reach the intended reviewer', { timeout: 6000 }, async (t) => {
  const prompts = []
  const post = await localApi(t, {
    invoke: async ({ prompt }) => {
      prompts.push(prompt)
      return prompts.length === 1 ? '模型报告' : '检验完毕'
    },
  })
  const res = await post(
    {
      ...task,
      mode: 'parallel',
      team: { lead: 0, reviewer: 1 },
      steps: [{ provider: 'moonshotWeb' }, { provider: 'codex' }],
    },
    {},
    '/api/workflow',
  )
  assert.equal(res.statusCode, 200)
  const events = []
  for await (const line of createInterface({ input: res })) {
    const event = JSON.parse(line)
    events.push(event)
    if (event.status !== 'handoff') continue
    assert.ok(event.ticket)
    const reply = (output, headers = {}) => post({ ticket: event.ticket, output }, headers, '/api/reply')
    const denied = await reply('替换', { origin: 'https://foreign.invalid' })
    assert.equal(denied.statusCode, 403)
    denied.resume()
    const bad = await reply(' ')
    assert.equal(bad.statusCode, 400)
    bad.resume()
    const output =
      event.index === 0
        ? JSON.stringify({
            tasks: [
              { id: 1, task: '找例子' },
              { id: 2, task: '写短诗' },
            ],
          })
        : '网页报告'
    const ok = await reply(output)
    assert.equal(ok.statusCode, 200)
    ok.resume()
    const replay = await reply(output)
    assert.equal(replay.statusCode, 409)
    replay.resume()
  }
  assert.deepEqual(
    events.filter((e) => e.ticket).map((e) => e.index),
    [0, 1],
  )
  assert.match(prompts[0], /写短诗/)
  assert.match(prompts[1], /网页报告/)
  assert.match(prompts[1], /模型报告/)
  assert.equal(events.at(-2).output, '检验完毕')
  assert.equal(events.at(-2).final, true)
  assert.equal(events.at(-1).finished, true)
})

test(
  'a finished short answer skips every reserve, and cancelled manual waits release the server',
  { timeout: 6000 },
  async (t) => {
    const invoke = t.mock.fn(async ({ tokenLimit }) => ({
      text: '完成',
      outputTokens: 2,
      limitApplied: tokenLimit === 512,
    }))
    const post = await localApi(t, { invoke })
    const run = (first) =>
      post(
        { ...task, mode: 'relay', tokenLimit: 512, steps: [{ provider: first }, { provider: 'agy' }] },
        {},
        '/api/workflow',
      )
    const waiting = await run('deepseekWeb')
    const lines = createInterface({ input: waiting })[Symbol.asyncIterator]()
    await lines.next()
    const { ticket } = JSON.parse((await lines.next()).value)
    assert.ok(ticket)
    waiting.destroy()
    await once(waiting, 'close')
    const stale = await post({ ticket, output: '迟到的答复' }, {}, '/api/reply')
    assert.equal(stale.statusCode, 409)
    stale.resume()
    const completed = await run('codex')
    const states = (await text(completed))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(states[1].final, true)
    assert.equal(states[1].outputTokens, 2)
    assert.equal(states[1].limitApplied, true)
    assert.equal(states[2].status, 'skipped')
    assert.equal(invoke.mock.callCount(), 1)
  },
)

test('login rejects foreign origins and limits repeated launches', async (t) => {
  const openLogin = t.mock.fn()
  const post = await localApi(t, { openLogin })
  const login = (headers) => post({ provider: 'codex' }, headers, '/api/login')
  const foreign = await login({ origin: 'https://other.invalid' })
  assert.equal(foreign.statusCode, 403)
  foreign.resume()
  const override = await post({ provider: 'codex', command: 'arbitrary' }, {}, '/api/login')
  assert.equal(override.statusCode, 400)
  override.resume()
  assert.deepEqual(await json(await login()), { ok: true })
  const retry = await login()
  assert.equal(retry.statusCode, 429)
  retry.resume()
  assert.deepEqual(
    openLogin.mock.calls.map((c) => c.arguments),
    [['codex']],
  )
})
