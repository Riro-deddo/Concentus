import test from 'node:test'
import assert from 'node:assert/strict'
import { validate, execute } from '../server/engine.mjs'
import { runMixed } from '../shared/web-tasks.mjs'
import { comparisonRequest } from '../shared/task-checkpoint.mjs'
import { prepareTaskBudget } from '../server/task-budget.mjs'
import { allocateMaterials } from '../shared/materials.mjs'
import { runTotals } from '../shared/execution-log.mjs'

test('a rejected attachment recheck never counts as a second call, with or without a budget', async () => {
  for (const limits of [undefined, { calls: 2 }]) {
    const spec = validate({
      mode: 'relay',
      prompt: 'Continue',
      steps: ['a', 'b'].map((model) => ({ provider: 'codex', model })),
      tokenLimit: 4096,
      sharedMaterial: 'fixture',
      limits,
    })
    let calls = 0
    const results = []
    const started = []
    await execute(spec, {
      executionDetails: true,
      signal: new AbortController().signal,
      emit(event) {
        results[event.index] = event
        if (event.status === 'running') started.push(event.index)
      },
      checkMaterials() {
        if (calls) throw Error('connection changed')
      },
      async invoke() {
        calls++
        return { text: 'draft', limited: true }
      },
    })
    assert.equal(calls, 1)
    assert.deepEqual(started, [0])
    assert.equal(results[0].attempted, true)
    assert.equal(results[1].status, 'error')
    assert.equal(results[1].attempted, false)
    const totals = runTotals({ ...spec, results, budget: results[1].budget }, spec.steps)
    assert.equal(totals.attempts, 1)
    assert.equal(totals.unknown, 1)
  }
})

