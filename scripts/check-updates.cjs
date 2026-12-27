// Run the production UI against the desktop HTTP API, controlling only the
// transfer states. No update service, installer, model or account is contacted.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { chromium } = require('playwright-core')

async function pendingAnswer(browser, url, desktopSecret, follow) {
  const page = await browser.newPage({
    locale: follow ? 'en-US' : 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    viewport: { width: 1366, height: 820 },
  })
  const errors = []
  const t = (zh, en) => (follow ? en : zh)
  const l = (selector) => page.locator(selector)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const answer = l('.pending-item').filter({ hasText: t('临时回答', 'Temporary answer') })
  const draft = l('.pending-item').filter({ hasText: t('临时追问', 'Temporary follow-up') })
  const reply = l('.follow-up textarea')
  const send = async (text) => {
    await l('.composer textarea').fill(text)
    await l('.send-task').click()
    await l('dialog[open] .confirm-actions button.primary').click()
    await l('.chat-latest .chat-activity .tools').waitFor()
    await reply.waitFor()
  }
  const ordinary = async () => {
    await l('.history-entry > button:first-child').first().click()
    await l('.chat-latest .user-message').filter({ hasText: 'Regular history marker' }).waitFor()
    await l('.chat-latest .turn-response').filter({ hasText: 'Regular answer only' }).waitFor()
    assert.equal(await l('.history-entry').count(), 1)
  }
  const pending = async () => {
    await l('.update-notice').click()
    await l('.update-panel .discard-temporary').waitFor()
    await l('.update-panel .open-pending').click()
    await answer.waitFor()
  }
  page.setDefaultTimeout(10000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) =>
    route.request().url().startsWith(url)
      ? route.continue({ headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret } })
      : route.abort(),
  )
  try {
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    await click(t('单模型', 'Single'))
    await send('Regular history marker')
    await click(t('新建任务', 'New task'))
    // Clear the optional Undo slot so only the temporary turn can block the restart.
    if (await l('.pending-work-link').count()) await click(t('新建任务', 'New task'))
    await l('button.temporary-toggle').click()
    await send('Private temporary question')
    const note = follow ? 'Private follow-up marker' : ''
    if (follow) await reply.fill(note)
    await ordinary()
    await l('.pending-work-link').click()
    await answer.waitFor()
    assert.equal(await draft.count(), follow ? 1 : 0)
    assert.doesNotMatch(await l('.pending-center').innerText(), /Private |Temporary result only/)
    await (follow ? draft : answer).locator('.pending-heading .pending-return').click()
    await l('.chat-latest .user-message').filter({ hasText: 'Private temporary question' }).waitFor()
    await l('.chat-latest .turn-response').filter({ hasText: 'Temporary result only' }).waitFor()
    assert.equal(await reply.inputValue(), note)
    await ordinary()
    await pending()
    if (follow) {
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        draft.locator('.pending-export').click(),
      ])
      const text = await readFile(await file.path(), 'utf8')
      assert.ok(text.includes(note))
      assert.doesNotMatch(text, /Private temporary question|Temporary result only/)
      await draft.locator('.pending-discard').click()
      await draft.locator('.pending-confirm-discard').click()
      await draft.waitFor({ state: 'detached' })
      await answer.locator('.pending-return').click()
      await l('.chat-latest .user-message').filter({ hasText: 'Private temporary question' }).waitFor()
      assert.equal(await reply.inputValue(), '')
      await ordinary()
      await pending()
    }
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      answer.locator('.pending-export').click(),
    ])
    const text = await readFile(await file.path(), 'utf8')
    assert.match(text, /Temporary result only/)
    assert.doesNotMatch(text, /Private |Regular history marker/)
    await answer.locator('.pending-discard').click()
    await answer.locator('.pending-confirm .outline').click()
    await answer.locator('.pending-discard').click()
    await answer.locator('.pending-confirm-discard').click()
    await answer.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await l('.pending-work-link').waitFor({ state: 'detached' })
    await l('.update-notice').click()
    await l('.update-panel button.primary').waitFor()
    assert.equal(await l('.update-panel .discard-temporary').count(), 0)
    assert.equal(await l('.update-panel .export-temporary').count(), 0)
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
      /Private temporary question|Private follow-up marker|Temporary result only/,
    )
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    await ordinary()
    assert.equal(await l('.pending-work-link').count(), 0)
    const marker = 'Keep this unsent draft'
    const compose = l('.composer textarea')
    const link = l('.pending-work-link')
    const escape = () => page.keyboard.press('Escape')
    const settings = async () => {
      await l('aside .bottom > button').click()
      await l('.draft-setting [role="switch"]').click()
    }
    const saved = () => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    if (follow) {
      await click('New task')
      await l('button.temporary-toggle').click()
      for (const [i, text] of ['A', 'B'].entries()) {
        if (i) await click('New task')
        await send('Private question ' + text)
        await reply.fill('Private follow-up ' + text)
      }
      await ordinary()
      await l('.update-notice').click()
      await l('.restart-review').waitFor()
      assert.equal(await l('.restart-choice').count(), 4)
      await Promise.all([page.waitForEvent('download'), l('.export-temporary').click()])
      await l('.restart-review [role=status]').filter({ hasText: '1/4' }).waitFor()
      assert.doesNotMatch(await l('.restart-review').innerText(), /Private question|Private follow-up/)
      await l('.restart-choice').first().selectOption('saved')
      assert.equal(await l('.discard-temporary').isDisabled(), true)
      for (const item of (await l('.restart-choice').all()).slice(1)) await item.selectOption('discard')
      assert.equal(await l('.discard-temporary').isEnabled(), true)
      await l('.update-panel .open-pending').click()
      await answer.first().waitFor()
      const before = await l('.pending-heading strong').allInnerTexts()
      assert.equal(before.length, 4)
      await answer.first().locator('.pending-discard').click()
      const confirm = await answer.first().locator('.pending-confirm').innerText()
      for (const row of [before[0], before[2]]) assert.ok(confirm.includes(row.match(/#\d+/)[0]))
      await answer.first().locator('.pending-confirm-discard').click()
      assert.deepEqual(await l('.pending-heading strong').allInnerTexts(), [before[1], before[3]])
      await draft.first().locator('.pending-return').click()
      assert.equal(await reply.inputValue(), 'Private follow-up B')
      await ordinary()
      await link.click()
      await answer.locator('.pending-discard').click()
      await answer.locator('.pending-confirm-discard').click()
      await escape()
      await page.reload()
      await ordinary()
      console.log('PASS restart requires four independent choices, linked discard and stable identifiers')
      await settings()
      await escape()
      await l('.follow-up .add-material').click()
      await click('Quote web text')
      await l('.material-entry textarea').fill('unsaved excerpt, not for storage')
      await l('.material-panel .primary').click()
      await l('.material-card select').first().selectOption({ index: 1 })
      await reply.fill('Local reply before reload')
      await page.waitForFunction(() => JSON.stringify(localStorage).includes('Local reply before reload'))
      await l('.update-notice').click()
      await l('.restart-review .draft-recovery').filter({ hasText: 'Text saved on this device' }).waitFor()
      assert.match(await l('.restart-review').innerText(), /Re-add/)
      assert.doesNotMatch(await saved(), /unsaved excerpt, not for storage/)
      await escape()
      await page.reload()
      await link.click()
      await l('.pending-center h3').filter({ hasText: 'Not loaded' }).waitFor()
      await l('.pending-return').click()
      assert.equal(await reply.inputValue(), 'Local reply before reload')
      await l('.follow-up .draft-readd').waitFor()
      assert.equal(await l('.follow-up .material-card').count(), 0)
      await settings()
      await click('Turn off and clear')
      await escape()
      await click('My models')
      await ordinary()
      assert.equal(await reply.inputValue(), 'Local reply before reload')
      await settings()
      await escape()
      await page.evaluate(() => window.concentusFlushHistory())
      assert.doesNotMatch(await saved(), /Local reply before reload/)
      await reply.fill('')
    }
    await click(t('新建任务', 'New task'))
    if (!follow) await l('button.temporary-toggle').click()
    await compose.fill(marker)
    await page.evaluate(() => window.concentusFlushHistory())
    await page.clock.install()
    await click(t('新建任务', 'New task'))
    await link.click()
    await l('.pending-return').waitFor()
    await page.clock.fastForward(61000)
    assert.equal((await saved()).includes(marker), follow)
    await l('.pending-return').click()
    assert.equal(await compose.inputValue(), marker)
    await ordinary()
    await click(t('重新编辑', 'Edit task'))
    await l('.edit-separately').waitFor()
    await escape()
    await click(t('新建任务', 'New task'))
    assert.equal(await compose.inputValue(), marker)
    await ordinary()
    await click(t('重新编辑', 'Edit task'))
    await l('.edit-separately').click()
    assert.equal(await compose.inputValue(), 'Regular history marker')
    await page.evaluate(() => window.concentusFlushHistory())
    assert.equal((await saved()).includes(marker), follow)
    await link.click()
    await l('.pending-item')
      .filter({ hasText: t('临时输入', 'Previous draft') })
      .locator('.pending-return')
      .click()
    assert.equal(await compose.inputValue(), marker)
    console.log('PASS draft survival after 61 seconds, cancel and separate editing, persisted =', follow)
    assert.deepEqual(errors, [])
    console.log('PASS temporary answer navigation, export, discard and restart guard, follow-up =', follow)
  } finally {
    await page.close()
  }
}

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus update UI '))
  const desktopSecret = 'ab'.repeat(32)
  const version = '1.2.3'
  const offer = {
    phase: 'available',
    current: '1.2.2',
    canInstall: true,
    release: { version, size: 10000000, notes: '测试' },
    received: 4200000,
  }
  const ready = { ...offer, phase: 'ready', received: offer.release.size }
  let state = offer
  let readyOnCheck = false
  const requests = []
  const updates = {
    installing: () => false,
    snapshot: () => state,
    close: () => {},
    request(body) {
      requests.push(body)
      if (body.action === 'discard')
        return (state = { ...state, phase: 'available', clearing: true, error: undefined })
      if (body.action === 'download') return (state = { ...offer, phase: 'downloading' })
      if (body.action === 'check') return (state = readyOnCheck ? ready : { ...ready, phase: 'checking' })
      if (body.action === 'install') return (state = { ...ready, phase: 'installing' })
      return state
    },
  }
  let complete, began
  const waiting = new Promise((resolve) => {
    complete = resolve
  })
  const started = new Promise((resolve) => {
    began = resolve
  })
  const app = createApp(
    {
      discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }],
      invoke: async ({ prompt }) => {
        began()
        await waiting
        return prompt === 'Regular history marker' ? 'Regular answer only' : 'Temporary result only'
      },
    },
    undefined,
    { desktopSecret, dataDir, updates },
  )
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
    page.setDefaultTimeout(6000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url))
        return route.continue({
          headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret },
        })
      errors.push('Unexpected external request')
      return route.abort()
    })
    const notice = page.locator('.update-notice')
    const panel = page.locator('.update-panel')
    const button = (name) => panel.getByRole('button', { name, exact: true })
    const posted = () =>
      page.waitForResponse((r) => r.url() === url + 'api/updates' && r.request().method() === 'POST')
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('concentus:update-reminder')))
    const progress = () => panel.locator('.update-progress progress').getAttribute('value')
    const settings = async () => {
      await page.locator('aside .bottom > button').click()
      await page.locator('.update-setting').click()
    }
    await page.clock.install()
    await page.goto(url)
    // Skip only takes effect after deletion is confirmed, even when the user
    // closes the panel and opens Settings while a Windows file lock persists.
    await notice.click()
    // The update panel and sidebar must not share gradient IDs.
    await panel.locator('.chorus').waitFor()
    const logos = page.locator('.chorus')
    assert.equal(await logos.count(), 2)
    const ids = await logos.locator('linearGradient').evaluateAll((items) => items.map((item) => item.id))
    assert.equal(new Set(ids).size, 6)
    assert.equal(await panel.locator('.chorus path').count(), 3)
    assert.equal(
      await panel.locator('.chorus').evaluate((mark) => mark.getAnimations({ subtree: true }).length),
      0,
    )
    await Promise.all([posted(), button('跳过此版本').click()])
    assert.equal(state.clearing, true)
    await panel.getByRole('status').filter({ hasText: '正在清理' }).waitFor()
    assert.equal(await progress(), '42')
    assert.equal(await panel.locator('button.primary').count(), 0)
    assert.equal(await saved(), null)
    await page.keyboard.press('Escape')
    await settings()
    await panel.getByRole('status').filter({ hasText: '正在清理' }).waitFor()
    state = { ...offer, phase: 'error', error: 'discard' }
    await button('重试清理').waitFor()
    assert.equal(await progress(), '42')
    assert.equal(await saved(), null)
    assert.equal(await panel.locator('button').count(), 1)
    await page.keyboard.press('Escape')
    await notice.waitFor()
    await settings()
    await button('重试清理').click()
    await panel.getByRole('status').filter({ hasText: '正在清理' }).waitFor()
    state = { ...offer, received: 0 }
    await panel.waitFor({ state: 'detached' })
    assert.deepEqual(await saved(), { version, until: 0 })
    assert.deepEqual(requests.splice(0), Array(2).fill({ action: 'discard', version }))
    assert.equal(await notice.count(), 0)

    // A cached package survives a failed check, but the prior skip cannot
    // hide this error and an online retry never grants permission to restart.
    state = ready
    await Promise.all([posted(), page.reload()])
    state = { ...ready, phase: 'error', error: 'check' }
    await notice.filter({ hasText: '检查失败' }).click()
    assert.equal(await progress(), '100')
    assert.equal(await panel.locator('button.primary').count(), 0)
    await button('取消更新').waitFor()
    // The optimistic title renders before the request reaches the fixture.
    // Publish the next state only after the server actually accepted the check.
    await Promise.all([posted(), page.evaluate(() => window.dispatchEvent(new Event('online')))])
    await panel.getByRole('status').filter({ hasText: '正在检查' }).waitFor()
    state = ready
    await button('安装并重启').waitFor()
    await page.clock.fastForward(1000)
    assert.deepEqual(requests.splice(0), [{ action: 'check' }, { action: 'check' }])

    // Retrying a partial download is allowed after a transfer failure only.
    state = { ...offer, phase: 'error', error: 'download' }
    await page.reload()
    await notice.click()
    await Promise.all([posted(), button('重试下载').click()])
    await button('取消更新').waitFor()
    state = ready
    await button('安装并重启').waitFor()
    await page.clock.fastForward(1000)
    assert.deepEqual(requests.splice(0), [{ action: 'download', version }])

    // Losing a progress read never repeats a write. Even when the service
    // reaches ready during the outage, a restart needs fresh approval.
    const reconnecting = panel.getByRole('status').filter({ hasText: '正在重新连接' })
    let loseReads = true
    await page.route('**/api/updates', (route) =>
      loseReads && route.request().method() === 'GET' ? route.abort() : route.fallback(),
    )
    await button('取消更新').click()
    await reconnecting.waitFor()
    assert.equal(await progress(), '100')
    assert.equal(await button('重试清理').count(), 0)
    assert.equal(await button('立即更新').count(), 0)
    state = { ...offer, received: 0 }
    loseReads = false
    await button('立即更新').waitFor()
    assert.equal(await panel.locator('.update-progress').count(), 0)
    assert.deepEqual(requests.splice(0), [{ action: 'discard', version }])
    loseReads = true
    await Promise.all([posted(), button('立即更新').click()])
    await reconnecting.waitFor()
    assert.equal(await progress(), '42')
    assert.equal(await button('重试下载').count(), 0)
    state = ready
    loseReads = false
    await button('安装并重启').waitFor()
    await page.clock.fastForward(1000)
    assert.deepEqual(requests.splice(0), [{ action: 'download', version }])
    await page.unroute('**/api/updates')
    await button('取消更新').click()
    await panel.getByRole('status').filter({ hasText: '正在清理' }).waitFor()
    state = { ...offer, received: 0 }
    await button('立即更新').waitFor()
    assert.deepEqual(requests.splice(0), [{ action: 'discard', version }])
    await Promise.all([posted(), button('立即更新').click()])
    await button('取消更新').waitFor()
    // The pending UI can render before the local service receives the request.
    const installSent = posted()
    state = ready
    await panel.getByRole('status').filter({ hasText: '正在安装' }).waitFor()
    assert.equal((await installSent).request().postDataJSON().action, 'install')
    assert.deepEqual(requests, [
      { action: 'download', version },
      { action: 'install', version },
    ])
    state = {
      ...ready,
      phase: 'verifying',
      lastUpdate: {
        version,
        from: offer.current,
        result: 'delayed',
        stage: 'restart',
        elapsedMs: 125000,
      },
    }
    await button('刷新安装状态').waitFor()
    await button('刷新安装状态').click()
    assert.equal(requests.filter((x) => x.action === 'install').length, 1)
    assert.equal(await button('安装并重启').count(), 0)
    await page.close()
    // A visible follow-up can outlive its storage entry. Exercise restoration
    // and the real preference switch before letting a download finish.
    requests.length = 0
    state = { ...offer, received: 0 }
    const follow = await browser.newPage({
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    follow.setDefaultTimeout(10000)
    follow.on('pageerror', (e) => errors.push(e.message))
    await follow.route('**/*', (route) =>
      route.request().url().startsWith(url)
        ? route.continue({ headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret } })
        : route.abort(),
    )
    await follow.route(
      url + 'fixture',
      (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
      { times: 1 },
    )
    await follow.goto(url + 'fixture')
    await follow.evaluate(() => {
      localStorage.setItem('concentus:keep-drafts:v1', 'yes')
      localStorage.setItem(
        'concentus:history:v1',
        JSON.stringify([
          {
            id: 'qa',
            demo: false,
            time: Date.now(),
            mode: 'single',
            steps: [{ provider: 'codex', model: '' }],
            prompt: 'Fixture task',
            results: [{ status: 'done', output: 'Fixture result' }],
          },
        ]),
      )
    })
    const openFollow = async () => {
      await follow.goto(url)
      await follow.locator('.service .on').waitFor({ state: 'attached' })
      await follow.locator('.history-entry > button:first-child').first().click()
      await follow.locator('.follow-up textarea').waitFor()
    }
    await openFollow()
    const reply = follow.locator('.follow-up textarea')
    await reply.fill('Unsent follow-up')
    await follow.waitForFunction(() =>
      localStorage.getItem('concentus:draft:v1:follow:qa')?.includes('Unsent follow-up'),
    )
    await openFollow()
    assert.equal(await reply.inputValue(), 'Unsent follow-up')
    await follow.locator('.update-notice').click()
    await follow
      .locator('.update-panel')
      .getByText(/自动重启已暂停/)
      .waitFor()
    await follow.keyboard.press('Escape')
    // A newer edit can miss the disk while a valid older revision exists.
    // Failed persistence must never make a pending user edit look saved.
    await follow.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'concentus:draft:v1:follow:qa') throw new DOMException('Full', 'QuotaExceededError')
        return write.call(this, key, value)
      }
      window.addEventListener('concentus:draft-error', () => (window.failedFollowSave = true), { once: true })
    })
    await reply.fill('Newer unsaved follow-up')
    await follow.waitForFunction(() => window.failedFollowSave)
    await follow.locator('.update-notice').click()
    await follow
      .locator('.update-panel')
      .getByText(/自动重启已暂停/)
      .waitFor()
    await follow.keyboard.press('Escape')
    await follow.locator('aside .bottom > button').click()
    await follow.locator('.draft-setting [role="switch"]').click()
    await follow.getByRole('button', { name: '关闭并清除', exact: true }).click()
    await follow.waitForFunction(() => !localStorage.getItem('concentus:draft:v1:follow:qa'))
    await follow.keyboard.press('Escape')
    assert.equal(await reply.inputValue(), 'Newer unsaved follow-up')
    await follow.locator('.update-notice').click()
    await follow.locator('.update-panel button.primary').click()
    await follow.locator('.update-panel').getByRole('button', { name: '取消更新' }).waitFor()
    state = ready
    await follow.locator('.update-panel .clear-package').waitFor()
    await follow.clock.install()
    await follow.clock.fastForward(2000)
    assert.deepEqual(requests, [{ action: 'download', version }])
    await follow.close()
    console.log('PASS restored follow-up pauses restart after a failed save and after disabling drafts')
    requests.length = 0
    state = { ...offer, received: 0 }
    const fresh = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
    fresh.setDefaultTimeout(10000)
    fresh.on('pageerror', (e) => errors.push(e.message))
    await fresh.route('**/*', (route) =>
      route.request().url().startsWith(url)
        ? route.continue({ headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret } })
        : route.abort(),
    )
    await fresh.goto(url)
    const l = (s) => fresh.locator(s)
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.mode-switch button').filter({ hasText: '单模型' }).click()
    await l('.composer textarea').fill('Unsent text')
    await l('.update-notice').click()
    await l('.update-panel button.primary').click()
    await l('.update-panel').getByRole('button', { name: '取消更新' }).waitFor()
    state = ready
    await l('.update-panel .clear-package').waitFor({ timeout: 3500 })
    await fresh.waitForTimeout(600)
    assert.deepEqual(requests, [{ action: 'download', version }])
    await l('.clear-package').click()
    await l('.update-panel').getByRole('status').filter({ hasText: '清理' }).waitFor()
    assert.equal(await l('.composer textarea').inputValue(), 'Unsent text')
    assert.deepEqual(requests.splice(1), [{ action: 'discard', version }])
    requests.length = 0
    state = { ...offer, received: 0 }
    await l('.update-panel button.primary').waitFor()
    await fresh.keyboard.press('Escape')
    await l('.composer textarea').fill('')
    await l('button.temporary-toggle').click()
    await l('.composer textarea').fill('Temporary test')
    await l('.update-notice').click()
    await l('.update-panel')
      .getByText(/临时内容只在当前窗口/)
      .waitFor()
    await fresh.keyboard.press('Escape')
    await l('button.send-task').click()
    await l('dialog[open] .confirm-actions button.primary').click()
    await Promise.race([
      started,
      new Promise((_, reject) => setTimeout(() => reject(Error('No fixture call')), 8000).unref()),
    ])
    await l('.update-notice').click()
    await l('.update-panel button.primary').click()
    await l('.update-panel').getByRole('button', { name: '取消更新' }).waitFor()
    state = ready
    await l('.update-panel button.primary:disabled').waitFor()
    complete()
    await l('.update-panel .export-temporary').waitFor()
    assert.equal(await l('.update-panel .clear-package').count(), 1)
    await fresh.clock.install()
    await fresh.clock.fastForward(2000)
    assert.deepEqual(requests, [{ action: 'download', version }])
    const [download] = await Promise.all([fresh.waitForEvent('download'), l('.export-temporary').click()])
    assert.equal(await download.failure(), null)
    const answer = await readFile(await download.path(), 'utf8')
    assert.match(answer, /Temporary result only/)
    assert.doesNotMatch(answer, /Temporary test|执行记录/)
    await l('.update-panel .export-scope').selectOption('full')
    const [full] = await Promise.all([fresh.waitForEvent('download'), l('.export-temporary').click()])
    const record = await readFile(await full.path(), 'utf8')
    assert.match(record, /Temporary test/)
    assert.match(record, /执行记录/)
    assert.equal(await l('.discard-temporary').isDisabled(), true)
    await l('.restart-choice').selectOption('saved')
    assert.match(await l('.discard-temporary').innerText(), /确认已保存/)
    assert.equal(
      await fresh.evaluate(() => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]').length),
      0,
    )
    await l('.discard-temporary').click()
    await l('.update-panel').getByRole('status').filter({ hasText: '正在安装' }).waitFor()
    assert.deepEqual(requests, [
      { action: 'download', version },
      { action: 'install', version },
    ])
    console.log(
      'PASS temporary draft and reply pause restart until explicit approval, export remains user-initiated',
    )
    await fresh.close()
    state = ready
    readyOnCheck = true
    requests.length = 0
    for (const follow of [true, false]) await pendingAnswer(browser, url, desktopSecret, follow)
    assert.ok(requests.every(({ action }) => action === 'check'))
    assert.deepEqual(errors, [])
    console.log(
      'PASS desktop UI cleanup, skip confirmation, offline progress, reconnection and restart consent',
    )
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
  }
}
check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
