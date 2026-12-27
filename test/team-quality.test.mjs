import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluate, score } from '../scripts/evaluate-team.mjs'

const measured = {
  caseId: 'task-1',
  strategy: 'single',
  calls: 1,
  elapsedMs: 40,
  inputTokens: 21,
  outputTokens: 8,
  usd: 0,
  claims: [
    { id: 'a', before: 'wrong', after: 'right', disputed: true, sources: 2 },
    { id: 'b', before: 'wrong', after: 'unknown', disputed: true, sources: 0 },
    { id: 'c', before: 'right', after: 'wrong', disputed: false, sources: 0 },
    { id: 'd', before: 'right', after: 'right', disputed: true, sources: 0 },
  ],
}

test('quality scores use separate denominators, checked sources, and visible missing measurements', () => {
  const [a] = score([measured])
  assert.deepEqual(a.corrected, [1, 2])
  assert.deepEqual(a.introduced, [1, 2])
  assert.deepEqual(a.resolved, [1, 3])
  assert.deepEqual(a.supported, [1, 4])
  assert.deepEqual(a.corroborated, [1, 4])
  assert.equal(a.unknown, 1)
  assert.equal(a.usd, 0)
  const [b] = score([measured, { ...measured, caseId: 'task-2', usd: null, outputTokens: null }])
  assert.equal(b.calls, 2)
  assert.equal(b.elapsedMs, 80)
  assert.equal(b.inputTokens, 42)
  assert.equal(b.outputTokens, null)
  assert.equal(b.usd, null)
  const [c] = score([{ ...measured, claims: [measured.claims[2]] }])
  assert.deepEqual(c.corrected, [0, 0])
  assert.deepEqual(c.resolved, [0, 0])
})

test('reject mismatched tasks, duplicate samples, different baselines and invalid labels', () => {
  const peer = { ...measured, strategy: 'independent' }
  assert.equal(score([measured, peer]).length, 2)
  for (const records of [
    [],
    [measured, measured],
    [measured, { ...peer, caseId: 'other' }],
    [measured, { ...peer, claims: measured.claims.slice(1) }],
    [measured, { ...peer, claims: [...measured.claims].reverse() }],
    [measured, { ...peer, claims: peer.claims.map((c) => ({ ...c, id: c.id + '1' })) }],
    [{ ...peer, claims: [peer.claims[0], peer.claims[0]] }],
    [{ ...peer, calls: -1 }],
    [{ ...peer, elapsedMs: NaN }],
    [{ ...peer, claims: [{ id: 'a', before: 'wrong', after: 'right', disputed: 'no', sources: 0 }] }],
    [{ ...peer, claims: [{ id: 'a', before: 'wrong', after: 'right', disputed: false, sources: -1 }] }],
  ])
    assert.throws(() => score(records))
})

test('local labels produce an aggregate report without exposing individual records', () => {
  const script = fileURLToPath(new URL('../scripts/evaluate-team.mjs', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'concentus-labels-'))
  const path = join(dir, '匿名 标注.json')
  try {
    writeFileSync(path, '\ufeff' + JSON.stringify([measured]))
    const output = execFileSync(process.execPath, [script, '--records', path, '--json'], { encoding: 'utf8' })
    assert.deepEqual(JSON.parse(output), { kind: 'human-labels', summary: score([measured]) })
  } finally {
    unlinkSync(path)
    rmdirSync(dir)
  }
})

test('offline replay compares the same tasks, stays under budget and preserves the late counterexample', async () => {
  const { rows, summary, tokens, checks } = await evaluate()
  if (existsSync(new URL('../node_modules/gpt-tokenizer/package.json', import.meta.url)))
    assert.equal(tokens, 'o200k_base estimates')
  assert.deepEqual(
    summary.map((s) => s.strategy),
    ['single', 'baseline', 'independent', 'auto'],
  )
  assert.equal(rows.length, 32)
  for (const row of rows) {
    assert.ok(row.elapsedMs >= 0)
    if (tokens !== null) assert.ok(row.inputTokens > 0 && row.outputTokens > 0)
    else assert.deepEqual([row.inputTokens, row.outputTokens], [null, null])
    assert.ok(row.calls <= row.limit)
    assert.equal(row.usd, null)
    assert.equal(row.reviews, row.models === 1 ? 0 : 1)
    if (row.strategy === 'single') assert.equal(row.calls, 1)
    if (row.strategy === 'independent' || row.strategy === 'auto') {
      assert.equal(row.early, 0)
      assert.equal(row.steeredDrafts, 0)
    }
  }
  const find = (caseId, strategy) => rows.find((row) => row.caseId === caseId && row.strategy === strategy)
  assert.equal(find('late', 'baseline').lateReaders, 0)
  assert.equal(find('late', 'baseline').early, 2)
  assert.ok(find('late', 'independent').lateReaders > 0)
  assert.ok(find('late', 'auto').lateReaders > 0)
  assert.equal(find('anchor', 'baseline').steeredDrafts, 3)
  assert.equal(find('anchor', 'independent').claims[0].after, 'right')
  assert.equal(find('direct', 'auto').calls, 1)
  assert.equal(find('supported', 'auto').calls, 3)
  assert.equal(find('supported', 'auto').matchedDocuments, 1)
  assert.equal(find('late', 'auto').models, 3)
  assert.ok(find('unsupported', 'independent').challenges > 0)
  assert.ok(find('unsupported', 'auto').challenges > 0)
  const [, baseline, independent, auto] = summary
  assert.deepEqual(baseline.introduced, [1, 5])
  for (const arm of [independent, auto]) {
    assert.deepEqual(arm.introduced, [0, 5])
    assert.deepEqual(arm.corrected, [2, 2])
    assert.deepEqual(arm.corroborated, [1, 8])
    assert.equal(arm.unknown, 1)
    const { strategy } = arm
    assert.equal(find('two-records', strategy).claims[0].sources, 2)
    assert.equal(find('two-records', strategy).matchedDocuments, 2)
    assert.equal(find('reprint', strategy).claims[0].sources, 1)
    assert.equal(find('reprint', strategy).matchedDocuments, 1)
    assert.equal(find('unresolved', strategy).claims[0].after, 'unknown')
    assert.equal(find('unresolved', strategy).claims[0].sources, 0)
    assert.equal(find('unresolved', strategy).matchedDocuments, 2)
    assert.equal(find('unsupported', strategy).claims[0].before, 'wrong')
    assert.equal(find('unsupported', strategy).claims[0].after, 'right')
  }
  assert.equal(find('two-records', 'single').claims[0].sources, 1)
  assert.equal(find('unresolved', 'single').claims[0].after, 'unknown')
  assert.deepEqual(Object.fromEntries(checks.map((c) => [c.id, c.calls])), {
    translation: 1,
    question: 1,
    negation: 1,
    'explicit-json': 2,
    'quoted-shared': 1,
    'quoted-assigned': 1,
    'provider-cutoff': 2,
  })
  assert.ok(checks.every((c) => c.passed))
  if (tokens === null) assert.ok(summary.every((s) => s.inputTokens === null && s.outputTokens === null))
  assert.ok(auto.calls < independent.calls)
})
