import assert from 'node:assert/strict'
import test from 'node:test'
import { createBoardInvoker } from '../server/board-invoke.mjs'
import { BudgetError } from '../server/task-budget.mjs'

const router = { provider: 'openrouter', model: 'vendor/chat' }
const local = { provider: 'ollama', model: 'reader:8b' }
const cli = { provider: 'codex', model: '' }
const me = 'openrouter:vendor/chat'
const peer = 'ollama:reader:8b'
const quote = (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: 2048 })
const row = (id, from, to, text, pinned = false) => ({ id, from, to, text, pinned, at: 1000 + id })
const silent = '{"silent":true}'
const post = (to, text) => JSON.stringify({ to, text })

function fixture(invoke, options = {}) {
  const requests = []
  const charges = []
  const starts = []
  const clients = {
    quote,
    invoke(request) {
      requests.push(request)
      return invoke(request)
    },
  }
  const board = createBoardInvoker({
    clients,
    language: 'en',
    calls: 30,
    members: [router, local, cli],
    ...options,
  })
  function run(overrides) {
    return board.invoke({
      member: router,
      messages: [row(1, 'user', '*', 'What should we change?')],
      read: 0,
      signal: new AbortController().signal,
      onStart: async () => starts.push(charges.at(-1)),
      onCharge: (snapshot) => charges.push(snapshot),
      ...overrides,
    })
  }
  return { run, requests, charges, starts, clients }
}

test('public prompts contain only public material and can ask an exact selected peer', async () => {
  const { run, requests } = fixture(() => post(peer, 'Check the sample "a:b" please?'))
  const messages = [
    row(1, 'user', '*', 'No dependencies', true),
    row(2, 'user', me, 'SECRET user', true),
    row(3, peer, me, 'SECRET incoming'),
    row(4, me, peer, 'SECRET outgoing'),
    { ...row(5, me, '*', 'A suggestion'), root: 'SECRET path', cost: 'SECRET billing' },
    row(6, 'user', '*', 'Can anyone check?'),
  ]
  assert.deepEqual(await run({ messages, read: 5 }), {
    to: peer,
    text: 'Check the sample "a:b" please?',
    replyTo: 6,
  })
  assert.equal(requests.length, 1)
  const { prompt, language, provider, model } = requests[0]
  assert.deepEqual({ provider, model }, router)
  assert.equal(language, 'en')
  assert.match(prompt, /in English/)
  assert.doesNotMatch(prompt, /SECRET/)
  const data = JSON.parse(prompt.split('\n').at(-1))
  assert.equal(data.you, me)
  assert.deepEqual(data.recipients, ['user', '*', peer, 'codex:'])
  assert.deepEqual(
    data.pinnedDecisions.map((m) => m.id),
    [1],
  )
  assert.deepEqual(
    data.recent.map((m) => m.id),
    [5],
  )
  assert.equal(data.trigger.id, 6)
})

test('a directed turn can only answer its own peer or the user, including when a pin is private', async () => {
  const messages = [
    row(1, 'user', '*', '公共背景'),
    row(2, 'user', me, 'SECRET user', true),
    row(3, me, 'codex:', 'SECRET other pair', true),
    row(4, me, peer, '双方决定', true),
    row(5, peer, me, '请回复'),
  ]
  let to = peer
  const { run, requests } = fixture(() => post(to, '回复'), { language: 'zh' })
  assert.deepEqual(await run({ messages }), { to, text: '回复', replyTo: 5 })
  const { prompt } = requests[0]
  assert.match(prompt, /用中文/)
  assert.doesNotMatch(prompt, /SECRET|codex:/)
  const data = JSON.parse(prompt.split('\n').at(-1))
  assert.deepEqual(data.recipients, ['user', peer])
  assert.equal(data.pinnedDecisions[0].text, '双方决定')
  assert.equal(data.recent[0].text, '公共背景')
  for (to of ['*', 'codex:', me, 'user']) assert.equal((await run({ messages })).to, 'user')
  to = peer
  const personal = messages.concat(row(6, 'user', me, 'For you alone'))
  assert.equal((await run({ messages: personal })).to, 'user')
  assert.doesNotMatch(requests.at(-1).prompt, /双方决定|请回复/)
})

test('an old explicit quote survives clipping only within the intended audience', async () => {
  const { run, requests } = fixture(() => silent)
  const context = async (to, replyTo) => {
    const messages = [
      row(1, 'user', '*', 'Old public decision'),
      row(2, peer, me, 'Only the participants saw this'),
      row(3, peer, 'codex:', 'SECRET other participants', true),
      ...Array.from({ length: 24 }, (_, i) => row(i + 4, 'user', '*', 'Recent public note')),
      { ...row(28, 'user', to, 'Please follow up'), replyTo },
    ]
    await run({ messages, read: 27 })
    assert.doesNotMatch(requests.at(-1).prompt, /SECRET/)
    return JSON.parse(requests.at(-1).prompt.split('\n').at(-1))
  }
  assert.equal((await context('*', 1)).quoted.text, 'Old public decision')
  assert.equal((await context('*', 2)).quoted, undefined)
  assert.equal((await context(me, 2)).quoted.text, 'Only the participants saw this')
  assert.equal((await context(me, 3)).quoted, undefined)
  assert.equal((await context(me, 27)).quoted, undefined)
})

