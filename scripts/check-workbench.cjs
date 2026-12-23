// Run against the built workbench in an isolated profile. No provider or update traffic.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const ids = ['codex', 'agy', 'gemini', 'claude']
  const clients = ids.map((id) => ({ id, status: 'ready', models: [], verifiedModels: [], detail: '' }))
  const app = createApp({
    discover: async () => clients,
    invoke: async () => assert.fail('Unexpected provider request'),
  })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url)) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    await page.goto(url)
    await page.evaluate((ids) => {
      const history = ['first', 'second'].map((id, i) => ({
        id,
        prompt: id,
        time: Date.now() - i,
        mode: 'parallel',
        demo: true,
        steps: ids.map((provider) => ({ provider, model: '', instruction: '' })),
        results: ids.map((_, n) => ({ status: 'done', output: String.fromCharCode(65 + n).repeat(9000) })),
      }))
      localStorage.setItem('concentus:history:v1', JSON.stringify(history))
    }, ids)
    const l = (s) => page.locator(s)
    const reload = async () => {
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      assert.equal(page.url(), url)
      assert.match(await page.title(), /Concentus/)
      assert.equal(await l('vite-error-overlay, nextjs-portal').count(), 0)
    }
    const select = async (i) => {
      await l('.history-entry > button:first-child').nth(i).click()
      await l('.follow-up textarea').waitFor()
    }
    const openSettings = async () => {
      await l('.bottom button').click()
      await l('.draft-setting button[role=switch]').click()
    }
    await reload()
    const composer = l('.task-home textarea')
    await composer.fill('unfinished task')
    const input = l('.follow-up textarea')
    await select(0)
    await input.fill('first draft')
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    assert.equal(await composer.inputValue(), 'unfinished task')
    await select(1)
    await input.fill('second draft')
    for (let i = 0; i < 10; i++) {
      await select(i % 2)
      assert.equal(await input.inputValue(), i % 2 ? 'second draft' : 'first draft')
    }
    await select(0)
    assert.equal(
      await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('concentus:draft:'))),
      false,
    )
    await openSettings()
    await page.keyboard.press('Escape')
    await l('.follow-context > details > summary').click()
    assert.equal(await l('.context-item').count(), 4)
    await l('.context-item').nth(1).locator('button').click()
    assert.equal(await l('.context-item input:checked').count(), 1)
    const expiry = () =>
      page.evaluate(() => JSON.parse(localStorage.getItem('concentus:draft:v1:compose')).expires)
    const expiryBefore = await expiry()
    await reload()
    assert.equal(await composer.inputValue(), 'unfinished task')
    assert.equal(await expiry(), expiryBefore)
    await select(1)
    assert.equal(await input.inputValue(), 'second draft')
    await select(0)
    assert.equal(await input.inputValue(), 'first draft')
    await l('.follow-context > details > summary').click()
    assert.equal(await l('.context-item input:checked').count(), 1)
    assert.ok(await l('.context-item').nth(1).locator('input').isChecked())
    const preview = await l('.context-item pre').textContent()
    assert.equal(preview, 'B'.repeat(9000))
    await openSettings()
    await l('.draft-setting .danger').click()
    await page.keyboard.press('Escape')
    await reload()
    await select(0)
    assert.equal(await input.inputValue(), '')
    assert.equal(await l('.history-entry').count(), 2)
    assert.deepEqual(errors, [])
    console.log(
      'PASS independent drafts, opt-in restore, selected long answer preview, clearing and history retention',
    )
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
check().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
