// Headless Chrome, the real HTTP service and a disposable project.
// Providers are deterministic fixtures. No keys or external requests.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'Book Club ')))
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus board '))
  const screenshots = process.env.CONCENTUS_BOARD_SCREENSHOTS
  const secret = 'PROJECT_FILE_MUST_NOT_BE_SENT'
  const plan = '读书会报名页需要收集哪些信息？请尽量简化。'
  const question = '如果只收集昵称和邮箱，能满足活动提醒的需求吗？'
  const answer = '可以。报名时只填昵称和邮箱，再提供一个可选的活动提醒开关。'
  const direct = 'PRIVATE_NOTE Wait for my approval.'
  const hold = 'Pause before publishing.'
  const calls = []
  let offline = false
  let probes = 0
  let stopped = false
  let connection = 1
  const retry = 'Please confirm this once.'
  const desktopSecret = 'ab'.repeat(32)
  const ready = {
    phase: 'ready',
    current: '1.0.0',
    canInstall: true,
    received: 100,
    release: { version: '1.0.1', size: 100, notes: '' },
  }
  const updateActions = []
  const app = createApp(
    {
      connectionRevision: () => connection,
      quote: (model) => ({ model, context: 10000, inputPrice: 1, outputPrice: 2, outputLimit: 2048 }),
      discover: async () => {
        probes++
        return [
          { id: 'codex', status: offline ? 'missing' : 'ready', models: [], verifiedModels: [], detail: '' },
          { id: 'ollama', status: 'ready', models: ['writer:7b'], verifiedModels: ['writer:7b'], detail: '' },
          {
            id: 'openrouter',
            status: 'ready',
            models: ['vendor/chat'],
            verifiedModels: ['vendor/chat'],
            detail: '',
          },
        ]
      },
      async invoke({ provider, prompt, signal, language, onCost }) {
        const context = JSON.parse(prompt.split('\n').at(-1))
        calls.push({ provider, prompt, language, context })
        const { text } = context.trigger
        if (text === 'reported cost') onCost(0.002)
        if (text === hold) {
          await once(signal, 'abort')
          stopped = true
          return JSON.stringify({ to: '*', text: 'Late reply' })
        }
        if (text === direct) return JSON.stringify({ to: 'user', text: 'I will wait.' })
        if (text === retry) return JSON.stringify({ to: 'user', text: 'Confirmed exactly once.' })
        if (text === plan && provider === 'codex')
          return JSON.stringify({ to: 'ollama:writer:7b', text: question })
        if (text === question) return JSON.stringify({ to: 'user', text: answer })
        return '{"silent":true}'
      },
    },
    undefined,
    {
      dataDir,
      desktopSecret,
      updates: {
        snapshot: () => ready,
        request: ({ action }) => {
          updateActions.push(action)
          return ready
        },
        installing: () => false,
        close() {},
      },
    },
  )
  let browser
  try {
    await writeFile(join(root, 'project.md'), secret)
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    browser = await chromium.launch({ channel: 'chrome' })
    const desktop = { width: 1366, height: 984 }
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: desktop,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      extraHTTPHeaders: { 'x-concentus-desktop': desktopSecret },
    })
    page.setDefaultTimeout(16000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type())) errors.push(message.text())
    })
    // Delay only the acknowledgement after the real service has committed.
    // One case drops it entirely and holds the next poll to exercise retry.
    let delayed
    const requests = []
    function delayResponse(action, lost = false) {
      const committed = Promise.withResolvers()
      const gate = Promise.withResolvers()
      delayed = { committed, gate, lost, action }
      return {
        saved: committed.promise,
        resume() {
          delayed = undefined
          gate.resolve()
        },
      }
    }
    await page.route('**/*', async (route) => {
      if (route.request().url() === url + 'api/board') {
        const request = route.request().postDataJSON()
        const pending = delayed
        if (request.action === 'post') requests.push(request)
        if (pending && pending.action === request.action && !pending.intercepted) {
          pending.intercepted = true
          const response = await route.fetch()
          pending.committed.resolve(await response.json())
          if (pending.lost) return route.fulfill({ status: 200, body: '{' })
          await pending.gate.promise
          return route.fulfill({ response })
        }
        if (pending?.lost && pending.intercepted && request.action === 'read') await pending.gate.promise
      }
      if (route.request().url().startsWith(url)) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    const el = (selector) => page.locator(selector)
    const click = (selector) => el(selector).click()
    const board = el('.ws-board')
    const body = (text) => el('.board-body').filter({ hasText: text })
    const member = el('.board-member').filter({ hasText: 'Codex' })
    const textarea = el('.board-compose textarea')
    const recipient = el('.board-send select')
    async function open(path = root) {
      await el('.service .on').waitFor({ state: 'attached' })
      await page.getByRole('button', { name: /^(工作区|Workspace)$/ }).click()
      await el('.ws-open input').fill(path)
      await click('.ws-open .outline')
      await click('.ws-tab-board')
      await board.waitFor()
    }
    async function post(text) {
      await el('.board-compose textarea').fill(text)
      await click('.board-post')
      await body(text).waitFor()
      assert.equal(await el('.board-compose textarea').inputValue(), '')
    }
    async function layout(width, capture) {
      await page.setViewportSize({ width, height: width === desktop.width ? desktop.height : 844 })
      assert.equal(page.url(), url)
      assert.match(await page.title(), /Concentus/)
      assert.equal(await el('vite-error-overlay, nextjs-portal').count(), 0)
      const overflow = await page.evaluate(() => {
        const scrollWidth = document.documentElement.scrollWidth
        if (scrollWidth <= window.innerWidth) return
        const elements = Array.from(document.querySelectorAll('body *'))
          .filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1)
          .map((node) => [node.tagName, node.className, node.getBoundingClientRect().right])
          .slice(-15)
        return { scrollWidth, elements }
      })
      if (overflow) errors.push({ width, overflow })
      for (const selector of ['.ws-board', '.board-feed', '.board-compose', 'dialog[open]']) {
        const item = el(selector)
        if (await item.count())
          assert.ok(
            await item.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
            selector + ' overflows at ' + width,
          )
      }
      if (capture && screenshots) {
        await page.mouse.move(1, 1)
        await el('.board-feed').evaluate((node) => (node.scrollTop = node.scrollHeight))
        const image = { path: join(screenshots, 'board-' + capture + '.png'), animations: 'disabled' }
        if (width === desktop.width) await page.screenshot(image)
        else await board.screenshot(image)
      }
    }
    try {
      await page.goto(url)
      // Check a syntactically different path and a genuinely different project
      // with uncommitted notes. Only the service knows directory identity.
      const notesRoot = await mkdtemp(join(root, 'Notes '))
      await open(notesRoot)
      await el('.board-empty').waitFor()
      await textarea.fill('first message')
      await click('.ws-tab-task')
      await click('.ws-memory-toggle')
      await el('.ws-memory-editor textarea').fill('save these notes')
      await click('.ws-memory-fold')
      async function switchFolder(path) {
        await page.getByRole('button', { name: '切换目录', exact: true }).click()
        await el('.ws-open input').fill(path)
        await click('.ws-open .outline')
      }
      await switchFolder(notesRoot + require('node:path').sep)
      await el('.ws-open').waitFor({ state: 'hidden' })
      await switchFolder(root)
      const warning = el('[role=alert]').filter({ hasText: '请先处理未保存的项目记忆' })
      await warning.waitFor()
      await page.keyboard.press('Escape')
      await click('.ws-memory-toggle')
      assert.equal(await el('.ws-memory-editor textarea').inputValue(), 'save these notes')
      await click('.ws-memory-save')
      await warning.waitFor({ state: 'hidden' })
      await switchFolder(root)
      await el('.ws-open').waitFor({ state: 'hidden' })
      const edit = page.getByRole('button', { name: '编辑留言', exact: true })
      await click('.pending-work-link')
      await edit.click()
      await el('.pending-item textarea').fill('second message')
      await page.keyboard.press('Escape')
      await click('.pending-work-link')
      await edit.click()
      assert.equal(await el('.pending-item textarea').inputValue(), 'second message')
      await el('.pending-item textarea').fill('cancel this edit')
      await el('.pending-item').getByRole('button', { name: '取消', exact: true }).click()
      await page.keyboard.press('Escape')
      await switchFolder(notesRoot)
      await el('.ws-open').waitFor({ state: 'hidden' })
      await click('.ws-tab-board')
      await textarea.waitFor()
      assert.equal(await textarea.inputValue(), 'second message')
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
        /second message/,
      )
      assert.equal(calls.length, 0)
      await page.reload()
      console.log('PASS same-folder aliases, resolved project notice, retained and cancelled board edits')
      await open()
      await el('.board-empty').waitFor()
      await click('.board-manage')
      for (const name of ['Codex', 'Ollama'])
        await el('.board-dialog .ws-options label').filter({ hasText: name }).locator('input').check()
      await click('.board-save-members')
      await member.waitFor()
      assert.equal(await el('.board-member').count(), 2)
      await post(plan)
      await click('.board-pin')
      await el('.board-pinned').filter({ hasText: '1' }).waitFor()
      const interruptReview = (route) => route.fulfill({ json: {} })
      await page.route('**/api/privacy-check', interruptReview)
      await click('.board-auto')
      await el('.board-dialog .retry-privacy').waitFor()
      assert.ok(await el('.board-start').isDisabled())
      assert.equal(calls.length, 0)
      await page.unroute('**/api/privacy-check', interruptReview)
      await click('.board-dialog .retry-privacy')
      await el('.board-start:enabled').waitFor()
      await el('.board-limit').fill('101')
      assert.equal(await el('.board-start').isDisabled(), true)
      await layout(390)
      await page.getByRole('button', { name: '取消', exact: true }).click()
      await layout(desktop.width)
      await click('.board-auto')
      await el('.board-limit').fill('3')
      assert.equal(calls.length, 0)
      await click('.board-start')
      await body(answer).waitFor()
      await el('.board-usage').filter({ hasText: '3 / 3' }).waitFor()
      assert.deepEqual(
        calls.map((c) => c.provider),
        ['codex', 'ollama', 'ollama'],
      )
      assert.deepEqual(
        calls.map((c) => c.context.trigger.text),
        [plan, plan, question],
      )
      assert.equal(calls[2].context.pinnedDecisions[0].text, plan)
      assert.ok(calls.every((c) => c.language === 'zh'))
      assert.equal(await el('.board-message').count(), 3)
      assert.match(await el('.board-usage').innerText(), /已读未发言/)
      assert.match(await el('.board-totals').innerText(), /本板累计/)
      assert.match(await el('.board-byline').nth(1).innerText(), /@Ollama/)
      assert.match(await el('.board-byline').nth(2).innerText(), /@我/)
      await layout(desktop.width, 'desktop')
      await layout(390, 'mobile')
      await layout(320)
      await layout(desktop.width)
      await member.click()
      await textarea.fill('private draft')
      await click('.ws-tab-task')
      await click('.update-notice')
      await el('.update-panel .discard-temporary').waitFor()
      assert.doesNotMatch(await el('.update-panel').innerText(), /private draft/)
      await click('.update-panel .open-pending')
      const pendingBoard = el('.pending-item').filter({ hasText: '项目留言' })
      await pendingBoard.waitFor()
      assert.doesNotMatch(await pendingBoard.innerText(), /private draft/)
      await pendingBoard.locator('.pending-heading .pending-return').click()
      assert.equal(await textarea.inputValue(), 'private draft')
      assert.equal(await recipient.inputValue(), 'codex:')
      await el('.board-reply').first().click()
      await el('.board-change-recipient').waitFor()
      await page.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal(await recipient.inputValue(), 'codex:')
      await textarea.fill('')
      await click('.ws-tab-task')
      await click('.ws-memory-toggle')
      await page.evaluate(() => {
        window.addEventListener('concentus:draft-change', () => (window.noteChanged = true), { once: true })
      })
      await el('.ws-memory-editor textarea').fill('unsaved project note')
      assert.equal(await page.evaluate(() => window.noteChanged), true)
      await click('.ws-memory-fold')
      await el('.ws-memory-editor textarea').waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: '新建任务', exact: true }).click()
      await click('.update-notice')
      await el('.update-panel .discard-temporary').waitFor()
      assert.doesNotMatch(await el('.update-panel').innerText(), /unsaved project note/)
      await page.keyboard.press('Escape')
      await click('.pending-work-link')
      const projectNotes = el('.pending-item').filter({ hasText: '项目记忆草稿' })
      await projectNotes.waitFor()
      assert.doesNotMatch(await projectNotes.innerText(), /unsaved project note/)
      await projectNotes.locator('.pending-heading .pending-return').click()
      assert.equal(await el('.ws-memory-editor textarea').inputValue(), 'unsaved project note')
      assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /unsaved project note/)
      await click('.ws-memory-cancel')
      await click('.ws-memory-discard')
      await el('.pending-work-link').waitFor({ state: 'detached' })
      await click('.update-notice')
      await el('.update-panel button.primary:enabled').waitFor()
      assert.equal(await el('.discard-temporary').count(), 0)
      assert.ok(updateActions.every((action) => action === 'check'))
      await page.keyboard.press('Escape')
      await click('.ws-tab-board')
      await click('.board-pinned')
      assert.deepEqual(await el('.board-body').allTextContents(), [plan])
      await click('.board-pinned')
      await el('.board-search input').fill('活动提醒开关')
      assert.deepEqual(await el('.board-body').allTextContents(), [answer])
      await click('.board-use')
      assert.ok((await page.getByLabel('工作区任务', { exact: true }).inputValue()).includes(answer))
      await click('.ws-tab-board')
      await click('.board-insert')
      assert.ok((await el('.board-compose textarea').inputValue()).includes(answer))
      await el('.board-compose textarea').fill('')
      assert.equal(calls.length, 3)

      // Reload the project with one provider offline. Only an explicit
      // approval can deliver the unread post when that provider comes back.
      await click('.language-switch')
      await page.getByRole('button', { name: 'Manage members', exact: true }).waitFor()
      offline = true
      await page.reload()
      await open()
      await member.filter({ hasText: 'Offline' }).waitFor()
      assert.equal(await el('.board-message').count(), 3)
      assert.match(await el('.board-pinned').innerText(), /Pinned.*1/)
      await member.click()
      assert.equal(await el('.board-send select').inputValue(), 'codex:')
      // The sender may already be searching when an acknowledgement arrives.
      // It must not overwrite the search or move focus back to the composer.
      const sending = delayResponse('post')
      await textarea.fill(direct)
      await click('.board-post')
      await sending.saved
      const search = el('.board-search input')
      await search.fill('PRIVATE_NOTE')
      sending.resume()
      await body(direct).waitFor()
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      )
      assert.equal(await search.inputValue(), 'PRIVATE_NOTE')
      assert.ok(await search.evaluate((input) => document.activeElement === input))
      await click('.board-latest')
      assert.equal(await textarea.inputValue(), '')
      await member.filter({ hasText: '1 unread' }).waitFor()
      await layout(390)
      await click('.board-once')
      await click('.board-dialog .privacy-preview summary')
      const preview = el('.board-dialog .privacy-fields pre')
      await preview.waitFor()
      assert.equal(await preview.count(), 1)
      assert.ok((await preview.innerText()).includes(direct))
      assert.ok(!(await preview.innerText()).includes(secret))
      assert.equal(await el('.board-dialog .privacy-content li').count(), 1)
      assert.match(await el('.board-dialog .privacy-content li').innerText(), /Codex/)
      await layout(320)
      const before = probes
      await click('.board-start')
      await el('.board-stop').waitFor()
      await page.waitForResponse(
        (response) =>
          response.url() === url + 'api/board' && response.request().postDataJSON().action === 'read',
      )
      assert.ok(probes > before)
      assert.equal(calls.length, 3)
      // A later post to a connected model cannot consume this one-off approval.
      await recipient.selectOption('ollama:writer:7b')
      await post('This is for a later approval.')
      await el('.board-search input').fill('later approval')
      offline = false
      await click('.board-latest')
      assert.equal(await el('.board-search input').inputValue(), '')
      await body('I will wait.').waitFor()
      assert.equal(calls.length, 4)
      assert.equal(calls[3].language, 'en')
      assert.deepEqual(calls[3].context.recipients, ['user'])
      assert.ok(!calls[3].prompt.includes(question))
      await member.filter({ hasText: 'Available' }).waitFor()
      await el('.board-message').last().locator('.board-reply').click()
      assert.equal(await el('.board-send option[value="*"]').count(), 0)
      await click('.board-parent .icon')

      await el('.board-send select').selectOption('*')
      await post(hold)
      await click('.board-auto')
      await click('.board-start')
      await el('.board-member .spinner').waitFor()
      await click('.board-current')
      assert.match(
        await page.locator('.board-message:focus .board-body').innerText(),
        /Pause before publishing/,
      )
      const note = delayResponse('post')
      await textarea.fill('Stop before releasing.')
      await click('.board-post')
      assert.ok((await note.saved).board)
      assert.ok(await el('.board-stop').isEnabled())
      await click('.board-stop')
      await el('.board-usage').filter({ hasText: 'Stopped' }).waitFor()
      note.resume()
      assert.equal(await textarea.inputValue(), '')
      assert.ok(stopped)
      assert.equal(calls.length, 5)
      assert.ok(!calls.at(-1).prompt.includes('PRIVATE_NOTE'))
      assert.ok(calls.every((c) => !c.prompt.includes(secret)))
      assert.equal(await body('Late reply').count(), 0)
      await click('.board-clear')
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      assert.equal(await el('.board-message').count(), 8)
      await el('.board-search input').fill('Codex')
      await el('.board-search input').fill('')
      await page.waitForFunction(() => {
        const el = document.querySelector('.board-feed')
        return el.scrollHeight - el.scrollTop - el.clientHeight < 2
      })
      await click('.board-clear')
      await click('.board-confirm-clear')
      await el('.board-empty').waitFor()
      await layout(desktop.width)
      await page.reload()
      await open()
      await el('.board-empty').waitFor()
      assert.equal(await el('.board-member').count(), 0)
      assert.equal(await el('.board-usage').count(), 0)
      assert.equal(calls.length, 5)

      await click('.board-manage')
      await el('.board-dialog .ws-options label').filter({ hasText: 'Codex' }).locator('input').check()
      await click('.board-save-members')
      await member.waitFor()
      await click('.board-auto')
      connection++
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await el('.board-dialog [role=alert]').waitFor()
      assert.ok(await el('.board-start').isDisabled())
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await click('.board-auto')
      await el('.board-limit').fill('2')
      await click('.board-start')
      await el('.board-stop').waitFor()
      await member.click()
      const lost = delayResponse('post', true)
      await textarea.fill(retry)
      await click('.board-post')
      assert.ok((await lost.saved).board)
      await el('.board-post').filter({ hasText: 'Retry post' }).click()
      await body(retry).waitFor()
      lost.resume()
      await body('Confirmed exactly once.').waitFor()
      assert.equal(requests.at(-1).requestId, requests.at(-2).requestId)
      assert.ok(requests.at(-1).requestId)
      assert.equal(requests.at(-1).revision, requests.at(-2).revision)
      assert.equal(await body(retry).count(), 1)
      assert.equal(calls.length, 6)
      await click('.board-stop')
      await el('.board-stop').waitFor({ state: 'hidden' })

      // A new, intentional post may have exactly the same content. Its
      // original draft must retire even when the user leaves during save.
      await member.click()
      const late = delayResponse('post')
      await textarea.fill(retry)
      await click('.board-post')
      assert.ok((await late.saved).board)
      await click('.ws-tab-task')
      await board.waitFor({ state: 'detached' })
      late.resume()
      await click('.ws-tab-board')
      await body(retry).nth(1).waitFor()
      assert.notEqual(requests.at(-1).requestId, requests.at(-2).requestId)
      assert.equal(await textarea.inputValue(), '')
      assert.ok(await el('.board-post').isDisabled())
      assert.equal(calls.length, 6)

      // Show the unsettled reservation separately from confirmed cost.
      await click('.board-clear')
      await click('.board-confirm-clear')
      await el('.board-empty').waitFor()
      await click('.board-manage')
      await el('.board-dialog .ws-options label').filter({ hasText: 'vendor/chat' }).locator('input').check()
      await click('.board-save-members')
      await el('.board-member').filter({ hasText: 'vendor/chat' }).waitFor()
      await post('reported cost')
      await post('unsettled cost 2026-07-04T11:45:00+08:00')
      await click('.board-review-open')
      await el('.board-review strong').filter({ hasText: '1 / 2' }).waitFor()
      assert.doesNotMatch(await el('.board-review').innerText(), /11:45/)
      await click('.board-review .danger')
      assert.doesNotMatch(await el('.board-dialog').innerText(), /11:45/)
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await click('.board-auto')
      const queueWarning = el('.board-dialog .privacy-warning')
      await queueWarning.filter({ hasText: 'Queue includes' }).waitFor()
      assert.match(await queueWarning.innerText(), /Time zone or UTC offset/)
      assert.doesNotMatch(await queueWarning.innerText(), /11:45/)
      await el('.board-limit').fill('2')
      await el('.board-usd').fill('0.0000001')
      assert.ok(await el('.board-start').isDisabled())
      await el('.board-usd').fill('0.1')
      await click('.board-start')
      await el('.board-usage').filter({ hasText: 'Call limit reached' }).waitFor()
      const usage = await el('.board-usage').innerText()
      assert.match(usage, /Reported cost \$0\.002/)
      assert.match(usage, /Unsettled · reserved \$0\.012048/)
      assert.match(usage, /Spending limit \$0\.1/)
      assert.match(await el('.board-totals').innerText(), /Board total · 1 batch/)
      assert.match(await el('.board-totals').innerText(), /1 with unknown cost/)
      assert.equal(calls.length, 8)
      // An in-flight confirmation can still be dismissed. Withdraw only
      // this window's start, without authorizing any subsequent messages.
      await click('.board-auto')
      const start = delayResponse('start')
      await click('.board-start')
      assert.ok((await start.saved).active)
      const withdrawn = page.waitForResponse(
        (response) =>
          response.url() === url + 'api/board' && response.request().postDataJSON().action === 'leave',
      )
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await withdrawn
      start.resume()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await el('.board-usage').filter({ hasText: 'Stopped' }).waitFor()
      assert.match(await el('.board-totals').innerText(), /Board total · 2 batches/)
      assert.match(await el('.board-totals').innerText(), /Reported cost \$0\.002/)
      assert.equal(calls.length, 8)
      await layout(320)
      assert.deepEqual(errors, [])
      console.log(
        'PASS board approval, one-off scope, connection changes, offline queue, stop, cost, idempotent retries, drafts, search, pins, reload and bilingual layouts',
      )
    } catch (error) {
      console.error(errors, (await el('body').innerText()).slice(-1200))
      throw error
    }
  } finally {
    await browser?.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
  }
}

check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
