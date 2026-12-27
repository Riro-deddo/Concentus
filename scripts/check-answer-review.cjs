// Browser regression for optional Auto review. Only the two local fixtures below can answer.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

const models = ['fixture-first', 'fixture-reviewer']
const clients = [{ id: 'codex', status: 'ready', models, verifiedModels: models, detail: '' }]
const valid = '{"status":"ready"}'
const invalid = 'PRIVATE_FIRST_RESPONSE'
const readProfiles = () => JSON.parse(localStorage.getItem('concentus:model-performance:v1') || '[]')

async function check(browser, scenario, english) {
  const { createApp } = await import('../server/http.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus review QA '))
  const t = (zh, en) => (english ? en : zh)
  const prompt =
    scenario === 'long'
      ? '请返回合法 JSON，字段为 status。内容为“'.padEnd(11998, '甲') + '”'
      : t('请返回合法 JSON，字段为 status。', 'Return valid JSON with a status field.')
  const follow = t('再写一个简短标题。', 'Write a short title.')
  const title = t('准备就绪', 'Ready for launch')
  const calls = [],
    requests = [],
    errors = []
  const shouldReview = scenario === 'approved'
  const firstValid = scenario === 'valid'
  const app = createApp(
    {
      discover: async () => clients,
      invoke: async ({ provider, model, prompt, onUsage }) => {
        calls.push({ provider, model, prompt })
        onUsage?.({ inputTokens: 100, outputTokens: 20 })
        if (scenario === 'retry' && calls.length === 2) throw Error('review failed')
        if (scenario === 'rejected' && calls.length === 2) return 'second-draft-marker'
        if (calls.length === (scenario === 'retry' ? 4 : 3)) return title
        return calls.length === 1 && !firstValid ? invalid : valid
      },
    },
    undefined,
    { dataDir },
  )
  let page
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    // A fresh context also prevents learned rankings from changing the next test.
    page = await browser.newPage({
      locale: t('zh-CN', 'en-US'),
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      viewport: { width: 1366, height: 882 },
    })
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (route) => {
      const req = route.request()
      if (!req.url().startsWith(url)) {
        errors.push('Unexpected external request')
        return route.abort()
      }
      if (req.method() === 'POST') requests.push(req.postData() || '')
      return route.continue()
    })
    const l = (selector) => page.locator(selector)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.mode-switch button')
      .filter({ hasText: t('自动', 'Auto') })
      .click()
    await l('.composer textarea').fill(prompt)
    await l('.send-task').click()
    const summary = l('dialog .auto-plan')
    const consent = page.getByRole('checkbox', { name: t(/允许以下模型复核一次/, /allow one review by/) })
    await summary.waitFor()
    await consent.waitFor()
    await consent.check()
    assert.match(await summary.textContent(), /1–2/)
    assert.match(await l('dialog .material-consent').textContent(), /fixture-reviewer/)
    assert.match(await l('dialog .material-consent').textContent(), t(/不转发首答/, /Only the question/))
    if (scenario === 'declined') await consent.uncheck()
    if (scenario === 'budget') {
      await l('dialog .budget-control summary').click()
      // There would be room for a second call. Any explicit budget still disables review.
      await page.getByLabel(t('最多调用次数', 'Max calls'), { exact: true }).fill('2')
      await l('dialog .material-consent')
        .filter({ hasText: t(/不追加调用/, /Disabled while/) })
        .waitFor()
      assert.equal(await consent.isDisabled(), true)
    }
    if (scenario === 'declined' || scenario === 'budget') {
      assert.equal(await consent.isChecked(), false)
      assert.doesNotMatch(await summary.textContent(), /1–2/)
    }
    assert.equal(calls.length, 0)
    await button(t('确认执行', 'Confirm run')).click()
    const exchange = l('.chat-latest')
    if (scenario === 'rejected') {
      const warning = exchange.locator('.review-disposition')
      await warning.waitFor()
      const accept = button(t('仍采用复核稿', 'Accept review anyway'))
      const scope = exchange.locator('.tools .export-scope')
      await scope.selectOption('answer')
      assert.ok(await exchange.locator('.tools .export-scope + button').isDisabled())
      await button(t('仅重试复核', 'Retry review only')).click()
      await button(t('取消', 'Cancel')).click()
      assert.equal(calls.length, 2)
      await accept.click()
      await warning.filter({ hasText: t(/已由你采用/, /Accepted by you/) }).waitFor()
      assert.equal(await page.evaluate(() => window.concentusFlushHistory()), true)
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      await l('.history-entry > button:first-child').first().click()
      await warning.filter({ hasText: t(/已由你采用/, /Accepted by you/) }).waitFor()
      await scope.selectOption('answer')
      assert.ok(await exchange.locator('.tools .export-scope + button').isEnabled())
      assert.equal(calls.length, 2)
      await l('.follow-up textarea').fill(follow)
      await l('.follow-up .send-task').click()
      await button(t('确认执行', 'Confirm run')).click()
      await exchange.locator('.turn-response').filter({ hasText: title }).waitFor()
      assert.equal(calls.length, 3)
      assert.deepEqual(JSON.parse(calls[2].prompt.split('\n').at(-1)), {
        history: [{ question: prompt, answer: 'second-draft-marker' }],
      })
      assert.ok(!requests.some((data) => data.includes('"acceptedReview"')))
      assert.deepEqual(errors, [])
      console.log('PASS review adoption', t('zh', 'en'))
      return
    }
    if (scenario === 'long') {
      await exchange.locator('.turn-response').filter({ hasText: valid }).waitFor()
      assert.equal(calls.length, 2)
      assert.equal(calls[0].prompt, prompt)
      assert.equal(calls[1].prompt, prompt)
      assert.match(await exchange.innerText(), /完整原题，未附加纠错提示/)
      assert.deepEqual(errors, [])
      console.log('PASS review with a near-limit question, no hint or truncation')
      return
    }
    if (scenario === 'retry') {
      const retry = button(t('仅重试复核', 'Retry review only'))
      await retry.waitFor()
      await retry.click()
      await button(t('取消', 'Cancel')).click()
      assert.equal(calls.length, 2)
      await retry.click()
      await button(t('确认重试', 'Confirm retry')).click()
      await exchange.locator('.turn-response').filter({ hasText: valid }).waitFor()
      assert.equal(calls.length, 3)
      assert.equal(calls[2].model, models[1])
      assert.deepEqual(calls[2], calls[1])
      assert.ok(!calls[2].prompt.includes(invalid))
      assert.ok(calls[2].prompt.startsWith(prompt + '\n\n'))
      assert.equal(await exchange.locator('.user-message').textContent(), prompt)
      if (!english) {
        assert.equal(await page.evaluate(() => window.concentusFlushHistory()), true)
        await page.reload()
        await l('.service .on').waitFor({ state: 'attached' })
        await l('.history-entry > button:first-child').first().click()
        await exchange.locator('.turn-response').filter({ hasText: valid }).waitFor()
        assert.equal(await exchange.locator('.user-message').textContent(), prompt)
      }
      for (const scope of ['full', 'answer']) {
        await exchange.locator('.tools .export-scope').selectOption(scope)
        const [file] = await Promise.all([
          page.waitForEvent('download'),
          exchange.locator('.tools .export-scope + button').click(),
        ])
        const report = await readFile(await file.path(), 'utf8')
        assert.equal(report.includes(prompt), scope === 'full')
        assert.equal(report.includes(t('系统纠错提示', 'system correction hint')), scope === 'full')
        assert.ok(report.includes(valid))
        assert.ok(!report.includes(invalid) && !report.includes(calls[2].prompt))
      }
      await l('.follow-up textarea').fill(follow)
      await l('.follow-up .send-task').click()
      const recipients = l('dialog .recipient-summary')
      await recipients.locator('summary').click()
      await recipients.locator(':scope > div').first().waitFor()
      assert.equal(await recipients.locator(':scope > div').count(), 1)
      assert.ok((await recipients.innerText()).includes(models[1]))
      assert.ok(!(await recipients.innerText()).includes(models[0]))
      await button(t('确认执行', 'Confirm run')).click()
      await exchange.locator('.turn-response').filter({ hasText: title }).waitFor()
      assert.equal(calls.length, 4)
      assert.equal(calls[3].model, models[1])
      assert.deepEqual(JSON.parse(calls[3].prompt.split('\n').at(-1)), {
        history: [{ question: prompt, answer: valid }],
      })
      assert.ok(!requests.some((data) => /"reviewInput"|"autoPool"|"correctionChecks"/.test(data)))
      assert.deepEqual(errors, [])
      console.log('PASS client-only review retry', t('zh', 'en'))
      return
    }
    const expected = shouldReview ? 2 : 1
    async function verifyAnswers() {
      await exchange.locator('.chat-activity .tools').waitFor()
      const outputs = exchange.locator('.turn-response')
      assert.equal(await outputs.count(), expected)
      assert.ok((await outputs.first().textContent()).includes(firstValid ? valid : invalid))
      if (shouldReview) assert.ok((await outputs.last().textContent()).includes(valid))
      const text = await exchange.textContent()
      assert.equal(text.includes(t('本地校验未通过 · JSON', 'Local checks failed · JSON')), !firstValid)
      assert.equal(
        text.includes(t('本地校验通过 · JSON', 'Local checks passed · JSON')),
        firstValid || shouldReview,
      )
      assert.equal(text.includes(t('已请求独立复核', 'An independent review was requested')), shouldReview)
      assert.deepEqual(await exchange.locator('.usage-summary tfoot td').allTextContents(), [
        String(expected),
        String(100 * expected),
        String(20 * expected),
      ])
      const log = exchange.locator('.execution-log')
      if (!(await log.evaluate((e) => e.open))) await log.locator('summary').click()
      const details = log.locator('.execution-context')
      await details.first().waitFor()
      assert.equal(await details.count(), expected)
      assert.match(
        await details.first().innerText(),
        t(/已发起调用.*候选排序第 1/, /Dispatched.*Candidate rank 1/),
      )
      if (shouldReview)
        assert.match(
          await details.last().innerText(),
          t(/首答未通过.*JSON 格式.*独立复核/, /First answer failed.*JSON syntax.*Independent review/),
        )
      await log.locator('summary').click()
      assert.equal(calls.length, expected)
    }
    await verifyAnswers()
    assert.deepEqual(calls[0], { provider: 'codex', model: models[0], prompt })
    if (shouldReview) {
      assert.equal(calls[1].model, models[1])
      assert.ok(calls[1].prompt.startsWith(prompt + '\n\n'))
      assert.match(calls[1].prompt.slice(prompt.length), t(/仅返回合法 JSON/, /Return only valid JSON/))
    }
    // Neither the first answer nor unapproved alternate routes travel in a service request.
    assert.ok(
      !requests.some(
        (data) =>
          data.includes(invalid) ||
          data.includes('autoPool') ||
          data.includes('"selection"') ||
          data.includes('"correctionChecks"'),
      ),
    )
    assert.equal(requests.filter((data) => data.includes(models[1])).length, shouldReview ? 1 : 0)
    const profiles = await page.evaluate(readProfiles)
    assert.equal(profiles.length, expected)
    assert.ok(!JSON.stringify(profiles).includes(prompt))
    assert.ok(!JSON.stringify(profiles).includes(invalid))
    for (const [i, model] of models.slice(0, expected).entries()) {
      const row = profiles.find((r) => r.model === model)
      assert.equal(row.kind, 'structured')
      assert.equal(row.attempts, 1)
      assert.equal(row.checks, 1)
      assert.equal(row.passed, i === 0 && !firstValid ? 0 : 1)
    }
    if (shouldReview) {
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      await l('aside').getByTitle(prompt, { exact: true }).click()
      await verifyAnswers()
      assert.deepEqual(await page.evaluate(readProfiles), profiles)

      // Follow up in the reopened thread. Both display memory and the actual
      // service payload must use the reviewed reply, never the rejected one.
      await l('.follow-up textarea').fill(follow)
      await l('.follow-up .send-task').click()
      await summary.waitFor()
      assert.equal(await consent.count(), 0)
      assert.equal(calls.length, 2)
      await button(t('确认执行', 'Confirm run')).click()
      await exchange.locator('.turn-response').filter({ hasText: title }).waitFor()
      assert.equal(calls.length, 3)
      assert.ok(calls[2].prompt.startsWith(follow + '\n\n'))
      assert.deepEqual(JSON.parse(calls[2].prompt.split('\n').at(-1)), {
        history: [{ question: prompt, answer: valid }],
      })
      assert.ok(!requests.some((data) => data.includes(invalid)))
      const previous = l('.earlier-turns')
      assert.equal(await previous.locator('.earlier-answer').count(), 1)
      assert.ok((await previous.locator('.turn-response').textContent()).includes(valid))
      assert.ok((await previous.locator('h3').textContent()).includes(models[1]))
      assert.ok(!(await previous.textContent()).includes(models[0]))
      assert.ok(!(await previous.textContent()).includes(invalid))
    }
    assert.deepEqual(errors, [])
    console.log('PASS Auto correction', scenario, t('zh', 'en'))
  } catch (error) {
    console.error('Auto correction', scenario, t('zh', 'en'), errors)
    throw error
  } finally {
    await page?.close()
    app.closeAllConnections()
    await new Promise((resolve) => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    await check(browser, 'approved', false)
    await check(browser, 'approved', true)
    await check(browser, 'rejected', false)
    await check(browser, 'rejected', true)
    await check(browser, 'retry', false)
    await check(browser, 'retry', true)
    await check(browser, 'long', false)
    await check(browser, 'declined', false)
    await check(browser, 'budget', true)
    await check(browser, 'valid', false)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
