// Exercise local web-app selection and manual responses against the production UI.
// No external sites, model APIs, operating system clipboard or real account data.
const { chromium } = require('playwright-core')
const { once } = require('node:events')
const assert = require('node:assert/strict')
async function check(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  let paid = 0
  const { createConnections } = await import('../server/connections.mjs')
  const { createCatalog } = await import('../server/catalog.mjs')
  const noExternal = async () => {
    paid++
    throw Error('Unexpected external request')
  }
  const native = {
    discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }],
    invoke: async () => {
      paid++
      throw Error('Unexpected provider request')
    },
  }
  const app = createApp(
    createConnections({ native, fetchImpl: noExternal }),
    createCatalog({ file: null, fetchImpl: noExternal }),
  )
  const page = await browser.newPage({
    locale,
    viewport: { width: 1366, height: 870 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(9000)
  const t = (zh, en) => (locale === 'zh-CN' ? zh : en)
  const l = (s) => page.locator(s)
  const issues = []
  const outside = []
  let offline = false
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (msg) => {
    if (
      msg.type() === 'error' &&
      !(
        msg.text().includes('Failed to load resource') &&
        /\/api\/(clients|watch|status)\b/.test(msg.location().url) &&
        msg.text().includes('ERR_FAILED')
      )
    )
      issues.push(msg.text())
  })
  const checkLayout = async () => {
    const overflow = await page.evaluate(() =>
      [
        'html',
        '.chat-scroll',
        '.desk-switch-list',
        '.web-builder',
        '.page-connect',
        '.web-grid',
        'header',
      ].flatMap((selector) =>
        [...document.querySelectorAll(selector)]
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => [selector, node.scrollWidth, node.clientWidth]),
      ),
    )
    assert.deepEqual(overflow, [])
    assert.equal(await l('vite-error-overlay').count(), 0)
  }
  const drawer = async () => {
    if (!(await l('aside').isVisible())) await l('header button[aria-controls=sidebar]').click()
  }
  const setup = async () => {
    await drawer()
    await l('aside nav button').nth(3).click()
    await l('.connect-tabs button').nth(1).click()
    await l('.web-builder').waitFor()
  }
  const choice = (name) => l('.web-builder').getByRole('button', { name, exact: true })
  const compare = l('.web-build-actions button').first()
  const relay = l('.web-build-actions button').last()
  const send = async (prompt) => {
    const box = l('.composer textarea').first()
    await box.fill(prompt)
    await l('button.send-task').click()
    await l('dialog[open] .confirm-actions button.primary').click()
    await l('div.handoff').first().waitFor()
  }
  const first = t('把旅行清单整理成三条建议', 'Turn a packing list into three tips')
  const second = t('为周末读书会拟一个主题', 'Suggest a topic for our book club')
  const mobile = { width: 390, height: 844 }
  const quick = l('header .task-switch')
  const card = (n) => l('.chat-latest .turn[data-reply-step="' + n + '"]')
  const answer = (n) => card(n).locator('div.handoff > textarea')
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => {
      const url = r.request().url()
      if (!url.startsWith(origin)) {
        outside.push(new URL(url).hostname)
        return r.abort()
      }
      if (offline && /\/api\/(clients|watch|status)\b/.test(url)) return r.abort()
      return r.continue()
    })
    await page.goto(origin)
    await l('.service .on').waitFor({ state: 'attached' })
    assert.equal(page.url(), origin)
    assert.match(await page.title(), /Concentus/)
    await setup()
    assert.equal(await l('.web-grid article').count(), 3)
    await l('.web-group-order .web-choice').nth(1).locator('button').first().click()
    await choice('DeepSeek').click()
    assert((await compare.isDisabled()) && (await relay.isDisabled()))
    await choice('DeepSeek').click()
    await l('.web-earlier').first().click()
    assert.deepEqual(
      await l('.web-group-order button[aria-pressed=true]').evaluateAll((list) =>
        list.map((x) => x.getAttribute('aria-label')),
      ),
      ['DeepSeek', 'Kimi'],
    )
    assert.equal(await l('.connect-tabs + .error').count(), 0)
    await checkLayout()
    // Web options
    await page.setViewportSize(mobile)
    await checkLayout()
    // Narrow web options
    await compare.click()
    await send(first)
    await l('.reply-jump button[data-status=handoff]').nth(1).waitFor()
    assert.match(await card(0).locator('h3').textContent(), /DeepSeek/)
    assert.match(await card(1).locator('h3').textContent(), /Kimi/)
    await l('.reply-jump button').nth(1).click()
    assert(await card(1).evaluate((node) => document.activeElement === node))
    const draft = t('先分必需品和备选物品。', 'Group essentials and optional items first.')
    await answer(1).fill(draft)
    await l('.reply-jump').getByText(t('已草拟', 'Draft'), { exact: true }).waitFor()
    await quick.waitFor()
    await checkLayout()
    // Narrow reply
    await drawer()
    await l('.task-desk .flow-more').click()
    await l('.desk-settings').waitFor()
    await page.keyboard.press('Escape')
    await l('.desk-settings').waitFor({ state: 'hidden' })
    assert(await l('aside').isVisible())
    await page.keyboard.press('Escape')
    await l('aside').waitFor({ state: 'hidden' })
    await setup()
    await l('.web-group-order .web-choice').nth(1).locator('button').first().click()
    await l('.web-earlier').first().click()
    await relay.click()
    await send(second)
    assert.match(await card(0).locator('h3').textContent(), /Kimi/)
    assert.equal(await l('div.handoff').count(), 1)
    assert.equal(await answer(0).inputValue(), '')
    await l('details.exchange > summary').click()
    assert.equal(await answer(0).isVisible(), false)
    await l('.reply-jump button').first().click()
    assert(await answer(0).isVisible())
    assert(await card(0).evaluate((node) => document.activeElement === node))
    await quick.click()
    await l('.desk-switch-list [data-phase=waiting]').nth(1).waitFor()
    await checkLayout()
    // Task sheet
    await l('.desk-switch-list .desk-open').filter({ hasText: first }).click()
    await answer(1).waitFor()
    assert.equal(await answer(1).inputValue(), draft)
    await card(1).locator('.handoff .actions .primary:enabled').click()
    await l('.reply-jump button[data-status=done]').waitFor()
    await answer(0).fill('Sort the packing list by destination and season.')
    await card(0).locator('.handoff .actions .primary:enabled').click()
    await l('.desk-item[data-phase=done]').filter({ hasText: first }).waitFor({ state: 'attached' })
    await quick.click()
    await l('.desk-switch-list .desk-open').filter({ hasText: second }).click()
    await answer(0).fill(
      'The theme is local history.\n<concentus-handoff>{"progress":"Local history","next":"Suggest two questions"}</concentus-handoff>',
    )
    await card(0).locator('.handoff .actions .primary:enabled').click()
    await answer(1).waitFor()
    assert.match(await card(1).locator('h3').textContent(), /DeepSeek/)
    await card(1).locator('.handoff-tools .primary:enabled').waitFor()
    assert.match(await card(1).locator('div.handoff').textContent(), /Suggest two questions/)
    await answer(1).fill('How did the town grow? What did residents value most?')
    await card(1).locator('.handoff .actions .primary:enabled').click()
    await l('.desk-item[data-phase=done]').filter({ hasText: second }).waitFor({ state: 'attached' })
    assert.equal(await l('div.handoff').count(), 0)
    await drawer()
    await l('aside nav button').first().click()
    const editor = l('.composer textarea').first()
    await editor.fill('Keep this unfinished draft')
    offline = true
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await l('.service.disconnected .reconnect').waitFor()
    await checkLayout()
    offline = false
    await l('.reconnect').click()
    await l('.service .on').waitFor({ state: 'attached' })
    assert.equal(await editor.inputValue(), 'Keep this unfinished draft')
    await checkLayout()
    // The lead occupies result zero. Participant one is result one, not site two.
    await setup()
    await l('.web-group-order .web-choice').nth(1).locator('button').first().click()
    await compare.click()
    await l('.mode-switch button')
      .filter({ hasText: t('并行协作', 'Team') })
      .click()
    const team = t('为读书会设计两种破冰活动', 'Plan two book club icebreakers')
    await send(team)
    await answer(0).fill('{"tasks":[{"id":1,"task":"Introductions"},{"id":2,"task":"Games"}]}')
    await card(0).locator('.handoff .actions .primary:enabled').click()
    await answer(1).waitFor()
    await quick.click()
    const pending = l('.desk-switch-list [data-phase=waiting]').filter({ hasText: team })
    assert.match(await pending.locator('small').textContent(), /DeepSeek/)
    await pending.locator('.desk-stop').click()
    await pending.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await checkLayout()
    assert.deepEqual(issues, [])
    assert.deepEqual(outside, [])
    assert.equal(paid, 0)
    console.log(
      'PASS',
      locale,
      'web group order, input guards, compare, relay, mobile switching, nested Escape and manual reconnect',
    )
  } catch (e) {
    console.error(issues, outside, (await l('body').innerText()).slice(-900))
    throw e
  } finally {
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
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
