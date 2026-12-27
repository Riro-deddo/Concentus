// Switch between a streaming reply and a real web handoff, then reopen saved
// history. The model, browser profile and all requests stay in this test.
const { chromium } = require('playwright-core')
const { once } = require('node:events')
const assert = require('node:assert/strict')

async function check(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const content = 'More lines to read while a new answer is coming in.\n'.repeat(100)
  const extra = 'Next part of the answer.\n'.repeat(24)
  const finish = Promise.withResolvers()
  const extend = Promise.withResolvers()
  let calls = 0
  const app = createApp(
    {
      discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }],
      invoke: async ({ onDelta }) => {
        calls++
        onDelta(content)
        await extend.promise
        onDelta(extra)
        await finish.promise
        return content + extra
      },
    },
    undefined,
    { resources: () => ({ cores: 4, freeBytes: 6 * 1024 ** 3 }) },
  )
  const page = await browser.newPage({
    locale,
    viewport: { width: 1280, height: 780 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (entry) => {
    if (['error', 'warning'].includes(entry.type())) errors.push(entry.text().slice(0, 150))
  })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (route) =>
      route.request().url().startsWith(url) ? route.continue() : route.abort(),
    )
    await page.goto(url)
    assert.equal(page.url(), url)
    assert.match(await page.title(), /Concentus/)
    const l = (s) => page.locator(s)
    const feed = l('.chat-scroll')
    const web = l('.handoff > textarea')
    const drawer = async () => {
      if (!(await l('#sidebar').isVisible())) await l('button[aria-controls=sidebar]').click()
    }
    const show = async (prompt, phase) => {
      await drawer()
      await l('.desk-item[data-phase=' + phase + '] .desk-open')
        .filter({ hasText: prompt })
        .click()
      await l('.chat-latest .user-message').filter({ hasText: prompt }).waitFor()
    }
    const send = async (name) => {
      await page.getByTitle(name, { exact: true }).click()
      await l('button.send-task').click()
      await l('dialog[open] .primary').click()
    }
    const move = async (top) => {
      await feed.evaluate((node, y) => (node.scrollTop = y), top)
      await l('.chat-jump').waitFor()
    }
    const stable = async () => {
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
      return feed.evaluate((node) => node.scrollTop)
    }
    await l('.service .on').waitFor({ state: 'attached' })
    await page.evaluate(() => {
      const key = 'concentus:flows:v1'
      const flows = ['codex', 'moonshotWeb'].map((provider, i) => ({
        id: 'reading' + i,
        name: 'Reading setup ' + i,
        prompt: i ? 'WEBSITE-B' : 'STREAM-A',
        updatedAt: Date.now(),
        demo: false,
        mode: 'single',
        steps: [{ provider, model: '' }],
      }))
      localStorage.setItem(key, JSON.stringify(flows))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    })
    await send('Reading setup 0')
    await l('[data-streaming]').filter({ hasText: 'More lines' }).waitFor()
    await move(195)
    await send('Reading setup 1')
    await web.waitFor()
    extend.resolve()
    await show('STREAM-A', 'running')
    await l('[data-streaming]').filter({ hasText: 'Next part' }).waitFor()
    assert.equal(await stable(), 195, 'background output should not pull a reader to the bottom')
    await page.setViewportSize({ width: 390, height: 680 })
    await l('.chat-jump').click()
    await show('WEBSITE-B', 'waiting')
    const draft = 'Website reply in progress.\n'.repeat(44)
    await web.fill(draft)
    await web.evaluate((node) => {
      node.setSelectionRange(260, 260)
      node.scrollTop = 166
    })
    await page.waitForFunction(() => document.querySelector('.handoff > textarea')?.scrollTop === 166)
    await show('STREAM-A', 'running')
    await stable()
    assert.ok(
      await feed.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight < 2),
      'following should resume at the newest output',
    )
    await show('WEBSITE-B', 'waiting')
    finish.resolve()
    await stable()
    assert.ok(
      await feed.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      'a narrow handoff and its status must fit without horizontal scrolling',
    )
    assert.equal(await web.inputValue(), draft)
    assert.equal(await web.evaluate((node) => node.scrollTop), 166)
    assert.equal(await web.evaluate((node) => node.selectionStart), 260)
    assert.equal(
      await web.evaluate((node) => node === document.activeElement),
      false,
      'do not summon the phone keyboard',
    )
    await show('STREAM-A', 'done')
    await l('.follow-up textarea').waitFor()
    await move(275)
    await drawer()
    await l('aside nav button').nth(2).click()
    await l('.history-search input').waitFor()
    const fromHistory = async () => {
      await drawer()
      await l('.history-entry > button:first-child').filter({ hasText: 'STREAM-A' }).first().click()
      await l('.follow-up textarea').waitFor()
    }
    await fromHistory()
    assert.equal(await stable(), 275, 'history should restore this tab’s position')
    await drawer()
    await l('.desk-stop').click()
    await l('.desk-item[data-phase=stopped]').waitFor()
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    await fromHistory()
    await stable()
    const questionY = await feed.evaluate(
      (node) =>
        node.querySelector('.chat-latest').getBoundingClientRect().top - node.getBoundingClientRect().top,
    )
    assert.ok(Math.abs(questionY) < 1, 'a new document starts at the question')
    assert.equal(calls, 1)
    assert.equal(await l('vite-error-overlay').count(), 0)
    assert.deepEqual(errors, [])
    console.log('PASS', locale, 'task reading position, tail following, narrow web reply, history and reload')
  } finally {
    finish.resolve()
    extend.resolve()
    await page.close()
    app.close()
    app.closeAllConnections()
  }
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) await check(browser, locale)
  } finally {
    await browser.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
