// Real local relay orchestration, synthetic model output and a stubbed
// clipboard. Never visit a website or read/write the system clipboard.
const assert = require('node:assert/strict')
const { once } = require('node:events')

module.exports = async function checkHandoff(browser) {
  for (const locale of ['zh-CN', 'en-US']) await verify(browser, locale)
}

async function verify(browser, locale) {
  const t = (zh, en) => (locale === 'zh-CN' ? zh : en)
  const { createApp } = await import('../server/http.mjs')
  const { createConnections } = await import('../server/connections.mjs')
  const flag = 'Authorization: Bearer synthetic-transcript-92572'
  let calls = 0
  const native = {
    discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }],
    invoke: async () => {
      calls++
      return (
        'Clean intro\n<concentus-handoff>' +
        JSON.stringify({ progress: flag, next: 'ordinary next step' }) +
        '</concentus-handoff>'
      )
    },
  }
  const service = createConnections({ native, fetchImpl: async () => assert.fail('External request') })
  const app = createApp(service, undefined, { resources: () => ({ cores: 4, freeBytes: 2 ** 32 }) })
  const page = await browser.newPage({ locale, reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  const mock = () => page.evaluate(() => window.mock)
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await page.addInitScript(() => {
      window.mock = { opened: 0, written: [] }
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            if (window.denyCopy) throw Error('Clipboard declined')
            if (window.holdCopy)
              await new Promise((resolve) => {
                window.releaseCopy = resolve
              })
            window.mock.written.push(text)
          },
          readText: async () => {
            throw Error('Clipboard declined')
          },
        },
      })
      window.open = () => {
        window.mock.opened++
        if (window.blockPopup) throw Error('Blocked')
        return null
      }
    })
    await page.goto(origin)
    await page.locator('.service .on').waitFor({ state: 'attached' })
    const flow = {
      id: 'handoff',
      name: 'Manual relay',
      prompt: 'Review sample calendar',
      updatedAt: Date.now(),
      demo: false,
      mode: 'relay',
      tokenLimit: 1024,
      steps: ['codex', 'moonshotWeb'].map((provider) => ({ provider, model: '' })),
    }
    await page.evaluate((flow) => {
      const key = 'concentus:flows:v1'
      localStorage.setItem(key, JSON.stringify([flow]))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    }, flow)
    await page.getByTitle(flow.name, { exact: true }).click()
    await page.locator('button.send-task').click()
    await page.locator('dialog[open] .primary').click()
    const handoff = page.locator('div.handoff')
    const button = (name) => handoff.getByRole('button', { name, exact: true })
    const copy = button(t('仅复制任务', 'Copy task only'))
    const open = button(t('复制任务并打开官网', 'Copy task and open website'))
    const link = handoff.getByRole('link', { name: t('打开官网', 'Open website'), exact: true })
    const retry = button(t('重试检查', 'Retry check'))
    const edit = button(t('编辑脱敏副本', 'Edit a redacted copy'))
    const blocked = handoff.getByText(/本步任务疑似含凭据|Possible credential in this step/)
    await blocked.waitFor()
    assert.equal(calls, 1)
    assert.equal(await handoff.locator('pre,a').count(), 0)
    assert.ok(await open.isDisabled())
    assert.ok(await copy.isDisabled())
    assert.doesNotMatch(await handoff.textContent(), /synthetic-transcript/)
    assert.deepEqual(await mock(), { opened: 0, written: [] })
    await edit.click()
    const editor = handoff.getByLabel(t('本步脱敏副本', 'Redacted copy for this step'))
    assert.equal(await editor.inputValue(), '')
    const safe = 'Please check the dates only.'
    await editor.fill(safe)
    // An edit must survive navigation, but not follow the step number into a
    // different run, even when the prompt and the provider are identical.
    await page.locator('aside nav button').first().click()
    await page.getByTitle(flow.name, { exact: true }).click()
    await page.locator('button.send-task').click()
    await page.locator('dialog[open] .primary').click()
    await blocked.waitFor()
    assert.equal(calls, 2)
    assert.equal(await editor.count(), 0)
    await edit.click()
    assert.equal(await editor.inputValue(), '')
    const rows = page.locator('.desk-item[data-phase=waiting] .desk-open')
    await rows.first().click()
    assert.equal(await editor.inputValue(), safe)
    assert.ok(await open.isDisabled())
    const interrupt = (route) => route.fulfill({ json: {} })
    await page.route('**/api/privacy-check', interrupt)
    await button(t('使用副本并重查', 'Use copy and recheck')).click()
    await retry.waitFor()
    assert.ok(await copy.isDisabled())
    assert.ok(await open.isDisabled())
    await page.unroute('**/api/privacy-check', interrupt)
    await retry.click()
    await handoff.locator('.handoff-tools .primary:enabled').waitFor()
    // Returning to an approved copy must start a new local check. It cannot
    // expose the original or retain approval after a failed recheck.
    await rows.last().click()
    assert.equal(await editor.inputValue(), '')
    await page.route('**/api/privacy-check', interrupt)
    await rows.first().click()
    await retry.waitFor()
    assert.equal(await handoff.locator('pre,a').count(), 0)
    assert.ok(await open.isDisabled())
    await page.unroute('**/api/privacy-check', interrupt)
    await retry.click()
    await link.waitFor()
    // A successful preview cannot authorize a later failed clipboard check.
    await page.route('**/api/privacy-check', interrupt)
    await open.click()
    await retry.waitFor()
    assert.deepEqual(await mock(), { opened: 0, written: [] })
    await page.unroute('**/api/privacy-check', interrupt)
    await retry.click()
    await copy.click()
    await page.waitForFunction(() => window.mock.written.length === 1)
    assert.deepEqual(await mock(), { opened: 0, written: [safe] })
    await open.click()
    await page.waitForFunction(() => window.mock.opened === 1)
    assert.deepEqual(await mock(), { opened: 1, written: [safe, safe] })
    await handoff.getByText(/如页面没有打开|If the page did not open/).waitFor()
    assert.ok(await link.isVisible())
    assert.equal(await link.getAttribute('href'), 'https://www.kimi.com/')
    await page.evaluate(() => {
      window.denyCopy = true
    })
    await open.click()
    await handoff.getByText(/无法写入剪贴板|Clipboard unavailable/).waitFor()
    assert.deepEqual(await mock(), { opened: 1, written: [safe, safe] })
    assert.equal(await handoff.locator('details[open] pre').innerText(), safe)
    assert.ok(await link.isVisible())
    await page.evaluate(() => {
      window.denyCopy = false
      window.blockPopup = true
    })
    await page.setViewportSize({ width: 360, height: 740 })
    await open.click()
    await page.waitForFunction(() => window.mock.opened === 2)
    await link.waitFor()
    assert.equal(await handoff.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
    assert.deepEqual(await mock(), { opened: 2, written: [safe, safe, safe] })
    assert.equal(await page.evaluate((text) => JSON.stringify(localStorage).includes(text), safe), false)
    await button(t('粘贴回复', 'Paste reply')).click()
    await handoff.getByText(/请在输入框中手动粘贴回复|Paste the reply into the text box manually/).waitFor()
    await handoff.locator('textarea').fill(flag)
    await handoff.getByText(/回复疑似含凭据|Possible credential in reply/).waitFor()
    assert.ok(await handoff.locator('.actions .primary').isDisabled())
    // A delayed clipboard completion must never launch a tab for a stopped task.
    await page.setViewportSize({ width: 1280, height: 780 })
    await page.evaluate(() => {
      window.holdCopy = true
      window.blockPopup = false
    })
    await open.click()
    await page.waitForFunction(() => !!window.releaseCopy)
    await page.locator('.desk-item[data-selected=true] .desk-stop').click()
    await handoff.waitFor({ state: 'detached' })
    await page.evaluate(() => window.releaseCopy())
    await page.waitForFunction(() => window.mock.written.length === 4)
    assert.equal((await mock()).opened, 2)
    assert.equal(calls, 2)
    assert.deepEqual(issues, [])
    console.log(
      'PASS',
      locale,
      'manual relay, task-local edits, recheck on return, clipboard and popup fallback, reply guard',
    )
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
