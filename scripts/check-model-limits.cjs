// Real client, HTTP service and scheduler. All model invocations and rates
// stay in this process, with a clean profile for each UI language.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { chromium } = require('playwright-core')

const local = { provider: 'ollama', model: 'qwen:8b' }
const router = { provider: 'openrouter', model: 'example/text' }
const client = ({ provider: id, model }) => ({
  id,
  status: 'ready',
  models: [model],
  verifiedModels: [model],
  detail: '',
})

async function interrupted(language) {
  const { execute, validate } = await import('../server/engine.mjs')
  const { taskSnapshot } = await import('../shared/task-checkpoint.mjs')
  const input = {
    mode: 'parallel',
    demo: false,
    language,
    steps: [{ provider: 'codex', model: '' }, local],
    prompt: 'Plan a trip',
    team: { lead: 0, reviewer: 1, live: true, rounds: 1, callBudget: 6 },
    limits: { calls: 4 },
  }
  const results = Array.from({ length: 6 }, () => ({ status: 'waiting' }))
  const stop = new AbortController()
  let n = 0
  await assert.rejects(
    execute(validate(input), {
      signal: stop.signal,
      invoke: async () =>
        ++n === 1
          ? JSON.stringify({
              tasks: [
                { id: 1, task: 'ideas' },
                { id: 2, task: 'dates' },
              ],
            })
          : 'draft ' + n,
      emit(e) {
        results[e.index] = e
        if (results.filter((r) => r.status === 'done').length === 3) stop.abort()
      },
    }),
    { name: 'AbortError' },
  )
  return taskSnapshot({ ...input, id: 'paused', time: Date.now(), results })
}

