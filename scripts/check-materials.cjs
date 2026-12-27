// Exercise the actual composer, service, storage, scoped prompts and browser inputs.
// All model endpoints are local test doubles. No accounts or external files.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus materials '))
  const clients = ['codex', 'agy'].map((id) => ({
    id,
    status: 'ready',
    models: [],
    verifiedModels: [],
    detail: '',
  }))
  const calls = [],
    payloads = [],
    errors = []
  const app = createApp(
    {
      discover: async () => clients,
      invoke: async ({ provider, prompt }) => {
        calls.push({ provider, prompt })
        return 'verified ' + provider
      },
    },
    undefined,
    { dataDir },
  )
  let browser
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    browser = await chromium.launch({ channel: 'chrome' })
    const page = await browser.newPage({
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      viewport: { width: 1366, height: 882 },
    })
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (r) => {
      const req = r.request()
      if (req.url().startsWith(url)) {
        if (req.method() === 'POST') payloads.push(req.postData())
        return r.continue()
      }
      errors.push('Unexpected external request')
      return r.abort()
    })
    const l = (s) => page.locator(s)
    const click = (s) => l(s).click()
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const option = async (sel, index) => sel.selectOption({ index })
    const mode = async (name) => l('.mode-switch button').filter({ hasText: name }).click()
    const archive = async (name) => {
      if (process.env.CONCENTUS_MATERIAL_SHOTS)
        await page.screenshot({ path: join(process.env.CONCENTUS_MATERIAL_SHOTS, name + '.png') })
    }
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    assert.match(await page.title(), /Concentus/)
    await mode('并行对比')
    await click('.add-material')
    await l('.material-menu').waitFor()
    assert.equal(await l('.material-panel input[type=file]').isVisible(), false)
    await archive('menu')
    const batch = ['common-log', 'private-source', 'do-not-send']
    const choosing = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /添加文件或图片/ }).click()
    const chooser = await choosing
    assert.ok(chooser.isMultiple())
    await chooser.setFiles(
      batch.map((name) => ({
        name: name + '.log',
        mimeType: 'text/plain',
        buffer: Buffer.from(name + ' 中文'),
      })),
    )
    await l('.material-entry').last().waitFor()
    assert.equal(await l('.material-entry').count(), 3)
    await click('.material-panel .primary')
    const selects = l('.material-card select')
    await selects.nth(2).waitFor()
    assert.deepEqual(await selects.evaluateAll((xs) => xs.map((x) => x.value)), ['', '', ''])
    await click('.material-idea')
    assert.match(await l('.composer textarea').inputValue(), /日志/)
    await option(selects.nth(0), 1)
    await option(selects.nth(1), 2)
    await mode('并行协作')
    assert.deepEqual(await selects.evaluateAll((xs) => xs.map((x) => x.value)), ['', '', ''])
    await option(selects.nth(1), 2)
    await click('.send-task')
    await l('.material-consent').waitFor()
    assert.ok(await btn('确认执行').isDisabled())
    await l('.material-consent input').check()
    await page.keyboard.press('Escape')
    await mode('并行对比')
    await option(selects.nth(0), 1)
    await option(selects.nth(1), 2)
    await l('.material-read').nth(1).click()
    await l('.material-panel textarea').fill('PRIVATE_STEP_A')
    await click('.material-panel .primary')
    await archive('composer')
    for (const width of [375, 320, 1050, 1366]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'Overflow at ' + width,
      )
      if (width === 375) await archive('mobile')
    }
    const preview = l('dialog .privacy-preview')
    const toggle = preview.locator('summary')
    const composer = l('.composer textarea')
    const original = await composer.inputValue()
    const sample = 'UTC+08:00 password=PREVIEW_ONLY_577'
    await composer.fill(sample)
    await click('.send-task')
    await toggle.click()
    await preview.locator('pre').first().waitFor()
    assert.match(await preview.innerText(), /时区.*疑似凭据/)
    assert.doesNotMatch(await preview.textContent(), /PREVIEW_ONLY_577/)
    assert.match(await preview.innerText(), /已隐藏此项/)
    await btn('返回编辑').click()
    assert.equal(await composer.inputValue(), sample)
    await composer.fill(original)
    await click('.send-task')
    await l('dialog .material-summary').waitFor()
    await click('dialog .recipient-summary summary')
    const scope = l('dialog .recipient-summary > div')
    await scope.first().waitFor()
    assert.match(await scope.first().innerText(), /附件与引用 2/)
    assert.match(await scope.last().innerText(), /附件与引用 1/)
    await click('dialog .recipient-summary summary')
    assert.doesNotMatch(await l('dialog .material-summary').textContent(), /do-not-send/)
    assert.doesNotMatch(await preview.textContent(), /PRIVATE_STEP_A|common-log|do-not-send/)
    await toggle.click()
    await preview.locator('pre').first().waitFor()
    assert.match(await preview.innerText(), /common-log 中文/)
    assert.match(await preview.innerText(), /PRIVATE_STEP_A/)
    assert.doesNotMatch(await preview.textContent(), /do-not-send/)
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await archive('send-preview-' + width)
    }
    await toggle.click()
    await preview.locator('pre').first().waitFor({ state: 'detached' })
    assert.doesNotMatch(await preview.textContent(), /PRIVATE_STEP_A|common-log|do-not-send/)
    await archive('approval')
    assert.equal(calls.length, 0)
    await btn('确认执行').click()
    await l('.follow-up').waitFor()
    assert.equal(calls.length, 2)
    assert.ok(calls.every((x) => x.prompt.includes('common-log 中文')))
    assert.match(calls.find((x) => x.provider === 'codex').prompt, /PRIVATE_STEP_A/)
    assert.doesNotMatch(calls.find((x) => x.provider === 'agy').prompt, /PRIVATE_STEP_A/)
    assert.doesNotMatch(JSON.stringify(payloads), /do-not-send/)
    assert.doesNotMatch(JSON.stringify(payloads), /materialCounts/)
    await click('.send-receipt summary')
    const recipients = await l('.send-receipt li').allInnerTexts()
    assert.equal(recipients.length, 2)
    assert.match(recipients[0], /附件与引用 2/)
    assert.match(recipients[1], /附件与引用 1/)
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /do-not-send/)
    assert.equal(await l('.follow-up .material-card').count(), 0)
    await click('.follow-up .add-material')
    await btn('引用历史任务').click()
    await l('.material-history button').first().click()
    await l('.material-history button').filter({ hasText: 'verified codex' }).click()
    await click('.material-panel .primary')
    assert.equal(await l('.follow-up .material-card select').inputValue(), '')
    await l('.follow-up .composer textarea').evaluate((node) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['from drop'], 'test.txt', { type: 'text/plain' }))
      node.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
    })
    await l('.material-entry').waitFor()
    assert.equal(await l('.material-entry textarea').inputValue(), 'from drop')
    await click('.material-panel .primary')
    await l('.follow-up .composer textarea').evaluate((node) => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File(['from paste'], 'paste.md', { type: 'text/plain' }))
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    })
    await l('.material-entry').waitFor()
    assert.equal(await l('.material-entry textarea').inputValue(), 'from paste')
    await click('.material-panel .primary')
    assert.equal(await l('.follow-up .material-card').count(), 3)
    assert.equal(calls.length, 2)
    assert.equal(await l('vite-error-overlay, nextjs-portal').count(), 0)
    assert.deepEqual(errors, [])
    console.log(
      'PASS attachment scope, review, switch, local-only, comparison, history, clipboard, drop and responsive composer',
    )
  } finally {
    await browser?.close()
    app.closeAllConnections()
    await new Promise((resolve) => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
}
check().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
