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
  const constrained = { ...client(router), limitedModels: [router.model] }
  let connected = [client(local), constrained]
  let outputCeiling = 512
  const hold = Promise.withResolvers()
  const app = createApp({
    discover: async () => connected,
    quote: (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: outputCeiling }),
    async invoke({ provider, tokenLimit, outputLimit, maxPrice, prompt, onUsage, onCost }) {
      requests.push({ provider, tokenLimit, outputLimit, maxPrice, prompt })
      onUsage?.({ inputTokens: 123, outputTokens: 8 })
      onCost?.(0.0012)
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
        if (!localStorage.getItem('concentus:history:v1')) {
          const independent = {
            id: 'compare-paused',
            time: Date.now() - 30_000,
            language: source.language,
            steps: steps.slice().reverse(),
            prompt: 'Resume subset',
            mode: 'parallel',
            demo: false,
            limits: { calls: 1 },
            interrupted: true,
            hiddenFromRecent: true,
            results: [
              { status: 'done', output: 'saved answer' },
              { status: 'stopped', attempted: true },
            ],
          }
          localStorage.setItem('concentus:history:v1', JSON.stringify([source, independent]))
        }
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
    await l('.execution-log > summary').click()
    const totals = await l('.execution-totals').innerText()
    assert.match(totals, zh ? /本次自动调用 · 1 次尝试/ : /This run · 1 attempt/)
    assert.match(totals, zh ? /历次累计 · 4 次尝试/ : /Across runs · 4 attempts/)
    assert.match(totals, zh ? /沿用 3 步/ : /Reused 3 steps/)
    assert.deepEqual(
      requests.map((r) => r.provider),
      ['ollama'],
    )

    await page.getByTitle('Check limits', { exact: true }).click()
    await l('button.send-task').click()
    await l('dialog .budget-control summary').click()
    await calls.fill('2')
    const output = label('每次输出 Token', 'Output tokens per call')
    await output.fill('1024')
    await usd.fill('0.05')
    await approve.waitFor()
    const preview = await l('.relay-limit-preview').innerText()
    assert.match(preview, /512.*435/)
    assert.match(preview, /1024.*870/)
    // A directory refresh after the preview cannot silently approve a
    // larger output limit. The same user decision must be requested again.
    outputCeiling = 2048
    await approve.click()
    const retry = l('dialog[open] button.text').filter({ hasText: zh ? '重新检查' : 'Check again' })
    await retry.waitFor()
    assert.equal(requests.length, 1)
    assert.equal(await l('dialog[open] .primary').isDisabled(), true)
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem('concentus:history:v1')).length),
      3,
    )
    outputCeiling = 512
    await retry.click()
    await approve.waitFor()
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
      [512, 1024],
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
    assert.match(labels[1], /1,?024/)
    assert.equal(requests.length, 3)
    await l('.execution-log > summary').click()
    const metrics = await l('.execution-log li').first().innerText()
    assert.match(metrics, /123 \/ 8/)
    assert.match(metrics, /\$0\.0012/)
    assert.match(metrics, /\d (?:ms|s)/)
    const download = page.waitForEvent('download')
    await l('.conversation-bar')
      .getByRole('button', { name: zh ? '导出' : 'Export', exact: true })
      .click()
    const md = await require('node:fs/promises').readFile(await (await download).path(), 'utf8')
    assert.match(md, zh ? /执行记录/ : /Execution log/)
    assert.match(md, /\$0\.0012/)
    assert.match(md, /\$0\.05/)
    await page.setViewportSize({ width: 360, height: 720 })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
    await page.setViewportSize({ width: 1280, height: 800 })

    await page.getByTitle('Check fallback', { exact: true }).click()
    await l('button.send-task').click()
    await l('dialog .budget-control summary').click()
    await calls.fill('2')
    await output.fill('100')
    await usd.fill('0.02')
    await approve.waitFor()
    const warning = zh ? /限流/ : /rate[ -]limit/i
    assert.match(await l('dialog[open]').innerText(), warning)
    connected = [constrained]
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await l('dialog[open] .text')
      .filter({ hasText: zh ? '仅用' : 'Run with' })
      .click()
    if (!(await calls.isVisible())) await l('dialog .budget-control summary').click()
    assert.match(await l('dialog[open]').innerText(), warning)
    assert.deepEqual(await Promise.all([calls.inputValue(), output.inputValue(), usd.inputValue()]), [
      '2',
      '100',
      '0.02',
    ])
    const payload = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/budget-run'))
    await approve.click()
    const submission = (await payload).postDataJSON()
    assert.equal(submission.mode, 'single')
    assert.match(submission.budgetStamp, /^[a-f0-9]{64}$/)
    assert.deepEqual(submission.steps, [{ ...router, instruction: '' }])
    assert.deepEqual(submission.limits, { calls: 2, outputTokens: 100, usd: 0.02 })
    await page.waitForFunction(() => {
      const latest = JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]
      return latest?.steps.length === 1 && latest.results[0].status === 'done'
    })
    assert.equal(requests.length, 4)
    assert.equal(requests[3].outputLimit, 100)
    assert.deepEqual(requests[3].maxPrice, { prompt: 1, completion: 2, request: 0 })
    const sendBudgeted = async () => {
      await approve.waitFor()
      const payload = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/budget-run'))
      await approve.click()
      const body = (await payload).postDataJSON()
      assert.equal(body.thread, undefined)
      assert.equal(body.prior, undefined)
      assert.equal(body.language, source.language)
      assert.equal(body.mode, 'single')
      assert.deepEqual(body.steps, [{ ...router, instruction: '' }])
      assert.match(body.budgetStamp, /^[a-f0-9]{64}$/)
      return body
    }
    await l('.follow-up textarea').fill('Continue the story')
    await l('.follow-up .send-task').click()
    await l('dialog .budget-control summary').click()
    await calls.fill('1')
    const follow = await sendBudgeted()
    assert.match(follow.prompt, /Continue the story/)
    assert.match(follow.prompt, /Final review/)
    await page.waitForFunction(() => {
      const latest = JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]
      return latest?.thread?.question === 'Continue the story' && latest.results[0].status === 'done'
    })
    assert.equal(requests.length, 5)
    await l('.history-entry > button:first-child').filter({ hasText: 'Resume subset' }).first().click()
    await l('.resume-task button').click()
    await l('.resume-confirm').click()
    const continuation = await sendBudgeted()
    assert.equal(continuation.prompt, 'Resume subset')
    await page.waitForFunction(() => {
      const latest = JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]
      return latest?.results[0].carried && latest.results[1]?.status === 'done'
    })
    assert.equal(requests.length, 6)
    assert.deepEqual(problems, [])
    console.log(
      'PASS',
      locale,
      'review-only budget, approval changes, capped relay, execution records, export, fallback, follow-up and comparison resume',
    )
  } finally {
    hold.resolve()
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

async function checkAdmission(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const zh = locale === 'zh-CN'
  const cli = { provider: 'codex', model: '' }
  const peers = [router, local, cli]
  let connected = peers.map(client)
  const requests = []
  const app = createApp({
    discover: async () => connected,
    quote: (model) => ({ model, context: 1000, inputPrice: 1, outputPrice: 1, outputLimit: 512 }),
    async invoke({ outputLimit, tokenLimit, prompt, onCost, onUsage, signal }) {
      requests.push({ outputLimit, tokenLimit })
      if (prompt === 'Billed') {
        onUsage({ inputTokens: 123, outputTokens: 8 })
        onCost(0.085)
        onCost(0.085)
      }
      if (prompt === 'Hold' || prompt === 'Billed')
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
      if (tokenLimit) {
        onCost?.(0.004)
        return { text: 'start', limited: true }
      }
      return 'ok'
    },
  })
  const context = await browser.newContext({ locale, serviceWorkers: 'block', reducedMotion: 'reduce' })
  context.setDefaultTimeout(12000)
  const problems = []
  context.on('weberror', (error) => problems.push(error.error().message))
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port + '/'
    await context.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
    const open = async () => {
      const page = await context.newPage()
      await page.goto(base)
      await page.locator('.service .on').waitFor({ state: 'attached' })
      return page
    }
    const page = await open()
    const l = (selector) => page.locator(selector)
    const approve = l('dialog[open] .primary:enabled')
    async function prepare(steps, name, tokenLimit = 256) {
      connected = peers.map(client)
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      await page.evaluate(
        ({ steps, name, tokenLimit }) => {
          const key = 'concentus:flows:v1'
          localStorage.setItem(
            key,
            JSON.stringify([
              {
                id: 'cap',
                name,
                mode: steps.length === 1 ? 'single' : 'relay',
                demo: false,
                ...(steps.length > 1 && { tokenLimit }),
                prompt: name,
                updatedAt: Date.now(),
                steps,
              },
            ]),
          )
          window.dispatchEvent(new StorageEvent('storage', { key }))
        },
        { steps, name, tokenLimit },
      )
      await page.getByTitle(name, { exact: true }).click()
      await l('button.send-task').click()
      await approve.waitFor()
    }
    async function drop(step) {
      connected = [client(step)]
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await l('dialog[open] .text')
        .filter({ hasText: zh ? '仅用' : 'Run with' })
        .click()
      await l('dialog[open] .budget-control').waitFor()
    }
    const output = page.getByLabel(zh ? '每次输出 Token' : 'Output tokens per call', { exact: true })
    for (const [relayCap, configured] of [
      [256, ''],
      [256, '1024'],
      [1024, '384'],
    ]) {
      await prepare([router, local], 'Keep cap ' + (configured || 'default'), relayCap)
      if (configured) {
        await l('dialog .budget-control summary').click()
        await output.fill(configured)
      }
      await drop(router)
      await approve.waitFor()
      const limit = Math.min(relayCap, Number(configured) || Infinity)
      assert.equal(await output.inputValue(), String(limit))
      await approve.click()
      await l('.follow-up').waitFor()
      assert.deepEqual(requests.at(-1), { outputLimit: limit, tokenLimit: undefined })
    }
    await prepare([cli, local], 'Unsupported limit')
    assert.match(
      await l('dialog .model-cap').first().innerText(),
      zh ? /提示预算.*256/ : /Prompt target.*256/,
    )
    await drop(cli)
    await l('dialog .budget-warning').waitFor()
    assert.equal(await l('dialog[open] .primary').isDisabled(), true)
    assert.equal(await output.inputValue(), '256')
    assert.equal(requests.length, 3)
    await prepare([router, local], 'Overage')
    await l('dialog .budget-control summary').click()
    await page.getByLabel(zh ? '任务总额 (USD)' : 'Task total (USD)', { exact: true }).fill('0.003')
    await approve.click()
    const report = l('.budget-report')
      .filter({ hasText: zh ? '服务商回报' : 'Provider reported' })
      .first()
    await report.waitFor()
    assert.match(await report.innerText(), zh ? /可再预留 \$0(?!\.)/ : /Available to reserve · \$0(?!\.)/)
    await page.waitForFunction(() => !document.querySelector('[data-task-active]'))
    // A billed request may still be waiting for EOF. Persist it independently
    // of the final answer, for both an explicit stop and a renderer exit.
    await prepare([router], 'Billed')
    await l('dialog .budget-control summary').click()
    await page.getByLabel(zh ? '任务总额 (USD)' : 'Task total (USD)', { exact: true }).fill('0.07')
    await approve.click()
    await report.filter({ hasText: '$0.085' }).waitFor()
    await page.waitForFunction(() => {
      const row = JSON.parse(localStorage.getItem('concentus:history:v1'))?.[0]
      return (
        row?.prompt === 'Billed' && row.budget?.reportedUsd === 0.085 && row.results[0].outputTokens === 8
      )
    })
    if (zh) {
      await page.getByRole('button', { name: '停止执行', exact: true }).click()
      await page.waitForFunction(() => !document.querySelector('[data-task-active]'))
    }
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.history-entry > button:first-child').first().click()
    await l('.execution-log summary').click()
    const billed = await l('.execution-totals').innerText()
    assert.match(billed, /\$0\.085/)
    assert.doesNotMatch(billed, /unknown cost|费用未知/)
    await prepare([router], 'Hold')
    const before = requests.length
    await approve.click()
    await page.waitForFunction(() => {
      const row = JSON.parse(localStorage.getItem('concentus:history:v1'))?.[0]
      return row?.prompt === 'Hold' && row.results[0].attempted
    })
    assert.equal(requests.length, before + 1)
    await page.close({ runBeforeUnload: false })
    const next = await open()
    await next.locator('.history-entry > button:first-child').first().click()
    await next.locator('.execution-log summary').click()
    const text = await next.locator('.execution-totals').innerText()
    assert.match(text, zh ? /本次自动调用 · 1 次尝试/ : /This run · 1 attempt/)
    assert.match(text, zh ? /1 次费用未知/ : /1 with unknown cost/)
    assert.equal(requests.length, before + 1)
    assert.deepEqual(problems, [])
    console.log(
      'PASS',
      locale,
      'relay fallback caps, unsupported routes, overage and uncapped dispatch after forced close',
    )
  } finally {
    await context.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

async function checkLargeRecovery(browser) {
  const { createApp } = await import('../server/http.mjs')
  const { readFile } = require('node:fs/promises')
  const steps = Array.from({ length: 8 }, (_, i) => ({ ...router, model: 'example/long' + i }))
  const models = steps.map((s) => s.model)
  const content = '中'.repeat(90_000)
  const calls = []
  const app = createApp({
    discover: async () => [{ ...client(router), models, verifiedModels: models }],
    quote: (model) => ({ model, context: 1024000, inputPrice: 1, outputPrice: 2, outputLimit: 128000 }),
    async invoke({ prompt }) {
      calls.push(prompt)
      if (calls.length === 1)
        return JSON.stringify({ tasks: steps.map((_, i) => ({ id: i + 1, task: '任务' + i })) })
      if (calls.length === 10) throw Error('review interrupted')
      if (calls.length > 10) return 'Review complete'
      return String(calls.length) + content
    },
  })
  const page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block', reducedMotion: 'reduce' })
  const l = (s) => page.locator(s)
  page.setDefaultTimeout(15000)
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
    await page.goto(base)
    await l('.service .on').waitFor({ state: 'attached' })
    await page.evaluate((steps) => {
      const key = 'concentus:flows:v1'
      localStorage.setItem(
        key,
        JSON.stringify([
          {
            id: 'long',
            updatedAt: Date.now(),
            name: '大任务',
            prompt: '比较',
            mode: 'parallel',
            demo: false,
            steps,
            rounds: 0,
            live: false,
          },
        ]),
      )
      window.dispatchEvent(new StorageEvent('storage', { key }))
    }, steps)
    await page.getByTitle('大任务', { exact: true }).click()
    await l('button.send-task').click()
    await l('dialog[open] .primary:enabled').click()
    await l('.resume-task button').waitFor()
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.history-entry > button:first-child').first().click()
    await l('.resume-task button').click()
    await l('.resume-used summary').click()
    await l('.resume-used pre').filter({ hasText: '中间内容已省略' }).first().waitFor()
    assert.match(await l('.resume-used').innerText(), /中间内容已省略/)
    await l('dialog[open] .privacy-preview summary').click()
    await l('dialog[open] .privacy-fields pre').filter({ hasText: '中间内容已省略' }).first().waitFor()
    await l('.resume-confirm').click()
    await l('.follow-up').waitFor()
    assert.equal(calls.length, 11)
    assert.equal(calls[10], calls[9])
    const ready = page.waitForEvent('download')
    await l('.conversation-bar').getByRole('button', { name: '导出', exact: true }).click()
    const body = await readFile(await (await ready).path(), 'utf8')
    assert.equal(body.split(content).length, 9)
    console.log('PASS large team recovery reuses the original review context and exports all full answers')
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

// Use the production dialog, server admission and scheduler. All provider
// traffic is captured in memory, never sent to an account or remote API.
async function checkReservations(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const zh = locale === 'zh-CN'
  for (const maxCalls of [1, 3]) {
    const requests = []
    const errors = []
    const steps = [local, router]
    const settings = {
      revision: 'reservation-test',
      enabled: false,
      paused: false,
      autoRefresh: false,
      retryAt: 0,
      maxCalls,
      maxOutput: 300,
    }
    const app = createApp({
      discover: async () => [client(local), { ...client(router), apiStatus: settings }],
      quote: (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: 2048 }),
      apiSettings: () => ({ settings }),
      apiLimits: () => ({ calls: maxCalls, outputTokens: 300 }),
      connectionRevision: () => settings.revision,
      async invoke({ provider, model, outputLimit, maxPrice }) {
        requests.push({ provider, model, outputLimit, maxPrice })
        if (requests.length === 1)
          return JSON.stringify({
            tasks: [
              { id: 1, task: 'A' },
              { id: 2, task: 'B' },
            ],
          })
        return requests.length === 4 ? 'Reviewed' : 'Plan ' + provider
      },
    })
    const page = await browser.newPage({ locale, serviceWorkers: 'block', reducedMotion: 'reduce' })
    page.setDefaultTimeout(12000)
    page.on('pageerror', (error) => errors.push(error.message))
    try {
      app.listen(0, '127.0.0.1')
      await once(app, 'listening')
      const base = 'http://127.0.0.1:' + app.address().port + '/'
      await page.route('**/*', (route) => {
        if (route.request().url().startsWith(base)) return route.continue()
        errors.push('Unexpected external request')
        return route.abort()
      })
      const preset = {
        id: 'reserve',
        name: 'Preserve review',
        mode: 'parallel',
        demo: false,
        steps,
        prompt: 'Compare two plans',
        lead: 0,
        reviewer: 1,
        live: true,
        rounds: 1,
        callBudget: 6,
        updatedAt: Date.now(),
      }
      await page.addInitScript(
        (flow) => localStorage.setItem('concentus:flows:v1', JSON.stringify([flow])),
        preset,
      )
      await page.goto(base)
      await page.locator('.service .on').waitFor({ state: 'attached' })
      await page.getByTitle(preset.name, { exact: true }).click()
      await page.locator('button.send-task').click()
      const dialog = page.locator('dialog[open]')
      const plan = dialog.locator('.connection-budget')
      const confirm = dialog.locator('.confirm-actions .primary')
      const detail = plan.locator('div').filter({ hasText: 'OpenRouter' })
      assert.match(await detail.innerText(), zh ? /必需 2.*含终审 1 次/ : /2 required.*incl. final review/)
      assert.match(await detail.innerText(), new RegExp(zh ? '剩余 ' + maxCalls + ' 次' : maxCalls + ' left'))
      await dialog.locator('.budget-control summary').click()
      await page.getByLabel(zh ? '每次输出 Token' : 'Output tokens per call', { exact: true }).fill('512')
      const usd = page.getByLabel(zh ? '任务总额 (USD)' : 'Task total (USD)', { exact: true })
      await usd.fill('0.04')
      if (maxCalls === 1) {
        await plan.getByRole('alert').waitFor()
        await dialog
          .locator('.error')
          .filter({ hasText: zh ? /需要 2 次，剩余 1 次/ : /Required 2, remaining 1/ })
          .waitFor()
        assert.equal(await confirm.isDisabled(), true)
        assert.equal(requests.length, 0)
        assert.deepEqual(errors, [])
        continue
      }
      await detail.filter({ hasText: '$0.0318' }).waitFor()
      assert.match(await plan.innerText(), zh ? /必需 4 次 · 可选最多 2 次/ : /4 required · up to 2 optional/)
      await usd.fill('0.022')
      await dialog.locator('.error').filter({ hasText: '$0.0318' }).waitFor()
      assert.equal(await confirm.isDisabled(), true)
      assert.equal(requests.length, 0)
      await plan.getByRole('button', { name: zh ? '仅保留必需步骤' : 'Keep required steps only' }).click()
      await detail.filter({ hasText: '$0.0212' }).waitFor()
      assert.match(await plan.innerText(), zh ? /必需 4 次 · 可选最多 0 次/ : /4 required · up to 0 optional/)
      assert.equal(requests.length, 0)
      await confirm.click()
      await page.locator('.follow-up').waitFor()
      const run = await page.evaluate(() => JSON.parse(localStorage.getItem('concentus:history:v1'))[0])
      assert.equal(run.team.reviewer, 1)
      assert.equal(run.team.callBudget, 4)
      assert.equal(run.limits.usd, 0.022)
      assert.equal(run.budget.calls, 4)
      assert.equal(run.budget.reservedUsd, 0.0212)
      assert.equal(run.results.at(-1).output, 'Reviewed')
      await page.locator('.send-receipt summary').click()
      await page.locator('.execution-log summary').click()
      await page.locator('.execution-log .execution-title b').first().waitFor()
      const stages = await page.locator('.send-receipt li strong').allInnerTexts()
      assert.equal(new Set(stages).size, 4)
      assert.match(stages.at(-1), zh ? /检验与汇总/ : /Review and synthesis/)
      assert.deepEqual(stages, await page.locator('.execution-log .execution-title b').allInnerTexts())
      assert.deepEqual(
        run.steps.map(({ provider, model }) => ({ provider, model })),
        steps,
      )
      assert.equal(requests.length, 4)
      assert.equal(requests[0].provider, 'ollama')
      assert.equal(requests.at(-1).provider, 'openrouter')
      for (const step of steps) {
        const actual = requests.filter((r) => r.provider === step.provider)
        assert.equal(actual.length, 2)
        for (const call of actual) {
          assert.equal(call.model, step.model)
          assert.equal(call.outputLimit, step === local ? 512 : 300)
          if (step === router) assert.deepEqual(call.maxPrice, { prompt: 1, completion: 2, request: 0 })
        }
      }
      assert.deepEqual(errors, [])
      console.log(
        'PASS',
        locale,
        'connection preflight, budget trimming, exact recipients, final review and spending',
      )
    } finally {
      await page.close()
      app.emit('shutdown')
      app.closeAllConnections()
      app.close()
    }
  }
}

// Exercise the actual confirmation modal and the durable history under
// connection-only caps. No live account, local files or external requests.
async function checkRelayAndResume(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const zh = locale === 'zh-CN'
  const next = { ...router, model: 'example/fast' }
  for (const relay of [true, false]) {
    const steps = relay ? [router, next, local] : [local, router]
    const maxCalls = relay ? 1 : 2
    const settings = { revision: 'dry-run', enabled: false, maxCalls, maxOutput: 2048 }
    const requests = [],
      errors = [],
      previews = []
    const models = [router.model, next.model]
    const app = createApp({
      discover: async () => [
        client(local),
        { ...client(router), models, verifiedModels: models, apiStatus: settings },
      ],
      quote: (model) => ({
        model,
        context: 10000,
        inputPrice: model === next.model ? undefined : 1,
        outputPrice: 2,
        outputLimit: model === next.model ? 768 : 512,
      }),
      apiSettings: () => ({ settings }),
      apiLimits: () => ({ calls: maxCalls, outputTokens: 2048 }),
      connectionRevision: () => settings.revision,
      async invoke({ provider, model, outputLimit }) {
        requests.push({ provider, model, outputLimit })
        if (relay) return { text: 'Part one.', limited: true }
        if (requests.length === 1)
          return JSON.stringify({
            tasks: [
              { id: 1, task: 'First' },
              { id: 2, task: 'Second' },
            ],
          })
        if (requests.length === 4) throw Error('Interrupted final review')
        return 'Draft ' + provider
      },
    })
    const page = await browser.newPage({ locale, reducedMotion: 'reduce', serviceWorkers: 'block' })
    page.setDefaultTimeout(12000)
    page.on('pageerror', (e) => errors.push(e.message))
    try {
      app.listen(0, '127.0.0.1')
      await once(app, 'listening')
      const base = 'http://127.0.0.1:' + app.address().port + '/'
      await page.route('**/*', (route) => {
        const request = route.request()
        if (!request.url().startsWith(base)) {
          errors.push('Unexpected request')
          return route.abort()
        }
        if (request.url().endsWith('/api/connection-plan')) previews.push(request.postDataJSON())
        return route.continue()
      })
      const preset = {
        id: 'caps',
        name: 'Limits',
        prompt: 'Compare the two draft plans.',
        steps,
        mode: relay ? 'relay' : 'parallel',
        demo: false,
        updatedAt: Date.now(),
        ...(relay ? { tokenLimit: 1024 } : { lead: 0, reviewer: 1, live: true, rounds: 1, callBudget: 4 }),
      }
      await page.addInitScript(
        (flow) => localStorage.setItem('concentus:flows:v1', JSON.stringify([flow])),
        preset,
      )
      await page.goto(base)
      await page.locator('.service .on').waitFor({ state: 'attached' })
      await page.getByTitle(preset.name, { exact: true }).click()
      await page.locator('button.send-task').click()
      const dialog = page.locator('dialog[open]')
      const budget = dialog.locator('.connection-budget')
      const confirm = dialog.locator('.confirm-actions .primary')
      await budget
        .locator('.model-cap')
        .filter({ hasText: relay ? /#1.*512/ : /#2.*512/ })
        .waitFor()
      assert.match(await budget.innerText(), /2048/)
      if (relay) {
        assert.match(await budget.innerText(), /#2.*768/)
        assert.match(
          await budget.innerText(),
          zh ? /完整接力 3 次.*可执行 1 次/ : /Full relay · 3 calls.*Reachable · 1 call/,
        )
        assert.equal(await confirm.isDisabled(), true)
        await dialog.locator('.budget-control summary').click()
        await page.getByLabel(zh ? '任务总额 (USD)' : 'Task total (USD)', { exact: true }).fill('0.1')
        await budget.getByText(zh ? /没有可核实/ : /No verified text rate/).waitFor()
        assert.equal(await confirm.isDisabled(), true)
        await budget.locator('.relay-prefix').click()
        await budget
          .locator('.model-cap')
          .filter({ hasText: /#1.*512/ })
          .waitFor()
        assert.equal(await budget.locator('.model-cap').count(), 1)
      }
      assert.equal(requests.length, 0)
      await confirm.click()
      const history = () => page.evaluate(() => JSON.parse(localStorage.getItem('concentus:history:v1')))
      if (relay) {
        await page.locator('.resume-relay button').first().waitFor()
        const [run] = await history()
        assert.equal(run.steps.length, 1)
        assert.equal(run.results[0].effectiveTokenLimit, 512)
        assert.equal(run.results[0].exhausted, true)
        assert.deepEqual(requests, [{ ...router, outputLimit: 512 }])
      } else {
        await page.locator('.resume-task button').click()
        await dialog
          .locator('.error')
          .filter({ hasText: zh ? /剩余 0 次/ : /remaining 0/ })
          .waitFor()
        assert.equal(await dialog.locator('.resume-confirm').isDisabled(), true)
        const stored = await history()
        assert.equal(stored.length, 1)
        assert.equal(stored[0].resumedBy, undefined)
        assert.equal(stored[0].apiCalls.openrouter, 2)
        assert.equal(requests.length, 4)
      }
      assert.ok(previews.length)
      assert.ok(
        previews.every(
          (p) =>
            !p.prompt && !p.resume && !p.resumeTeam && !p.sharedMaterial && p.steps.every((s) => !s.material),
        ),
      )
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
      app.emit('shutdown')
      app.closeAllConnections()
      app.close()
    }
  }
  console.log(
    'PASS',
    locale,
    'ordered opt-in relay prefix, per-model caps and exhausted resume without history changes',
  )
}

// Exercise transitions, not just the initial preview. No external account or network.
async function checkReapproval(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const zh = locale === 'zh-CN'
  const second = { ...router, model: 'example/fast' }
  const models = [router.model, second.model]
  const settings = { revision: 'review', enabled: false, maxCalls: 3, maxOutput: 2048 }
  const calls = [],
    errors = []
  let limit = 512
  const app = createApp({
    discover: async () => [
      client(local),
      { ...client(router), models, verifiedModels: models, apiStatus: settings },
    ],
    quote: (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: limit }),
    apiSettings: () => ({ settings }),
    apiLimits: () => ({ calls: 3, outputTokens: 2048 }),
    connectionRevision: () => settings.revision,
    async invoke({ provider, model, outputLimit, prompt }) {
      calls.push({ model, outputLimit, attached: prompt.includes('Directed fixture') })
      if (calls.length === 2) throw Error('fixture interrupted')
      return { text: 'Draft', limited: calls.length === 1, limitApplied: true }
    },
  })
  const page = await browser.newPage({ locale, reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(13000)
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
    await page.addInitScript((flow) => localStorage.setItem('concentus:flows:v1', JSON.stringify([flow])), {
      id: 'recheck',
      name: 'Recheck',
      prompt: 'Compare plans',
      steps: [router, second, local],
      mode: 'relay',
      demo: false,
      updatedAt: Date.now(),
      tokenLimit: 1024,
    })
    await page.goto(base)
    await page.locator('.service .on').waitFor({ state: 'attached' })
    await page.getByTitle('Recheck', { exact: true }).click()
    await page
      .locator('.composer textarea')
      .first()
      .evaluate((node) => {
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(new File(['Directed fixture'], 'notes.txt', { type: 'text/plain' }))
        node.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
      })
    await page.locator('.material-entry').waitFor()
    await page.locator('.material-panel .primary').click()
    await page.locator('.material-card select').first().selectOption({ index: 3 })
    await page.locator('button.send-task').click()
    const dialog = page.locator('dialog[open]')
    const caps = dialog.locator('.model-cap')
    const confirm = dialog.locator('.confirm-actions .primary')
    await caps.filter({ hasText: /#1.*512/ }).waitFor()
    const consent = dialog.locator('.material-consent input')
    await consent.check()
    limit = 1024
    await confirm.click()
    await caps.filter({ hasText: /#1.*1024/ }).waitFor()
    assert.match(await dialog.innerText(), /512 → 1024/)
    assert.equal(calls.length, 0)
    await dialog.locator('.budget-control summary').click()
    const output = page.getByLabel(zh ? '每次输出 Token' : 'Output tokens per call', { exact: true })
    await output.fill('128')
    await dialog.getByText(zh ? /接力每棒至少需要 256/ : /Relay requires at least 256/).waitFor()
    assert.equal(await caps.count(), 0)
    assert(await confirm.isDisabled())
    await output.fill('')
    await page.getByLabel(zh ? '任务总额 (USD)' : 'Task total (USD)', { exact: true }).fill('0.1')
    await dialog.getByText(zh ? /本次最多预留/ : /Maximum reservation/).waitFor()
    limit = 300
    await consent.check()
    await confirm.click()
    const retry = dialog.getByRole('button', { name: zh ? '重新检查' : 'Check again', exact: true })
    await retry.click()
    await caps.filter({ hasText: /#1.*300/ }).waitFor()
    await dialog.getByText(zh ? /本次最多预留/ : /Maximum reservation/).waitFor()
    assert.equal(calls.length, 0)
    assert.match(await dialog.locator('.relay-limit-preview').innerText(), /300/)
    await consent.check()
    await confirm.click()
    await page.locator('.resume-relay button').first().click()
    const select = page.getByLabel(zh ? '接手模型' : 'Continue with', { exact: true })
    await select.selectOption(JSON.stringify([second.provider, second.model]))
    await dialog.locator('.recipient-summary summary').click()
    const recipient = dialog.locator('.recipient-summary > div')
    assert.match(await recipient.innerText(), /#2.*example\/fast/)
    assert.doesNotMatch(await recipient.innerText(), /定向资料|Directed material/)
    await select.selectOption('original')
    const reuse = dialog.locator('.material-consent input')
    assert.equal(await reuse.isChecked(), false)
    await reuse.check()
    assert.match(await recipient.innerText(), /定向资料|Directed material/)
    await dialog.locator('button.primary').last().click()
    await dialog.locator('.confirm-actions button.primary').click()
    await page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem('concentus:history:v1') ?? '[]')[0]?.results.at(-1)?.status ===
        'done',
    )
    assert.deepEqual(
      calls.map((row) => [row.model, row.outputLimit, row.attached]),
      [
        [router.model, 300, false],
        [second.model, 300, true],
        [second.model, 300, true],
      ],
    )
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      locale,
      'catalog changes with and without USD, invalid target, directed retry and absolute slot',
    )
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    await checkLargeRecovery(browser)
    for (const locale of ['zh-CN', 'en-US']) {
      await checkReservations(browser, locale)
      await checkReapproval(browser, locale)
      await checkRelayAndResume(browser, locale)
      await checkAdmission(browser, locale)
      await run(browser, locale)
    }
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
