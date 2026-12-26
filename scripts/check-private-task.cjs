const assert = require('node:assert/strict')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const { resolve, join } = require('node:path')
const { chromium } = require('playwright-core')
const repo = resolve(process.argv[2] || '.')
const load = (name) => import(pathToFileURL(join(repo, 'server', name + '.mjs')))
async function check(browser, locale, width, proxy) {
  const { createConnections } = await load('connections')
  const { createApp } = await load('http')
  const zh = locale === 'zh-CN'
  const errors = [],
    sent = []
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: async () => assert.fail('unexpected traffic'),
    transport: async (url, init) => {
      sent.push(init)
      const content = proxy ? 'ok' : 'Authorization: Bearer synthetic-reply-92572'
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    },
  })
  const provider = 'deepseek'
  await clients.connect({ provider, apiKey: 'synthetic-user-01357', model: 'deepseek-chat' })
  if (proxy)
    await clients.configureApi(provider, {
      action: 'save',
      revision: clients.apiSettings(provider).settings.revision,
      settings: {
        enabled: true,
        type: 'http',
        host: 'local-test.invalid',
        port: 8118,
        auth: false,
        autoRefresh: false,
      },
    })
  const desktopSecret = 'b'.repeat(64)
  const app = createApp(clients, undefined, { desktopSecret })
  const page = await browser.newPage({
    locale,
    viewport: { width, height: 785 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (msg) => {
    if (/synthetic-user|local-test\.invalid|local-marker-35/.test(msg.text()))
      errors.push('marker in console')
  })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) =>
      r.request().url().startsWith(origin)
        ? r.continue({ headers: { ...r.request().headers(), 'x-concentus-desktop': desktopSecret } })
        : r.abort(),
    )
    await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
    const start = Date.now()
    await page.goto(origin)
    const l = (s) => page.locator(s)
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.mode-switch button')
      .filter({ hasText: zh ? '单模型' : 'Single' })
      .click()
    const input = l('.composer textarea')
    const ready = Date.now()
    const confirm = l('dialog[open] .confirm-actions button.primary')
    const marker = 'synthetic-user-01357'
    async function stored(value) {
      return page.evaluate(async (marker) => {
        let inHistory = false
        if ((await indexedDB.databases()).some((x) => x.name === 'concentus-history')) {
          const db = await new Promise((resolve, reject) => {
            let r = indexedDB.open('concentus-history')
            r.onsuccess = () => resolve(r.result)
            r.onerror = () => reject(r.error)
          })
          const entries = await Promise.all(
            [...db.objectStoreNames].map(
              (name) =>
                new Promise((resolve, reject) => {
                  const q = db.transaction(name).objectStore(name).getAll()
                  q.onsuccess = () => resolve(q.result)
                  q.onerror = () => reject(q.error)
                }),
            ),
          )
          db.close()
          inHistory = JSON.stringify(entries).includes(marker)
        }

        return (
          inHistory ||
          JSON.stringify(localStorage).includes(marker) ||
          JSON.stringify(sessionStorage).includes(marker)
        )
      }, value)
    }
    const clean = 'ready after review'
    const privateText = 'session-only-initial-725'
    const privateFollow = 'session-only-follow-725'
    if (!proxy) {
      await input.fill('review ' + marker)
      const entered = Date.now()
      await l('.send-task').click()
      await l('.privacy-decision b').waitFor()
      console.log('Timings (ms)', locale, width, {
        ready: ready - start,
        input: entered - ready,
        preview: Date.now() - entered,
      })
      assert.ok(await confirm.isDisabled())
      assert.ok(!(await l('dialog[open]').innerText()).includes(marker))
      assert.equal(await stored(marker), false)
      assert.equal(sent.length, 0)
      await l('.redact-copy').click()
      const copy = l('.privacy-decision textarea')
      assert.ok(!(await copy.inputValue()).includes(marker))
      await copy.fill(clean)
      await l('.use-redacted').click()
      await confirm.click()
      await l('.resume-relay')
        .filter({ hasText: zh ? '隐私检查移除' : 'Privacy checks removed' })
        .waitFor()
      assert.equal(await l('.follow-up textarea').count(), 0)
      assert.equal(sent.length, 1)
      assert.ok(!sent[0].body.includes(marker) && sent[0].body.includes(clean))
      assert.equal(await stored(marker), false)
      assert.equal(await stored(clean), true)
      assert.equal(await stored('synthetic-reply-92572'), false)
      // A missing local decision must not silently turn into permission.
      await page.route('**/api/privacy-check', (route) => route.fulfill({ json: {} }))
      if (width < 700) await page.getByRole('button', { name: zh ? '切换侧栏' : 'Toggle sidebar' }).click()
      await page
        .getByRole('button', { name: zh ? '新建任务' : 'New task', exact: true })
        .first()
        .click()
      await input.fill('do not deliver without a verified decision')
      await l('.send-task').click()
      await l('dialog[open] [role=alert]')
        .filter({ hasText: zh ? '检查未完成' : 'check incomplete' })
        .waitFor()
      assert.ok(await confirm.isDisabled())
      assert.equal(sent.length, 1)
      await page.unroute('**/api/privacy-check')
      await l('.retry-privacy').click()
      await l('dialog .confirm-actions button.primary:enabled').waitFor()
      assert.equal(sent.length, 1)
    } else {
      await l('button.temporary-toggle').click()
      assert.equal(await l('button.temporary-toggle').getAttribute('aria-checked'), 'true')
      await input.fill(privateText)
      await l('.send-task').click()
      await confirm.click()
      const follow = l('.follow-up textarea')
      await follow.waitFor()
      await follow.fill(privateFollow)
      await follow.press('Enter')
      await confirm.click()
      await page.waitForFunction(() => document.querySelectorAll('.chat-flow .user-message').length === 2)
      await follow.waitFor()
      assert.equal(sent.length, 2)
      assert.ok(sent[1].body.includes(privateFollow))
      for (const value of [privateText, privateFollow]) assert.equal(await stored(value), false)
    }
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    for (const value of [privateText, privateFollow, marker, 'synthetic-reply-92572']) {
      assert.ok(!(await l('body').innerText()).includes(value))
      assert.equal(await stored(value), false)
    }
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      locale,
      width,
      proxy ? 'temporary task and follow-up' : 'local admission and redacted copy',
    )
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const [locale, width, proxy] of [
      ['zh-CN', 1280, true],
      ['en-US', 1280, false],
      ['zh-CN', 390, false],
      ['en-US', 390, true],
    ])
      await check(browser, locale, width, proxy)
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
