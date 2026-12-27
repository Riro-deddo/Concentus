// Browser + HTTP + IndexedDB on the production bundle, with deterministic, offline providers.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { chromium } = require('playwright-core')
const { setTimeout: pause } = require('node:timers/promises')
async function check(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const calls = []
  const app = createApp(
    {
      discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }],
      invoke: async ({ signal, prompt }) => {
        const reply = Promise.withResolvers()
        signal.addEventListener('abort', () => reply.reject(signal.reason), { once: true })
        calls.push({ prompt, reply, signal })
        return reply.promise
      },
    },
    undefined,
    { resources: () => ({ cores: 6, freeBytes: 8 * 1024 ** 3 }) },
  )
  const page = await browser.newPage({
    locale,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 780 },
  })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await page.goto(origin)
    await page.locator('.service .on').waitFor({ state: 'attached' })
    await page.locator('.task-desk .flow-more').click()
    const limit = page.locator('.desk-settings select')
    await limit.selectOption('2')
    await page.waitForFunction(() => document.querySelector('.desk-metrics b')?.textContent === '2')
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      const key = 'concentus:flows:v1'
      localStorage.setItem(
        key,
        JSON.stringify([
          {
            id: 'desk',
            updatedAt: Date.now(),
            name: 'Desk setup',
            steps: [{ provider: 'codex', model: '' }],
            mode: 'single',
            prompt: 'ALPHA',
            demo: false,
          },
        ]),
      )
      window.dispatchEvent(new StorageEvent('storage', { key }))
    })
    await page.getByTitle('Desk setup', { exact: true }).click()
    const row = (name, state) =>
      page.locator('.desk-item' + (state ? '[data-phase=' + state + ']' : '')).filter({ hasText: name })
    const send = async (name, state) => {
      if (name !== 'ALPHA') {
        await page.locator('aside nav button').first().click()
        const box = page.locator('.composer textarea').first()
        assert.equal(await box.inputValue(), '', 'A submitted prompt should not be restored')
        await box.fill(name)
      }
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await row(name, state).waitFor()
    }
    const call = async (name, n = 0) => {
      for (let i = 0; i < 120; i++) {
        const item = calls.filter((c) => c.prompt.includes(name))[n]
        if (item) return item
        await pause(50)
      }
      assert.fail('Missing call ' + name + ' #' + n)
    }
    await send('ALPHA', 'running')
    const a = await call('ALPHA')
    await send('BETA', 'running')
    const b = await call('BETA')
    await send('GAMMA', 'queued')
    await page
      .locator('.conversation-state')
      .filter({ hasText: /Queued|排队中/ })
      .waitFor()
    await send('DELTA', 'queued')
    assert.equal(calls.length, 2)
    await row('DELTA').locator('.desk-stop').click()
    await row('DELTA', 'stopped').waitFor()
    await page.locator('aside nav button').first().click()
    assert.equal(
      await page.locator('.composer textarea').first().inputValue(),
      '',
      'Cancelling should not resubmit a prompt',
    )
    assert.ok(
      await page.locator('.desk-head').evaluate((el) => el.clientHeight < 60),
      'Heading must fit on one line',
    )

    await row('ALPHA').locator('.desk-open').click()
    b.reply.resolve('Independent answer B')
    await row('BETA', 'done').waitFor()
    const c = await call('GAMMA')
    assert.equal(await page.locator('.chat-latest .user-message').innerText(), 'ALPHA')
    assert.equal(await page.getByText('Independent answer B', { exact: true }).count(), 0)
    await row('GAMMA', 'running').locator('.desk-stop').click()
    await row('GAMMA', 'stopped').waitFor()
    for (let i = 0; i < 100 && !c.signal.aborted; i++) await pause(40)
    assert.ok(c.signal.aborted)
    assert.ok(!a.signal.aborted)
    assert.equal(calls.length, 3)
    await row('GAMMA').locator('.desk-open').click()
    await page.getByRole('button', { name: /^从断点继续$|^Resume task$/ }).click()
    await page.locator('dialog[open] .resume-confirm').click()
    const retry = await call('GAMMA', 1)
    a.reply.resolve('Independent answer A')
    retry.reply.resolve('Independent answer C')
    await row('ALPHA', 'done').waitFor()
    await row('GAMMA', 'done').waitFor()
    await page.getByText('Independent answer C', { exact: true }).waitFor()
    assert.equal(calls.length, 4)
    for (const { prompt } of calls) assert.equal(prompt.match(/ALPHA|BETA|GAMMA|DELTA/g)?.length, 1)
    await page.reload()
    await page.locator('aside nav button').nth(2).click()
    for (const term of ['A', 'B', 'C']) {
      await page.locator('.history-search input').fill('Independent answer ' + term)
      await page.locator('.history-excerpt mark').waitFor()
      assert.equal(await page.locator('.history-item').count(), 1)
    }
    assert.equal(calls.length, 4)
    // Both jobs may finish while disk writes fail. Saving one must not hide
    // the other result, change conversations or send another model request.
    await send('SAVE-ONE', 'running')
    await send('SAVE-TWO', 'running')
    const saveOne = await call('SAVE-ONE')
    const saveTwo = await call('SAVE-TWO')
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (typeof value === 'string' && /recovered-first|recovered-second/.test(value))
          throw new DOMException('Quota', 'QuotaExceededError')
        return put.call(this, value, ...args)
      }
      window.restoreStorage = () => {
        IDBObjectStore.prototype.put = put
      }
    })
    saveOne.reply.resolve('recovered-first')
    await row('SAVE-ONE', 'done').waitFor()
    await page.locator('.save-warning').waitFor()
    saveTwo.reply.resolve('recovered-second')
    await row('SAVE-TWO', 'done').waitFor()
    const retrySave = page.getByRole('button', { name: /^重试保存$|^Retry save$/ })
    await page.locator('.save-warning').filter({ hasText: 'SAVE-TWO' }).waitFor()
    await page.evaluate(() => window.restoreStorage())
    await retrySave.click()
    await page.locator('.save-warning').filter({ hasText: 'SAVE-TWO' }).waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.concentusFlushHistory()), false)
    await row('SAVE-ONE').locator('.desk-open').click()
    await page.getByText('recovered-first', { exact: true }).waitFor()
    await retrySave.click()
    await page.locator('.save-warning').waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.concentusFlushHistory()), true)
    assert.equal(calls.length, 6)
    console.log('PASS', locale, 'independent recovery after two concurrent storage failures')
    await page.evaluate(() => {
      const key = 'concentus:flows:v1'
      localStorage.setItem(
        key,
        JSON.stringify([
          {
            id: 'manual',
            updatedAt: Date.now(),
            name: 'Website input',
            steps: [{ provider: 'moonshotWeb', model: '' }],
            mode: 'single',
            prompt: 'WEBSITE-A',
            demo: false,
          },
        ]),
      )
      window.dispatchEvent(new StorageEvent('storage', { key }))
    })
    await page.getByTitle('Website input', { exact: true }).click()
    await page.locator('button.send-task').click()
    await page.locator('dialog[open] .primary').click()
    await row('WEBSITE-A', 'waiting').waitFor()
    const replyBox = page.locator('div.handoff > textarea')
    await replyBox.fill('Reply only for website A')
    await send('WEBSITE-B', 'waiting')
    assert.equal(await replyBox.inputValue(), '')
    await replyBox.fill('Reply only for website B')
    await row('WEBSITE-A').locator('.desk-open').click()
    assert.equal(await replyBox.inputValue(), 'Reply only for website A')
    await row('WEBSITE-B').locator('.desk-stop').click()
    await row('WEBSITE-B', 'stopped').waitFor()
    assert.equal(await replyBox.inputValue(), 'Reply only for website A')
    await page.locator('.handoff .actions .primary:enabled').click()
    await row('WEBSITE-A', 'done').waitFor()
    assert.equal(calls.length, 6)
    console.log('PASS', locale, 'website drafts and cancellation stay with the right conversation')
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      locale,
      'queue, background completion, cancel queued, stop running, resume, simultaneous saves, reload',
    )
  } catch (e) {
    console.error(
      errors,
      calls.map((c) => c.prompt.slice(0, 40)),
      (await page.locator('body').innerText()).slice(0, 750),
    )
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
