import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveLanguage, translateSystem } from '../shared/language.mjs'
import { notices } from '../shared/run-messages.mjs'
import { runMixed } from '../shared/web-tasks.mjs'
import { validateBudget } from '../shared/budget.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }

test('an explicit preference wins, otherwise use the first supported browser language', () => {
  assert.equal(resolveLanguage('en', ['zh-CN']), 'en')
  assert.equal(resolveLanguage('zh', ['en']), 'zh')
  assert.equal(resolveLanguage('invalid', ['ja', 'EN-gb', 'zh-CN']), 'en')
  assert.equal(resolveLanguage(null, ['zh-Hant-TW', 'en']), 'zh')
  assert.equal(resolveLanguage(null, ['fr-FR']), 'zh')
  assert.equal(resolveLanguage(undefined, []), 'zh')
})

test('provider names, account hints, discovery failures and validation errors have English messages', () => {
  for (const { name, hint } of Object.values(cloud)) {
    for (const value of [name, hint]) {
      assert.doesNotMatch(translateSystem(value, 'en'), /\p{Script=Han}/u)
      assert.equal(translateSystem(value, 'zh'), value)
    }
  }
  for (const message of [
    '未检测到 Gemini CLI 客户端',
    '发现 5 个本地模型',
    'API Key 未通过验证，已移除。请检查密钥和所属地域。',
    'Artificial Analysis 同步失败，请检查密钥和权限。保留上次结果或使用公开评分。',
    '模型服务请求失败，状态码 500。',
    '请在终端运行 qwen，进入后输入 /auth 登录。',
  ])
    assert.doesNotMatch(translateSystem(message, 'en'), /\p{Script=Han}/u)
  assert.throws(
    () => validateBudget({ live: true, rounds: 2, callBudget: 7 }, 9),
    (error) => translateSystem(error.message, 'en').includes('11 calls'),
  )
  assert.equal(translateSystem('constructor', 'en'), 'constructor')
  assert.equal(translateSystem('unexpected service detail', 'zh'), 'unexpected service detail')
})

test('history notes switch languages without rewriting quoted model text or call totals', () => {
  const pairs = [
    ['全体已达成共识。共调用 12 / 40 次。', 'All participants reached consensus. Used 12 of 40 calls.'],
    [
      '全体已达成共识。已占用 12 / 40 个讨论步骤。',
      'All participants reached consensus. Occupied 12 of 40 discussion slots.',
    ],
    ['已占用 4 / 7 个讨论步骤（含沿用）。', 'Occupied 4 of 7 discussion slots including reused steps.'],
    [
      '已达到调用预算。共调用 7 / 7 次。未收到第 1、3 位参与者的提案。',
      'Call budget reached. Used 7 of 7 calls. No proposal from #1, #3.',
    ],
    [
      '缺少第 2、4 项报告，已根据其余成果检验。',
      'The review used the available reports. No response from #2, #4.',
    ],
    ['进度 · 已连接\n待办 · keep Chinese 新建任务', 'Progress · 已连接\nNext · keep Chinese 新建任务'],
    notices.confirmed,
    notices.shortPlan,
    notices.duplicate,
    notices.exhausted,
    notices.quiet,
  ]
  for (const [zh, en] of pairs) {
    assert.equal(translateSystem(zh, 'en'), en)
    assert.equal(translateSystem(en, 'zh'), zh)
  }
})

test('a mixed comparison forwards the selected language and unchanged task through the local transport', async () => {
  const task = {
    mode: 'parallel',
    language: 'en',
    demo: false,
    prompt: '保留原文',
    steps: [
      { provider: 'codex', model: 'one' },
      { provider: 'doubaoWeb', model: '' },
    ],
  }
  let request, manual
  const results = []
  await runMixed(
    task,
    new AbortController().signal,
    (i, result) => {
      results[i] = result
    },
    async (body, signal, update) => {
      request = body
      update(0, { status: 'done', output: '已连接' })
    },
    async (i, prompt) => {
      manual = prompt
      return '新建任务'
    },
  )
  assert.equal(request.language, 'en')
  assert.equal(request.prompt, task.prompt)
  assert.equal(manual, task.prompt)
  assert.deepEqual(
    results.map((r) => r.output),
    ['已连接', '新建任务'],
  )
})

test('an older server can rehearse English tasks locally with no automatic or manual dispatch', async () => {
  const blocked = () => assert.fail('unexpected dispatch')
  for (const mode of ['single', 'parallel', 'relay']) {
    const steps = Array.from({ length: mode === 'single' ? 1 : 2 }, () => ({
      provider: 'codex',
      model: 'one',
    }))
    const task = {
      language: 'en',
      mode,
      demo: true,
      prompt: 'Weekend club',
      steps,
      ...(mode === 'relay' && { tokenLimit: 512 }),
    }
    const rows = []
    await runMixed(
      task,
      new AbortController().signal,
      (i, r) => {
        rows[i] = r
      },
      blocked,
      blocked,
      false,
      false,
    )
    assert.equal(rows[0].status, 'done')
    assert.match(rows[0].output, /Offline demo/)
    assert.doesNotMatch(JSON.stringify(rows), /\p{Script=Han}/u)
  }
})