async function run(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const zh = locale === 'zh-CN'
  const source = await interrupted(zh ? 'zh' : 'en')
  const requests = []
  let connected = [client(local), client(router)]
  const hold = Promise.withResolvers()
  const app = createApp({
    discover: async () => connected,
    quote: (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: 512 }),
    async invoke({ provider, tokenLimit, outputLimit, maxPrice, prompt }) {
      requests.push({ provider, tokenLimit, outputLimit, maxPrice, prompt })
      if (!tokenLimit) return 'Final review'
      if (provider === 'openrouter') {
        await hold.promise
        return { text: 'start ', limited: true, limitApplied: true }
      }
      return { text: 'finish', limited: false, limitApplied: true }
    },
  })
  const page = await browser.newPage({ locale, serviceWorkers: 'block', reducedMotion: 'reduce' })
  page.setDefaultTimeout(12000)
  const problems = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) problems.push(m.text())
  })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url)) return route.continue()
      problems.push('Unexpected external request')
      return route.abort()
    })
    await page.addInitScript(
      ({ source, steps }) => {
        if (!localStorage.getItem('concentus:history:v1'))
          localStorage.setItem('concentus:history:v1', JSON.stringify([source]))
        const preset = {
          id: 'relay',
          name: 'Check limits',
          mode: 'relay',
          demo: false,
          tokenLimit: 4096,
          prompt: 'Write a note',
          updatedAt: Date.now(),
          steps,
        }
        const comparison = {
          id: 'compare',
          name: 'Check fallback',
          mode: 'parallel',
          compare: true,
          demo: false,
          prompt: 'Write a story',
          updatedAt: Date.now(),
          steps,
        }
        localStorage.setItem('concentus:flows:v1', JSON.stringify([preset, comparison]))
      },
      { source, steps: [router, local] },
    )
    const l = (s) => page.locator(s)
    const label = (zhLabel, enLabel) => page.getByLabel(zh ? zhLabel : enLabel, { exact: true })
    const complete = async () =>
      page.waitForFunction(() => {
        const latest = JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]
        return latest?.results.at(-1)?.final && !document.querySelector('[data-task-active]')
      })
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    assert.equal(page.url(), url)
    assert.match(await page.title(), /Concentus/)
    assert.equal(await l('vite-error-overlay,nextjs-portal').count(), 0)
    await l('.history-entry > button:first-child').first().click()
    await l('.resume-task button').click()
    await l('.resume-optional').waitFor()
    await l('.resume-confirm').click()
    const calls = label('最多调用次数', 'Max calls')
    const usd = label('任务总额 (USD)', 'Task total (USD)')
    assert.equal(await calls.inputValue(), '1')
    await calls.fill('2')
    await l('dialog[open] [role="alert"]').filter({ hasText: 'Codex' }).first().waitFor()
    assert.equal(await l('dialog[open] .primary').isDisabled(), true)
    await calls.fill('1')
    await usd.fill('0')
    const approve = l('dialog[open] .primary:enabled')
    await approve.waitFor()
    assert.equal(requests.length, 0)
    await approve.click()
    await complete()
    assert.deepEqual(
      requests.map((r) => r.provider),
      ['ollama'],
    )

    await page.getByTitle('Check limits', { exact: true }).click()
    await l('button.send-task').click()
    await l('dialog .budget-control summary').click()
    await calls.fill('2')
    await usd.fill('0.05')
    await approve.waitFor()
    const preview = await l('.relay-limit-preview').innerText()
    assert.match(preview, /512.*435/)
    assert.match(preview, /4096.*3481/)
    await approve.click()
    await l('.budget-report')
      .filter({ hasText: zh ? '剩余调用 1' : 'Calls left · 1' })
      .first()
      .waitFor()
    await l('.task-elapsed').waitFor()
    assert.match(await l('.conversation-state').innerText(), zh ? /接力第 1 棒/ : /Relay step 1/)
    hold.resolve()
    await complete()
    assert.deepEqual(
      requests.slice(1).map((r) => r.tokenLimit),
      [512, 4096],
    )
    assert.match(requests[1].prompt, /512.*435/)
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.history-entry > button:first-child').first().click()
    await l('details.exchange > summary').click()
    await l('.turn-role small').first().waitFor()
    const labels = await l('.turn-role small').allInnerTexts()
    assert.equal(labels.length, 2)
    assert.match(labels[0], /512/)
    assert.match(labels[1], /4,?096/)
    assert.equal(requests.length, 3)

    await page.getByTitle('Check fallback', { exact: true }).click()
    await l('button.send-task').click()
    await l('dialog .budget-control summary').click()
    const output = label('每次输出 Token', 'Output tokens per call')
    await calls.fill('2')
    await output.fill('100')
    await usd.fill('0.02')
    await approve.waitFor()
    connected = [client(router)]
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await l('dialog[open] .text')
      .filter({ hasText: zh ? '仅用' : 'Run with' })
      .click()
    if (!(await calls.isVisible())) await l('dialog .budget-control summary').click()
    assert.deepEqual(await Promise.all([calls.inputValue(), output.inputValue(), usd.inputValue()]), [
      '2',
      '100',
      '0.02',
    ])
    const payload = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/budget-run'))
    await approve.click()
    const submission = (await payload).postDataJSON()
    assert.equal(submission.mode, 'single')
    assert.deepEqual(submission.steps, [{ ...router, instruction: '' }])
    assert.deepEqual(submission.limits, { calls: 2, outputTokens: 100, usd: 0.02 })
    await page.waitForFunction(() => {
      const latest = JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]
      return latest?.steps.length === 1 && latest.results[0].status === 'done'
    })
    assert.equal(requests.length, 4)
    assert.equal(requests[3].outputLimit, 100)
    assert.deepEqual(requests[3].maxPrice, { prompt: 1, completion: 2, request: 0 })
    assert.deepEqual(problems, [])
    console.log(
      'PASS',
      locale,
      'review-only budget, timed relay, stored output limits and single-provider fallback',
    )
  } finally {
    hold.resolve()
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) await run(browser, locale)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