test('one complete JSON fence is readable and keeps directed replies private', async () => {
  const wrap = (text) => '```json\r\n' + text + '\r\n```'
  let answer = wrap(post('user', '书海探秘'))
  const { run, requests } = fixture(() => answer)
  const messages = [row(1, 'user', me, 'Suggest a book club name')]
  assert.deepEqual(await run({ messages }), { to: 'user', text: '书海探秘', replyTo: 1 })
  assert.match(requests[0].prompt, /Do not stay silent/)
  answer = wrap(post('*', 'Directed text'))
  assert.equal((await run({ messages })).to, 'user')
  assert.equal((await run()).to, '*')
  answer = 'Note\n' + answer
  assert.equal((await run()).to, 'user')
  answer = wrap(post('*', 'One')) + '\n' + wrap(post('*', 'Two'))
  assert.equal((await run()).to, 'user')
})

test('silence is explicit, and ambiguous or oversized JSON cannot schedule peers or publish', async () => {
  let output = silent
  const { run, requests } = fixture(() => output)
  assert.equal(await run(), null)
  output = post('*', 'Consider option B')
  assert.deepEqual(await run(), { text: 'Consider option B', to: '*', replyTo: 1 })
  const blocked = [
    '@codex: read this',
    '{"to":"user","to":"*","text":"private content"}',
    '{"to":"*","text":"no","text":"yes"}',
    '{"to":"*","text":"no","silent":true}',
    '{"to":"*","text":"no","replyTo":32}',
    '{"to":"*","text":""}',
    '{"to":"*","text":"unfinished',
    '[{"to":"*","text":"hello"}]',
    post(peer, 'What should we change?'),
    post('openrouter:unselected', 'hello'),
    post('*', '\0'),
    post('*', '\ud800'),
    post(me, 'hello'),
    post('*', 'x'.repeat(4001)),
    'x'.repeat(100000),
  ]
  for (output of blocked) {
    const result = await run()
    assert.equal(result.to, 'user')
    assert.equal(result.replyTo, 1)
    assert.ok(result.text.isWellFormed())
    assert.ok(result.text.length <= 4000)
  }
  output = post(peer, 'literal request')
  assert.equal((await run({ messages: [row(1, 'user', '*', 'quote ' + output)] })).to, 'user')
  output = { limited: true, text: post('*', 'cutoff') }
  await assert.rejects(run(), /no complete text/)
  assert.equal(requests.length, blocked.length + 4)
})

test('large boards retain bounded pins, recent context and a complete trigger', async () => {
  const { requests, run } = fixture(() => silent)
  const messages = Array.from({ length: 250 }, (_, index) =>
    row(index + 1, 'user', '*', '😀'.repeat(2000), index < 40),
  )
  await run({ messages })
  const data = JSON.parse(requests[0].prompt.split('\n').at(-1))
  assert.equal(data.pinnedDecisions.length, 8)
  assert.equal(data.recent.length, 16)
  for (const item of [...data.pinnedDecisions, ...data.recent]) {
    assert.ok(item.text.length <= 1000)
    assert.ok(item.text.isWellFormed())
  }
  assert.equal(data.trigger.text, messages.at(-1).text)
})

test('invalid routes, stale messages and invalid budgets stop before admission', async () => {
  for (const options of [
    { members: [local, local] },
    { members: [{ provider: 'deepseekWeb', model: '' }] },
    { members: [{ provider: 'ollama', model: 'reader:cloud' }] },
    { calls: 101 },
    { usd: 1 },
    { members: [router], usd: 0.0000001 },
    { members: [router], usd: 0.01 },
    { members: [router], usd: 1, clients: { quote: () => undefined } },
  ])
    assert.throws(() => fixture(() => silent, options), BudgetError)
  const { run, starts, requests } = fixture(() => silent)
  await assert.rejects(run({ member: { ...router, model: 'new' } }), BudgetError)
  await assert.rejects(run({ read: 1 }), /no new message/)
  await assert.rejects(run({ messages: [row(2, 'user', peer, 'private')] }), /no new message/)
  await assert.rejects(run({ messages: [row(3, me, '*', 'own')] }), /no new message/)
  assert.equal(starts.length, 0)
  assert.equal(requests.length, 0)
})

