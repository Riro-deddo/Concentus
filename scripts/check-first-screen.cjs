// Cold browser contexts catch dynamic imports that a static bundle graph misses.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { chromium } = require('playwright-core')

async function measure(createApp, browser, locale, count) {
  const clients = ['codex', 'agy'].slice(0, count).map((id) => ({
    id,
    status: 'ready',
    cliInstalled: true,
    models: [],
    detail: '',
    verifiedModels: [id === 'codex' ? 'gpt-5.4' : 'gemini-3-pro'],
  }))
  const app = createApp({ discover: async () => clients, invoke: () => assert.fail('Unexpected task') })
  const page = await browser.newPage({
    locale,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    viewport: { width: 1366, height: 820 },
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.locator('.service .on').waitFor({ state: 'attached' })
    const prompt = page.locator('.composer textarea')
    await prompt.focus()
    await page.locator('.composer .send-task:enabled').waitFor()
    assert.ok(await prompt.evaluate((el) => el === document.activeElement && !el.readOnly && !el.disabled))
    const interactive = Math.round(await page.evaluate(() => performance.now()))
    await page.waitForLoadState('networkidle')
    const brands = await page
      .locator('.composer .mini-logos img')
      .evaluateAll((images) =>
        images.map((img) => img.complete && img.naturalWidth > 0 && img.dataset.publisher),
      )
    assert.deepEqual(brands, ['openai', 'google'].slice(0, count))
    const scripts = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((e) => new URL(e.name).pathname.endsWith('.js'))
        .map((e) => ({ size: e.decodedBodySize, name: new URL(e.name).pathname })),
    )
    const bytes = scripts.reduce((sum, s) => sum + s.size, 0)
    const english = locale === 'en-US'
    const limit = 455000 + (count - 1) * 7000 + (english ? 31000 : 0)
    console.log(locale, count, 'clients, JS', bytes, 'bytes, composer interactive', interactive, 'ms')
    assert.ok(scripts.length && scripts.every((s) => s.size > 0), 'Missing browser byte counters')
    assert.equal(
      scripts.some((s) => s.name.includes('system-messages')),
      english,
    )
    assert.ok(!scripts.some((s) => s.name.includes('publisher-icons')), 'Loaded the entire logo catalog')
    assert.ok(!scripts.some((s) => s.name.includes('token-worker')), 'Tokenizer loaded before user input')
    assert.ok(!scripts.some((s) => s.name.includes('TaskList-')), 'Loaded the task list on an empty desk')
    assert.ok(bytes < limit, 'First screen JS exceeds ' + limit + ' decoded bytes')
    assert.ok(interactive < 5000, 'Composer did not become usable in time')
    await page.keyboard.type('draft')
    assert.equal(await prompt.inputValue(), 'draft')
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  }
}

;(async () => {
  const { createApp } = await import('../server/http.mjs')
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US'])
      for (const count of [1, 2]) await measure(createApp, browser, locale, count)
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
