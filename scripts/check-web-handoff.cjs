// Real local relay orchestration, synthetic model output and a stubbed
// clipboard. Never visit a website or read/write the system clipboard.
const assert = require('node:assert/strict')
const { once } = require('node:events')

module.exports = async function checkHandoff(browser) {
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
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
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
        value: { writeText: async (text) => window.mock.written.push(text) },
      })
      window.open = () => {
        window.mock.opened++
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
    const copy = button('仅复制任务')
    const open = button('复制任务并打开官网')
    await handoff.getByText(/本步任务疑似含凭据/).waitFor()
    assert.equal(calls, 1)
    assert.equal(await handoff.locator('pre,a').count(), 0)
    assert.ok(await open.isDisabled())
    assert.ok(await copy.isDisabled())
    assert.doesNotMatch(await handoff.textContent(), /synthetic-transcript/)
    assert.deepEqual(await mock(), { opened: 0, written: [] })
    await button('编辑脱敏副本').click()
    const editor = handoff.getByLabel('本步脱敏副本')
    assert.equal(await editor.inputValue(), '')
    const safe = 'Please check the dates only.'
    await editor.fill(safe)
    const interrupt = (route) => route.fulfill({ json: {} })
    await page.route('**/api/privacy-check', interrupt)
    await button('使用副本并重查').click()
    await button('重试检查').waitFor()
    assert.ok(await copy.isDisabled())
    assert.ok(await open.isDisabled())
    await page.unroute('**/api/privacy-check', interrupt)
    await button('重试检查').click()
    await handoff.locator('.handoff-tools .primary:enabled').waitFor()
    // A successful preview cannot authorize a later failed clipboard check.
    await page.route('**/api/privacy-check', interrupt)
    await open.click()
    await button('重试检查').waitFor()
    assert.deepEqual(await mock(), { opened: 0, written: [] })
    await page.unroute('**/api/privacy-check', interrupt)
    await button('重试检查').click()
    await copy.click()
    await page.waitForFunction(() => window.mock.written.length === 1)
    assert.deepEqual(await mock(), { opened: 0, written: [safe] })
    await open.click()
    await page.waitForFunction(() => window.mock.opened === 1)
    assert.deepEqual(await mock(), { opened: 1, written: [safe, safe] })
    await handoff.locator('textarea').fill(flag)
    await handoff.getByText(/回复疑似含凭据/).waitFor()
    assert.ok(await handoff.locator('.actions .primary').isDisabled())
    assert.deepEqual(issues, [])
    console.log('PASS manual relay review, retry, redacted copy, final clipboard check and reply guard')
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
