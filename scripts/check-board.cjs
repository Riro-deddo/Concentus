// Headless Chrome, the real HTTP service and a disposable project. Both
// providers are deterministic fixtures. No keys or external requests.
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
  const app = createApp(
    {
      discover: async () => {
        probes++
        return [
          { id: 'codex', status: offline ? 'missing' : 'ready', models: [], verifiedModels: [], detail: '' },
          { id: 'ollama', status: 'ready', models: ['writer:7b'], verifiedModels: ['writer:7b'], detail: '' },
        ]
      },
      async invoke({ provider, prompt, signal, language }) {
        const context = JSON.parse(prompt.split('\n').at(-1))
        calls.push({ provider, prompt, language, context })
        const { text } = context.trigger
        if (text === hold) {
          await once(signal, 'abort')
          stopped = true
          return JSON.stringify({ to: '*', text: 'Late reply' })
        }
        if (text === direct) return JSON.stringify({ to: 'user', text: 'I will wait.' })
        if (text === plan && provider === 'codex')
          return JSON.stringify({ to: 'ollama:writer:7b', text: question })
        if (text === question) return JSON.stringify({ to: 'user', text: answer })
        return '{"silent":true}'
      },
    },
    undefined,
    { dataDir },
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
    })
    page.setDefaultTimeout(16000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type())) errors.push(message.text())
    })
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url)) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    const el = (selector) => page.locator(selector)
    const click = (selector) => el(selector).click()
    const board = el('.ws-board')
    const body = (text) => el('.board-body').filter({ hasText: text })
    const member = el('.board-member').filter({ hasText: 'Codex' })
    async function open() {
      await el('.service .on').waitFor({ state: 'attached' })
      await page.getByRole('button', { name: /^(工作区|Workspace)$/ }).click()
      await el('.ws-open input').fill(root)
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
      await click('.board-auto')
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
      assert.deepEqual(calls.map((c) => c.provider), ['codex', 'ollama', 'ollama'])
      assert.deepEqual(calls.map((c) => c.context.trigger.text), [plan, plan, question])
      assert.equal(calls[2].context.pinnedDecisions[0].text, plan)
      assert.ok(calls.every((c) => c.language === 'zh'))
      assert.equal(await el('.board-message').count(), 3)
      assert.match(await el('.board-byline').nth(1).innerText(), /@Ollama/)
      assert.match(await el('.board-byline').nth(2).innerText(), /@我/)
      await layout(desktop.width, 'desktop')
      await layout(390, 'mobile')
      await layout(320)
      await layout(desktop.width)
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
      await post(direct)
      await member.filter({ hasText: '1 unread' }).waitFor()
      await layout(390)
      await click('.board-once')
      await layout(320)
      const before = probes
      await click('.board-start')
      await el('.board-stop').waitFor()
      await page.waitForResponse((response) =>
        response.url() === url + 'api/board' && response.request().postDataJSON().action === 'read',
      )
      assert.ok(probes > before)
      assert.equal(calls.length, 3)
      offline = false
      await body('I will wait.').waitFor()
      assert.equal(calls.length, 4)
      assert.equal(calls[3].language, 'en')
      assert.deepEqual(calls[3].context.recipients, ['user'])
      assert.ok(!calls[3].prompt.includes(question))
      await el('.board-message').last().locator('.board-reply').click()
      assert.equal(await el('.board-send option[value="*"]').count(), 0)
      await click('.board-parent .icon')

      await el('.board-send select').selectOption('*')
      await post(hold)
      await click('.board-auto')
      await click('.board-start')
      await el('.board-member .spinner').waitFor()
      await click('.board-stop')
      await el('.board-usage').filter({ hasText: 'Stopped' }).waitFor()
      assert.ok(stopped)
      assert.equal(calls.length, 5)
      assert.ok(!calls.at(-1).prompt.includes('PRIVATE_NOTE'))
      assert.ok(calls.every((c) => !c.prompt.includes(secret)))
      assert.equal(await body('Late reply').count(), 0)
      await click('.board-clear')
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      assert.equal(await el('.board-message').count(), 6)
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
      assert.deepEqual(errors, [])
      console.log('PASS board approval, peer and private messages, offline queue, stop, draft, pins, reload, clear and bilingual layouts')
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