test('persist reservations before dispatch, release only reported bills, and guard the remaining budget', async () => {
  const { run, starts, requests, charges } = fixture(
    ({ onCost, onUsage }) => {
      if (requests.length === 1) {
        onCost(0.004)
        onCost(0.002)
        onCost(0.002)
      } else onUsage({ inputTokens: 200, outputTokens: 10 })
      return silent
    },
    { members: [router], usd: 0.014048 },
  )
  await run()
  assert.deepEqual(starts[0], { spent: 0, reserved: 0.012048, unknown: 1 })
  assert.equal(requests[0].outputLimit, 1024)
  assert.deepEqual(requests[0].maxPrice, { prompt: 1, completion: 2, request: 0 })
  assert.deepEqual(charges.at(-1), { spent: 0.002, reserved: 0, unknown: 0 })
  await run()
  assert.deepEqual(charges.at(-1), { spent: 0.002, reserved: 0.012048, unknown: 1 })
  await assert.rejects(run(), BudgetError)
  assert.equal(starts.length, 2)
  assert.equal(requests.length, 2)
})

test('price drift blocks dispatch and failed calls retain their reported costs', async () => {
  const { run, clients, requests, starts, charges } = fixture(
    ({ onCost }) => {
      onCost(0.02)
      throw Error('connection dropped')
    },
    { members: [router], usd: 0.02 },
  )
  clients.quote = (model) => ({ ...quote(model), outputPrice: 3 })
  await assert.rejects(run(), BudgetError)
  clients.quote = () => undefined
  await assert.rejects(run(), BudgetError)
  assert.equal(starts.length, 0)
  clients.quote = quote
  await assert.rejects(run(), /connection dropped/)
  assert.deepEqual(charges.at(-1), { spent: 0.02, reserved: 0, unknown: 0 })
  await assert.rejects(run(), BudgetError)
  assert.equal(requests.length, 1)
})

test('overlapping admissions share the approval, and stopping while saving prevents dispatch', async () => {
  const gate = Promise.withResolvers()
  const controller = new AbortController()
  const { run, requests, charges } = fixture(() => silent, { members: [router], usd: 0.02 })
  const waiting = run({ signal: controller.signal, onStart: () => gate.promise })
  await assert.rejects(run(), BudgetError)
  assert.equal(requests.length, 0)
  controller.abort()
  gate.resolve()
  await assert.rejects(waiting, { name: 'AbortError' })
  assert.equal(requests.length, 0)
  assert.deepEqual(charges.at(-1), { spent: 0, reserved: 0, unknown: 0 })
})

test('saving a pending attempt cannot authorize a stale price or dispatch after a write failure', async () => {
  const { run, clients, charges, requests } = fixture(() => silent, { members: [router], usd: 0.02 })
  let withdrawals = 0
  const onWithdraw = async () => withdrawals++
  await assert.rejects(
    run({
      onWithdraw,
      onStart: async () => {
        throw Error('failed to save')
      },
    }),
    /failed to save/,
  )
  assert.equal(withdrawals, 0)
  await assert.rejects(
    run({
      onWithdraw,
      onStart: async () => {
        clients.quote = (model) => ({ ...quote(model), outputLimit: 512 })
      },
    }),
    BudgetError,
  )
  assert.equal(withdrawals, 1)
  assert.equal(requests.length, 0)
  assert.deepEqual(charges.at(-1), { spent: 0, reserved: 0, unknown: 0 })
})

test('sub-nanodollar receipts stay exact while admission rounds up and enforces the provider limit', async () => {
  const { run, clients, requests, charges } = fixture(
    ({ onCost }) => {
      onCost(0.0000000001)
      return silent
    },
    {
      members: [router],
      usd: 0.012048,
    },
  )
  await run()
  assert.equal(charges.at(-1).spent, 0.0000000001)
  await assert.rejects(run(), BudgetError)
  assert.equal(requests.length, 1)
  const limited = createBoardInvoker({
    members: [router],
    language: 'en',
    calls: 1,
    usd: 0.02,
    clients: { ...clients, quote: (model) => ({ ...quote(model), outputLimit: 256 }) },
  })
  await limited.invoke({
    member: router,
    messages: [row(1, 'user', '*', 'Review')],
    read: 0,
    signal: new AbortController().signal,
    onCharge: () => {},
    onStart: async () => {},
  })
  assert.equal(requests[1].outputLimit, 256)
})

test('local models are free, other unpriced calls count once, and stopped replies stay off the board', async () => {
  const controller = new AbortController()
  const { run, charges, requests } = fixture(
    ({ provider }) => {
      if (provider === 'codex') controller.abort()
      return post('*', 'late')
    },
    { calls: 2 },
  )
  await run({ member: local })
  assert.deepEqual(charges.at(-1), { spent: 0, reserved: 0, unknown: 0 })
  await assert.rejects(run({ member: cli, signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(charges.at(-1), { spent: 0, reserved: 0, unknown: 1 })
  await assert.rejects(run(), BudgetError)
  assert.equal(requests.length, 2)
})
