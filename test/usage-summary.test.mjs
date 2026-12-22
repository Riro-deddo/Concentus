import assert from 'node:assert/strict'
import test from 'node:test'
import { usageReport, usageTableMarkdown } from '../shared/usage-summary.mjs'

const first = { provider: 'codex', model: 'example' }
const second = { provider: 'openrouter', model: 'example' }
const manual = { provider: 'web', model: '' }
const display = ({ provider, model }) => (model ? provider + ' · ' + model : provider)
const done = (inputTokens, outputTokens) => ({ status: 'done', inputTokens, outputTokens })

test('usage groups the opening, repeated routes, votes and verdict by provider and model', () => {
  const rows = [first, first, second, first, second, first]
  const run = {
    results: [
      done(100, 10),
      done(2400, 32),
      done(180, 12),
      { status: 'skipped', attempted: true, inputTokens: 5, outputTokens: 1 },
      { status: 'skipped' },
      done(100, 32),
    ],
  }
  const report = usageReport(run, rows, display, 'en')
  assert.equal(report.title, 'Token usage')
  assert.deepEqual(report.groups, [
    ['codex · example', '4', '2,605', '75'],
    ['openrouter · example', '1', '180', '12'],
  ])
  assert.deepEqual(report.total, ['Total', '5', '2,785', '87'])
  assert.doesNotMatch(report.help, /Fractions/)
  const chinese = usageReport(run, rows, display, 'zh')
  assert.equal(chinese.title, 'Token 用量')
  assert.deepEqual(chinese.columns, ['渠道与模型', '步骤', '输入', '输出'])
  assert.deepEqual(chinese.total, ['合计', '5', '2,785', '87'])
})

test('unknown input or output is distinct from zero, with coverage for each field', () => {
  const rows = [first, first, manual, second, second]
  const run = {
    results: [
      done(0, 0),
      done(null, 12),
      done(),
      done(120, undefined),
      { status: 'error', outputTokens: 18 },
    ],
  }
  const report = usageReport(run, rows, display, 'en')
  assert.deepEqual(report.groups, [
    ['codex · example', '2', '0 (1/2)', '12'],
    ['web', '1', '—', '—'],
    ['openrouter · example', '2', '120 (1/2)', '18 (1/2)'],
  ])
  assert.deepEqual(report.total, ['Total', '5', '120 (2/5)', '30 (3/5)'])
  assert.match(report.help, /Fractions/)
  assert.match(usageTableMarkdown(report), /\| Total \| 5 \| 120 \(2\/5\) \| 30 \(3\/5\) \|/)
  const oldRelay = usageReport({ results: [done(undefined, 0)] }, [first], display, 'zh')
  assert.deepEqual(oldRelay.total, ['合计', '1', '—', '0'])
})

test('reused relay history, undispatched slots and pending steps have no impact on coverage', () => {
  const results = [
    { ...done(80, 22), carried: true },
    { status: 'skipped', attempted: false },
    { status: 'waiting' },
    { status: 'running' },
    { status: 'handoff' },
    { status: 'stopped', attempted: false },
    { status: 'error', attempted: false },
    { ...done(3, 8), output: 'private draft', assignment: 'private assignment' },
  ]
  const report = usageReport(
    { results },
    [first, first, first, first, manual, first, first, second],
    display,
    'en',
  )
  assert.deepEqual(report.groups, [['openrouter · example', '1', '3', '8']])
  assert.deepEqual(report.total, ['Total', '1', '3', '8'])
  assert.doesNotMatch(usageTableMarkdown(report), /private|codex/)
})

test('no summary for demos, missing data or invalid counts, even in saved history', () => {
  assert.equal(usageReport({ demo: true, results: [done(100, 20)] }, [first], display, 'en'), undefined)
  for (const value of [undefined, null, NaN, Infinity, -1, 0.5, 2 ** 53, '500', false, {}, []]) {
    const report = usageReport({ results: [done(value, value)] }, [first], display, 'zh')
    assert.equal(report, undefined)
    assert.equal(usageTableMarkdown(report), '')
  }
})

test('exact sums and Markdown table boundaries survive large counts and unusual labels', () => {
  const run = { results: [done(Number.MAX_SAFE_INTEGER, 0), done(2, 0)] }
  const report = usageReport(run, [first, first], () => 'a|b\n<b>', 'en')
  assert.equal(report.total[2], '9,007,199,254,740,993')
  const markdown = usageTableMarkdown(report)
  assert.ok(markdown.includes('| a\\|b &lt;b&gt; | 2 | 9,007,199,254,740,993 | 0 |'))
})
