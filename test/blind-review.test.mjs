import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { execute, validate } from '../server/engine.mjs'
import { workflow } from '../shared/workflow.mjs'

function council(count = 3, language = 'en') {
  return {
    mode: 'parallel',
    language,
    prompt: language === 'en' ? 'Plan a workshop.' : '设计一个工作坊。',
    steps: Array.from({ length: count }, (_, i) => ({
      provider: ['codex', 'agy', 'ollama'][i % 3],
      model: 'private-model-' + i,
      instruction: 'private-instruction-' + i,
    })),
    team: { lead: 1, reviewer: 0, rounds: 1, blind: true },
  }
}

async function run(spec, reply) {
  const calls = []
  const rows = []
  const completed = []
  await workflow(validate(spec), {
    signal: new AbortController().signal,
    call(args) {
      calls.push(args)
      return reply(args.index)
    },
    emit(event) {
      rows[event.index] = event
      if (event.status === 'done') completed.push(event.index)
    },
  })
  return { calls, rows, completed, states: rows.map((row) => row.status) }
}

// Only the last line carries model-provided reference material.
function packet(call) {
  return JSON.parse(call.prompt.split('\n').at(-1))
}

for (const language of ['zh', 'en']) {
  test(
    'blind review keeps drafts independent and sends only anonymous peer material in ' + language,
    async (t) => {
      // Force a nonidentity permutation without relying on a lucky shuffle.
      t.mock.method(Math, 'random', () => 0)
      const spec = council(3, language)
      const { calls, rows, completed } = await run(spec, async (index) => {
        if (index === 1) await setImmediate()
        if (!index) return 'criterion'
        if (index < 4) return { text: 'draft-' + index, outputTokens: 900 + index }
        return index === 7 ? 'verdict' : 'critique-' + index
      })
      assert.deepEqual(
        calls.map((c) => c.index),
        [0, 1, 2, 3, 4, 5, 6, 7],
      )
      assert.deepEqual(
        calls.map((c) => c.stepIndex),
        [1, 0, 1, 2, 0, 1, 2, 0],
      )
      for (const { prompt } of calls) {
        assert.ok(prompt.includes(spec.prompt))
        assert.doesNotMatch(prompt, /private-|\b(codex|agy|ollama)\b|outputTokens|stepIndex|#\d/i)
        if (language === 'en') assert.doesNotMatch(prompt, /\p{Script=Han}/u)
        else assert.match(prompt, /原始任务/)
      }
      assert.match(calls[0].prompt, language === 'en' ? /criteria/ : /标准/)
      assert.equal(new Set(calls.slice(1, 4).map((c) => c.prompt)).size, 1)
      assert.deepEqual(packet(calls[1]), { criteria: 'criterion' })
      assert.match(calls[1].prompt, language === 'en' ? /independent/ : /独立/)
      const drafts = rows.slice(1, 4).map(({ alias, output }) => ({ alias, text: output }))
      const labels = drafts.map((d) => d.alias)
      assert.deepEqual([...labels].sort(), ['A', 'B', 'C'])
      assert.notDeepEqual(labels, ['A', 'B', 'C'])
      const finishOrder = completed.slice(1, 4)
      assert.deepEqual(finishOrder, [2, 3, 1])
      assert.notDeepEqual(
        finishOrder.map((i) => rows[i].alias),
        ['A', 'B', 'C'],
      )
      const { answers, reviews, criteria } = packet(calls[7])
      assert.equal(criteria, 'criterion')
      assert.deepEqual(new Set(answers), new Set(drafts))
      assert.deepEqual([...reviews].sort(), ['critique-4', 'critique-5', 'critique-6'])
      for (const call of calls.slice(4, 7)) {
        const own = drafts[call.stepIndex]
        assert.ok(!call.prompt.includes(own.text))
        assert.doesNotMatch(call.prompt, /critique-/)
        const peers = packet(call)
        assert.equal(peers.criteria, criteria)
        assert.equal(peers.answers.length, 2)
        assert.deepEqual(new Set(peers.answers), new Set(answers.filter((a) => a.alias !== own.alias)))
        assert.deepEqual(Object.keys(peers).sort(), ['answers', 'criteria'])
      }
      assert.equal(rows[7].final, true)
      assert.equal(rows[7].output, 'verdict')
      assert.equal(rows[7].note, undefined)
    },
  )
}

test('a failed, skipped or provider-truncated opening stops all dependent calls', async () => {
  for (const criteria of [null, '', { text: 'partial', limited: true }, new Error('private-error')]) {
    const { calls, rows } = await run(council(2), () => {
      if (criteria instanceof Error) throw criteria
      return criteria
    })
    assert.equal(calls.length, 1)
    assert.equal(rows.length, 6)
    assert.equal(rows[0].status, criteria === null ? 'skipped' : 'error')
    assert.ok(rows.slice(1).every((row) => row.status === 'skipped' && /criteria/.test(row.note)))
    assert.ok(rows.every((row) => !row.final))
  }
})

test('zero valid drafts stop the task; a lone draft goes straight to the reviewer with a warning', async () => {
  for (const remaining of [null, 'survivor']) {
    const { calls, rows, states } = await run(
      council(),
      (i) =>
        ['rules', null, { limited: true, text: 'private-partial' }, remaining, null, null, null, 'checked'][
          i
        ],
    )
    assert.deepEqual(
      calls.map((c) => c.index),
      remaining ? [0, 1, 2, 3, 7] : [0, 1, 2, 3],
    )
    assert.deepEqual(states.slice(4, 7), ['skipped', 'skipped', 'skipped'])
    if (remaining) {
      assert.deepEqual(packet(calls.at(-1)), {
        criteria: 'rules',
        answers: [{ alias: rows[3].alias, text: 'survivor' }],
        reviews: [],
      })
      assert.equal(rows[7].final, true)
      assert.match(rows[7].note, /Peer review was skipped/)
    } else {
      assert.equal(rows[7].status, 'skipped')
      assert.equal(rows[7].final, undefined)
    }
  }
})

test('missing drafts never review others, failed critiques stay local, and a failed verdict is never final', async () => {
  for (const verdict of ['combined', '']) {
    const { calls, rows } = await run(council(3, 'zh'), (i) => {
      if (i === 2 || i === 4) throw Error('private-error')
      return ['rules', 'first', null, 'third', null, null, 'feedback', verdict][i]
    })
    assert.deepEqual(
      calls.map((c) => c.index),
      [0, 1, 2, 3, 4, 6, 7],
    )
    assert.deepEqual(packet(calls[4]).answers, [{ alias: rows[3].alias, text: 'third' }])
    assert.deepEqual(packet(calls[5]).answers, [{ alias: rows[1].alias, text: 'first' }])
    assert.equal(rows[5].status, 'skipped')
    assert.equal(rows[4].error, 'private-error')
    assert.doesNotMatch(JSON.stringify(calls), /private-error/)
    assert.deepEqual(packet(calls[6]).reviews, ['feedback'])
    if (verdict) {
      assert.equal(rows[7].final, true)
      assert.match(rows[7].note, /缺失/)
    } else {
      assert.equal(rows[7].status, 'error')
      assert.ok(!rows.some((r) => r.final))
    }
  }
})

test('large criteria, drafts and reviews are excerpted only in onward calls without splitting Unicode', async () => {
  const long = 'start' + '🎨'.repeat(40_000) + 'end'
  const { calls, rows } = await run(council(2), (i) => (i === 5 ? 'final' : long))
  assert.equal(calls.length, 6)
  assert.ok(rows.slice(0, 5).every((r) => r.output === long))
  const { criteria, answers, reviews } = packet(calls[5])
  const parts = [criteria, ...answers.map((d) => d.text), ...reviews]
  assert.ok(criteria.length <= 1600)
  assert.ok(parts.join('').length <= 64_000)
  for (const part of parts) {
    assert.match(part, /^start.*middle omitted.*end$/s)
    assert.ok(part.isWellFormed())
  }
  assert.equal(packet(calls[1]).criteria, criteria)
  assert.equal(packet(calls[3]).answers[0].text, answers[0].text)
  assert.match(rows[5].note, /long messages/)
})

test('engine routes 28 participants through exactly one blind round with labels beyond Z', async () => {
  const spec = validate(council(28))
  const calls = []
  const rows = []
  await execute(spec, {
    signal: new AbortController().signal,
    // Queue every call separately to catch accidental inclusion of earlier peer reviews.
    resources: () => ({ cores: 1, freeBytes: 0 }),
    emit(event) {
      rows[event.index] = event
    },
    invoke({ model, prompt }) {
      calls.push({ model, prompt })
      return (calls.length <= 29 ? 'answer ' : 'critique ') + calls.length
    },
  })
  assert.equal(calls.length, 58)
  assert.equal(calls[0].model, spec.steps[spec.team.lead].model)
  assert.equal(calls.at(-1).model, spec.steps[spec.team.reviewer].model)
  const labels = rows.slice(1, 29).map((r) => r.alias)
  assert.deepEqual(new Set(labels), new Set([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'AA', 'AB']))
  for (const { model, prompt } of calls.slice(29, 57)) {
    assert.doesNotMatch(prompt, /critique \d+/)
    const own = labels[spec.steps.findIndex((s) => s.model === model)]
    const { answers } = packet({ prompt })
    assert.equal(answers.length, 27)
    assert.ok(answers.every((d) => d.alias !== own))
  }
  assert.ok(rows[57].final)
})

test('blind review checks duplicate resolved routes while allowing different models, providers and offline demos', async () => {
  const spec = council(2)
  const first = spec.steps[0]
  const duplicate = { ...spec, steps: [first, { ...first, instruction: 'other' }] }
  assert.throws(() => validate(duplicate), /重复的型号/)
  assert.throws(
    () => validate({ ...spec, steps: spec.steps.map((s) => ({ ...s, provider: 'deepseekWeb' })) }),
    /重复的型号/,
  )
  assert.throws(
    () => validate({ ...spec, steps: [{ provider: 'codex' }, { provider: 'codex', model: '' }] }),
    /重复的型号/,
  )
  let calls = 0
  await assert.rejects(
    workflow(duplicate, {
      signal: new AbortController().signal,
      call: () => {
        calls++
      },
      emit() {},
    }),
    /重复的型号/,
  )
  assert.equal(calls, 0)
  assert.doesNotThrow(() => validate({ ...spec, steps: [first, { ...first, model: 'other' }] }))
  assert.doesNotThrow(() => validate({ ...spec, steps: [first, { ...first, provider: 'agy' }] }))
  assert.doesNotThrow(() => validate({ ...duplicate, demo: true }))
  assert.doesNotThrow(() => validate({ ...duplicate, team: { ...spec.team, blind: false } }))
})

test('invalid blind settings are rejected before any workflow call or server dispatch', async () => {
  const base = council(2)
  for (const patch of [
    { blind: 'true' },
    { blind: 1 },
    { blind: null },
    { rounds: undefined },
    { rounds: 0 },
    { rounds: 2 },
    { rounds: 1.5 },
    { live: true },
    { live: 'false' },
    { callBudget: 6 },
    { lead: -1 },
    { reviewer: 2 },
  ]) {
    const spec = { ...base, team: { ...base.team, ...patch } }
    assert.throws(() => validate(spec))
    let calls = 0
    await assert.rejects(
      workflow(spec, {
        signal: new AbortController().signal,
        call: () => {
          calls++
        },
        emit() {},
      }),
    )
    assert.equal(calls, 0)
  }
  const ordinary = validate({ ...base, team: { ...base.team, blind: false } })
  assert.deepEqual(ordinary.team, { lead: 1, reviewer: 0, rounds: 1 })
})
