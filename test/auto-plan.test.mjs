import assert from 'node:assert/strict'
import test from 'node:test'
import { autoPlan, autoDescription } from '../shared/auto-plan.mjs'
import { taskKind } from '../shared/model-performance.mjs'
import { allocateMaterials } from '../shared/materials.mjs'
import { comboMode } from '../shared/combo-selection.mjs'
import { autoPool, validPool, snapshotFlow, restoreFlow } from '../shared/saved-flows.mjs'
import { execute, validate } from '../server/engine.mjs'
import { prepareTaskBudget } from '../server/task-budget.mjs'
import { runTotals } from '../shared/execution-log.mjs'
import { teamCheckpoint, teamRemaining } from '../shared/team-checkpoint.mjs'

const selected = ['b', 'a', 'c', 'd']
const plan = (prompt, materials) => autoPlan({ prompt, selected, materials })
test('explicit risk assessments after rewriting have consistent routing in either language', () => {
  for (const prompt of [
    '请把数据库迁移与回滚方案翻译成英文，并给出风险评估。',
    '请把数据库迁移与回滚方案翻译成英文，并提供风险评估。',
    '请把数据库迁移与回滚方案翻译成英文，并说明风险。',
    '请把数据库迁移与回滚方案翻译成英文，并做风险评估。',
    '请翻译以下内容：\n数据库迁移与回滚方案。\n另外评估主要风险。',
    'Translate the migration plan and assess the risks.',
    'Translate the migration plan and provide a risk assessment.',
    'Rewrite the migration plan and give a risk analysis.',
    'Translate the migration plan and explain the risks.',
    'Translate this text:\nThe migration plan.\nAlso assess the risks.',
  ]) {
    assert.equal(plan(prompt).maxCalls, 7, prompt)
    assert.match(
      autoDescription(plan(prompt), (_, en) => en),
      /Analysis requested/,
    )
    assert.notEqual(taskKind(prompt), 'writing', prompt)
  }
  for (const prompt of [
    '请校对下列文案：翻译数据库迁移方案，并提供风险评估。',
    'Proofread this text:\nTranslate the migration plan and provide a risk assessment.',
    'Translate the migration plan. Do not provide a risk assessment.',
    '请翻译数据库迁移方案，不要提供风险评估。',
  ])
    assert.equal(plan(prompt).maxCalls, 1, prompt)
})
test('routing and profile selection agree on the requested transformation', () => {
  for (const prompt of [
    '翻译成英文：数据库迁移和回滚方案。',
    '只翻译成英文：数据库迁移和回滚方案。',
    '请仅将“数据库迁移方案”翻译成英文。',
    '请将“数据库迁移方案”翻译成英文。',
    '帮我把数据库迁移方案译为英文。',
    '请帮忙把数据库迁移与回滚方案翻译成英文。',
    '请你把数据库迁移与回滚方案翻译成英文。',
    '麻烦您先将数据库迁移与回滚方案译为英文。',
    '可否将数据库迁移与回滚方案翻译成英文？',
    '能不能帮我把数据库迁移与回滚方案翻译成英文？',
    'Can you translate the database migration and rollback plan to English?',
    'Would you please translate the database migration and rollback plan to English?',
    '翻译成英文：请分析数据库迁移风险。',
    'Translate into English: Review and assess the migration plan.',
    'Could you please translate the production rollback plan?',
    'Please only translate into Italian: production rollback.',
    'Just proofread the production migration plan.',
    '请只翻译为英文，不需要分析和讨论：回滚计划',
  ]) {
    assert.equal(plan(prompt).maxCalls, 1, prompt)
    assert.equal(taskKind(prompt), 'writing', prompt)
  }
  for (const prompt of [
    'Rewrite and evaluate these production rollback risks.',
    'Rewrite and assess these production rollback risks.',
    'Translate the notes. Then review the production migration.',
    '请帮我翻译，再核实数据库迁移方案。',
    '请把数据库迁移与回滚方案翻译成英文，随后评估相关风险。',
    '请把数据库迁移与回滚方案翻译成英文，接着帮我评估相关风险。',
    '请把数据库迁移与回滚方案翻译成英文，并给出你对风险的看法。',
    'Translate the database migration and rollback plan to English, next assess risks.',
    '请翻译为英文，并指出生产环境的回滚方案的风险。',
    'Translate this text and identify the risks of this production rollback.',
    'Translate: “a short notice”, and identify production risks.',
  ]) {
    assert.equal(plan(prompt).maxCalls, 7, prompt)
    assert.notEqual(taskKind(prompt), 'writing', prompt)
  }
})
test('quoted material and declined collaboration do not escalate a simple task', () => {
  for (const prompt of [
    '请将“数据库迁移”翻译成英文',
    '把数据库迁移翻译成英文',
    '只输出“回滚”二字',
    '帮我写一句周末活动文案，不需要分析或讨论',
    '请写一句文案，不要讨论数据库迁移和回滚方案。',
    'Write a tagline. Do not discuss the production rollback.',
    'Only output “rollback”.',
    'Write a short invitation. No need to analyze or discuss.',
  ])
    assert.equal(plan(prompt).maxCalls, 1, prompt)
  for (const prompt of [
    '请将“数据库迁移”翻译成英文，并分析数据库迁移的风险',
    '不要翻译，分析生产环境回滚风险。',
    'Compare rollback strategies for “Project A”.',
  ])
    assert.equal(plan(prompt).maxCalls, 7, prompt)
})
test('route on task intent in either language, without making a classifier call', () => {
  for (const prompt of [
    '请用英文翻译生产环境回滚方案',
    '你好',
    '翻译成英文：数据库迁移方案',
    'Translate into French: production migration',
    'Proofread this technical review.',
  ]) {
    assert.deepEqual(plan(prompt).selected, ['b'])
    assert.equal(plan(prompt).maxCalls, 1)
  }
  for (const prompt of ['比较两种实现的优缺点', 'Compare these proposals']) {
    assert.deepEqual(plan(prompt).selected, ['b', 'a'])
    assert.equal(plan(prompt).base, 3)
    assert.equal(plan(prompt).maxCalls, 5)
  }
  for (const prompt of [
    '审核数据迁移和回滚计划',
    '翻译并分析生产环境回滚方案的风险',
    'Rewrite and analyze production rollback risks',
    'Assess a production rollback',
    '比较两种实现并且评估风险',
  ]) {
    assert.deepEqual(plan(prompt).selected, ['b', 'a', 'c'])
    assert.equal(plan(prompt).base, 4)
    assert.equal(plan(prompt).maxCalls, 7)
  }
  assert.equal(autoPlan({ prompt: 'review architecture', selected: ['a', 'b'] }).maxCalls, 5)
  const one = autoPlan({ prompt: 'review architecture', selected: ['a', 'a'] })
  assert.ok(one.limited)
  assert.equal(one.maxCalls, 1)
  assert.match(
    autoDescription(one, (_, en) => en),
    /Limited by your selection.*1 model.*1 call/,
  )
})
test('respect explicit recipients, retain their original order and ignore unshared content', () => {
  const file = (to) => ({ to, name: 'report', text: 'production rollback' })
  assert.deepEqual(plan('hello', [file(''), file('*')]).selected, ['b'])
  const items = [file('d'), file('c')]
  const result = plan('hi', items)
  assert.deepEqual(result.selected, ['c', 'd'])
  assert.equal(result.maxCalls, 3)
  assert.equal(allocateMaterials(items, result.selected).direct.filter(Boolean).length, 2)
  assert.throws(() => allocateMaterials([file('gone')], plan('hi', [file('gone')]).selected))
  assert.deepEqual(plan('review', [file('d')]).selected, ['b', 'd'])
  assert.deepEqual(plan('hello', selected.map(file)).selected, selected)
})
test('Auto survives a preset and does not inherit manual roles, blind settings or paid opening', () => {
  for (const slots of [
    [{ provider: 'codex', model: '', id: 'x' }],
    [
      { provider: 'codex', model: '', id: 'x' },
      { provider: 'agy', model: '', id: 'y' },
    ],
  ]) {
    const auto = comboMode(
      {
        mode: 'parallel',
        slots,
        selected: slots.map((x) => x.id),
        prompt: '',
        demo: false,
        blind: true,
        lead: 'x',
        reviewer: 'x',
        rounds: 1,
      },
      'auto',
    )
    const copy = restoreFlow(snapshotFlow(auto, 'Choose locally'))
    assert.equal(copy.auto, true)
    assert.equal({ blind: true, ...copy }.blind, undefined)
    assert.deepEqual(snapshotFlow(copy, 'Auto').steps, autoPool(auto))
    assert.equal(validPool(autoPool(auto), { codex: true, agy: true }), true)
    assert.equal(validPool([{ provider: 'codex', model: '', material: 'private' }], { codex: true }), false)
    assert.equal(copy.lead, undefined)
    assert.equal(copy.selected.length, slots.length)
    assert.equal(comboMode(copy, 'parallel').auto, undefined)
    assert.equal(comboMode(copy, 'compare').compare, true)
    assert.equal(comboMode(copy, 'single').mode, 'single')
  }
})
const task = {
  prompt: 'Compare the plans.',
  language: 'en',
  mode: 'parallel',
  automatic: true,
  team: { auto: true, independent: true, live: true, rounds: 2, lead: 0, reviewer: 1, callBudget: 6 },
  steps: [
    { provider: 'codex', model: 'alpha' },
    { provider: 'agy', model: 'beta' },
  ],
}
test('invalid automatic teams fail before inference or pricing', () => {
  for (const change of [
    { live: false },
    { independent: false },
    { rounds: 0 },
    { reviewer: 0 },
    { lead: 1 },
    { callBudget: 3 },
    { callBudget: 8 },
    { callBudget: undefined },
    { auto: 'true' },
  ])
    assert.throws(() => validate({ ...task, team: { ...task.team, ...change } }))
  assert.throws(() => validate({ ...task, steps: [task.steps[0], task.steps[0]] }))
  assert.throws(() => validate({ ...task, limits: { calls: 2 } }), /at least 3/)
})
test('preview, actual execution and recovery exclude the local plan exactly once', async () => {
  const spec = validate({ ...task, limits: { calls: 3 } })
  const seen = [],
    results = []
  const invoke = async ({ provider, prompt }) => {
    seen.push({ provider, prompt })
    return seen.length <= 2 ? 'Draft answer from ' + provider : 'Checked result'
  }
  const budget = prepareTaskBudget(spec, { invoke })
  assert.equal(spec.team.callBudget, 4)
  assert.equal(budget.preview.calls, 3)
  await execute(spec, {
    invoke,
    budget,
    signal: new AbortController().signal,
    executionDetails: true,
    emit: (e) => {
      results[e.index] = e
    },
  })
  assert.equal(seen.length, 3)
  assert.equal(results[0].attempted, false)
  for (const { prompt } of seen.slice(0, 2)) {
    assert.match(prompt, /Independent draft/)
    assert.doesNotMatch(prompt, /Draft answer from/)
  }
  assert.equal(seen[2].provider, 'agy')
  assert.match(seen[2].prompt, /Draft answer from codex/)
  assert.equal(results.at(-1).final, true)
  const run = { ...spec, results, budget: budget.summary() }
  const rows = [spec.steps[0], ...spec.steps, ...spec.steps, ...spec.steps, spec.steps[1]]
  assert.equal(runTotals(run, rows).attempts, 3)
  results[results.length - 1] = { status: 'stopped' }
  const resumeTeam = teamCheckpoint(run)
  assert.ok(resumeTeam)
  const resumed = validate({ ...task, resumeTeam, limits: { calls: 1 } })
  assert.deepEqual(teamRemaining(resumed, resumeTeam), [7])
  assert.equal(prepareTaskBudget(resumed, { invoke }).preview.calls, 1)
  await execute(resumed, { invoke, signal: new AbortController().signal, emit: () => {} })
  assert.equal(seen.length, 4)
  assert.equal(seen.at(-1).provider, 'agy')
})