const steps = [
  { provider: 'codex', model: 'one', material: 'private A' },
  { provider: 'ollama', model: 'two', material: 'private B' },
]
const source = { mode: 'parallel', prompt: 'Hello', sharedMaterial: 'common text', steps }
async function collect(input) {
  const calls = []
  await execute(validate(input), {
    signal: new AbortController().signal,
    emit() {},
    async invoke({ model, prompt }) {
      calls.push([model, prompt])
      return 'answer'
    },
  })
  return calls
}
test('attachment extraction stays local unless assigned and never follows reordered recipients', () => {
  const local = { name: 'credential', text: 'do_not_send', to: '' }
  const file = { name: 'quote.md', text: 'hi', to: 'two' }
  const items = allocateMaterials([local, file, { name: 'file', text: 'all', to: '*' }], ['one', 'two'])
  assert.doesNotMatch(JSON.stringify(items), /credential|do_not_send/)
  assert.match(items.sharedMaterial, /all/)
  assert.equal(items.direct[0], undefined)
  assert.match(items.direct[1], /quote.md/)
  assert.throws(() => allocateMaterials([file], ['one']))
})
test('attachment headers keep just the base name while preserving the selected content', () => {
  const text = 'User-provided text /sample/path'
  for (const name of [
    'C:\\Users\\sample\\report.txt',
    '\\\\server\\share\\report.txt',
    '/Users/sample/report.txt',
    'folder/nested\\report.txt',
    'C:report.txt',
    'report.txt',
  ]) {
    const { direct, sharedMaterial } = allocateMaterials(
      [
        { name, text, to: '*' },
        { name, text, to: 'one' },
      ],
      ['one'],
    )
    assert.equal(sharedMaterial, '[report.txt]\n' + text)
    assert.equal(direct[0], sharedMaterial)
  }
})
test('independent recipients and retries never receive another step’s material', async () => {
  const calls = await collect(source)
  assert.equal(calls.length, 2)
  for (const [model, prompt] of calls) {
    assert.match(prompt, /common text/)
    assert.ok(prompt.includes(model === 'one' ? 'private A' : 'private B'))
    assert.ok(!prompt.includes(model === 'one' ? 'private B' : 'private A'))
  }
  const request = comparisonRequest(validate(source), [1])
  assert.equal(request.sharedMaterial, 'common text')
  assert.ok(!JSON.stringify(request).includes('private A'))
  const limited = { ...source, limits: { calls: 2 } }
  assert.notEqual(
    prepareTaskBudget(validate(limited), {}).stamp,
    prepareTaskBudget(validate({ ...limited, sharedMaterial: 'different' }), {}).stamp,
  )
})
test('team inputs are scoped per dispatch and relay includes its assigned material', async () => {
  const calls = await collect({ ...source, team: { lead: 0, reviewer: 1 } })
  assert.ok(calls.length >= 3)
  for (const [model, prompt] of calls) {
    assert.ok(prompt.includes('common text'))
    assert.ok(prompt.includes(model === 'one' ? 'private A' : 'private B'))
    assert.ok(!prompt.includes(model === 'one' ? 'private B' : 'private A'))
  }
  const relay = await collect({ ...source, mode: 'relay', tokenLimit: 4096 })
  assert.match(relay[0][1], /private A/)
  assert.doesNotMatch(relay[0][1], /private B/)
})
test('mixed manual and automatic dispatch also isolates attachments', async () => {
  const manual = [],
    automatic = []
  const input = { ...source, steps: [{ ...steps[0], provider: 'deepseekWeb' }, steps[1]] }
  await runMixed(
    input,
    new AbortController().signal,
    () => {},
    async (spec, signal, emit) => {
      automatic.push(spec)
      emit(0, { status: 'done', output: 'answer' })
    },
    async (_, text) => {
      manual.push(text)
      return 'accepted'
    },
  )
  assert.equal(manual.length, 1)
  assert.match(manual[0], /private A/)
  assert.doesNotMatch(manual[0], /private B/)
  assert.match(manual[0], /common text/)
  assert.doesNotMatch(JSON.stringify(automatic), /private A/)
  assert.equal(automatic[0].steps[0].material, 'private B')
  assert.equal(automatic[0].sharedMaterial, 'common text')
})
test('resuming a relay with only web steps left includes only their assigned and shared material', async () => {
  const prompts = []
  await runMixed(
    {
      ...source,
      mode: 'relay',
      tokenLimit: 4096,
      steps: [steps[0], { ...steps[1], provider: 'deepseekWeb', model: '' }],
      resume: [{ text: 'saved draft' }],
    },
    new AbortController().signal,
    () => {},
    () => assert.fail('the automatic step was completed'),
    async (index, prompt) => {
      prompts.push({ index, prompt })
      return 'answer'
    },
  )
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].index, 1)
  assert.match(prompts[0].prompt, /saved draft/)
  assert.match(prompts[0].prompt, /common text/)
  assert.match(prompts[0].prompt, /private B/)
  assert.doesNotMatch(prompts[0].prompt, /private A/)
})
test('browser-led discussion forwards shared material once and scopes directed material by speaker', async () => {
  const automatic = [],
    manual = []
  await runMixed(
    {
      ...source,
      team: { lead: 0, reviewer: 1, rounds: 1 },
      steps: [steps[0], { ...steps[1], provider: 'deepseekWeb', model: '' }],
    },
    new AbortController().signal,
    () => {},
    async (spec, signal, emit) => {
      automatic.push(spec)
      emit(0, { status: 'done', output: 'answer' })
    },
    async (_, prompt) => {
      manual.push(prompt)
      return 'answer'
    },
    false,
  )
  assert.ok(automatic.length && manual.length)
  for (const request of automatic) {
    assert.equal(request.sharedMaterial, 'common text')
    assert.equal(request.steps[0].material, 'private A')
    assert.doesNotMatch(request.prompt, /private [AB]|common text/)
  }
  for (const prompt of manual) {
    assert.match(prompt, /common text/)
    assert.match(prompt, /private B/)
    assert.doesNotMatch(prompt, /private A/)
  }
})
test('malformed, oversized and unsupported attachments fail before dispatch', () => {
  for (const sharedMaterial of [[], null, 3, '\0', '  ', 'x'.repeat(12001)])
    assert.throws(() => validate({ ...source, sharedMaterial }))
  assert.throws(() => validate({ ...source, steps: [steps[0], { ...steps[1], material: {} }] }))
  assert.throws(() => validate({ ...source, sharedMaterial: 'x'.repeat(11999) }))
})
test('switching a connection invalidates an attachment approval before and between calls', async (t) => {
  const { createApp } = await import('../server/http.mjs')
  let epoch = 0
  const sent = []
  const app = createApp({
    discover: async () => [
      { id: 'codex', status: 'ready', models: [] },
      { id: 'ollama', status: 'ready', models: [] },
    ],
    connectionRevision: () => epoch,
    async invoke({ prompt }) {
      sent.push(prompt)
      epoch++
      return 'response'
    },
  })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    app.closeAllConnections()
    app.close()
  })
  const base = 'http://127.0.0.1:' + app.address().port
  const headers = { 'X-Local-Client': '1', 'Content-Type': 'application/json', Origin: base }
  async function key() {
    const state = await (await fetch(base + '/api/clients', { headers })).json()
    assert.equal(typeof state.materialKey, 'string')
    return state.materialKey
  }
  const request = (materialKey) =>
    fetch(base + '/api/workflow', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...source, materialKey, team: { lead: 0, reviewer: 1 } }),
    })
  const prior = await key()
  epoch++
  assert.equal((await request(prior)).status, 400)
  assert.equal(sent.length, 0)
  const response = await request(await key())
  assert.equal(response.status, 200)
  const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
  const blocked = events.filter((event) => event.error?.includes('连接已变化'))
  assert.ok(blocked.length > 0)
  for (const event of blocked) assert.equal(event.attempted, false)
  assert.equal(sent.length, 1)
  assert.match(sent[0], /private A/)
})
