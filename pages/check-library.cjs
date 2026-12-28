// Exercise the built Pages application in fresh, isolated browser contexts.
// Fulfill every file from the local build under a trusted loopback origin. No
// traffic goes to a server, and no browser profile or clipboard is inherited.
const assert = require('node:assert/strict')
const path = require('node:path')
const { realpath } = require('node:fs/promises')
const { chromium } = require('playwright-core')
const home = 'http://127.0.0.1:43135/Concentus/'
const phrase = 'a temporary library for tests'
const preset = 'My saved setup'
const prompt = 'Organize a weekend gathering'
const reply = 'Start with a picnic.'
const another = 'Plan a book club'
const second = 'Choose one short story.'

async function check(browser, root, locale) {
  const context = await browser.newContext({
    locale,
    viewport: { width: 360, height: 800 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  const issues = []
  page.setDefaultTimeout(8000)
  const l = (selector) => page.locator(selector)
  const tabs = l('.lib-tabs button')
  const rows = l('.lib-row')
  const auto = l('.lib-auto input')
  const sidebar = l('aside')
  const toggle = l('[aria-controls=sidebar]')
  const open = async () => {
    if (!(await sidebar.isVisible())) await toggle.click()
    await l('.lib-open').click()
    await l('dialog.lib-dialog[open]').waitFor()
    assert(await l('.lib-dialog').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  }
  const close = async () => {
    await l('.lib-dialog .job-bar .icon').click()
    await l('.lib-dialog').waitFor({ state: 'detached' })
    if ((await toggle.getAttribute('aria-expanded')) === 'true' && page.viewportSize().width <= 830)
      await l('aside .brand button').click()
  }
  const access = async (first) => {
    await l('[name=passphrase]').fill(phrase)
    if (first) await l('[name=repeat]').fill(phrase)
    await l('.lib-access button[type=submit]').click()
    await tabs.first().waitFor()
  }
  const finish = async (task, answer) => {
    await l('[data-mode=single]').click()
    await l('#prompt').fill(task)
    await l('#start:enabled').click()
    await l('textarea.reply').fill(answer)
    await l('.submit:enabled').click()
    await l('.finished').waitFor()
  }
  try {
    context.on('page', () => issues.push('Unexpected tab'))
    page.on('pageerror', (error) => issues.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') issues.push(message.text())
    })
    page.on('dialog', (dialog) => {
      if (!['confirm', 'beforeunload'].includes(dialog.type())) issues.push(dialog.type())
      return dialog.accept()
    })
    await context.routeWebSocket('**/*', (socket) => {
      issues.push('Unexpected socket')
      return socket.close()
    })
    await context.route('**/*', async (route) => {
      const req = route.request()
      if (
        req.url().startsWith(home) &&
        req.method() === 'GET' &&
        ['document', 'script', 'stylesheet', 'image', 'font', 'other'].includes(req.resourceType())
      ) {
        const name = new URL(req.url()).pathname.slice('/Concentus/'.length) || 'index.html'
        const file = await realpath(path.resolve(root, name)).catch(() => null)
        if (file?.startsWith(root + path.sep)) return route.fulfill({ path: file })
      }
      issues.push('Unexpected ' + req.resourceType())
      return route.abort()
    })
    await page.goto(home)
    await l('.manual-toggle').click()
    await l('#prompt').fill('Keep my draft')
    await l('[data-mode=compare]').click()
    await open()
    assert.equal(await page.evaluate(() => localStorage.getItem('concentus:pages:library:v1')), null)
    await access(true)
    await l('.lib-save input[name=name]').fill(preset)
    await l('.lib-save .primary').click()
    await rows.first().waitFor()
    await close()
    await l('[data-mode=single]').click()
    await open()
    await l('.lib-apply').click()
    await l('.lib-dialog').waitFor({ state: 'detached' })
    assert.equal(await l('#prompt').inputValue(), 'Keep my draft')
    assert.equal(await l('[data-mode=compare]').getAttribute('aria-pressed'), 'true')

    await finish(prompt, reply)
    await open()
    assert.equal(await rows.count(), 0)
    assert.equal(await auto.isChecked(), false)
    await l('.lib-save .light').click()
    await rows.first().waitFor()
    await auto.check()
    await close()
    await l('#new-task').click()
    await finish(another, second)
    await open()
    await rows.nth(1).waitFor()
    await rows.first().locator('summary').click()
    assert.ok((await rows.first().innerText()).includes(second))
    assert(await l('.lib-dialog').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await l('.lib-lock').click()
    await l('.lib-access').waitFor()
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    for (const text of [phrase, prompt, another, reply, second, preset]) assert(!storage.includes(text))
    await page.reload()
    await page.setViewportSize({ width: 1280, height: 830 })
    await open()
    await l('[name=passphrase]').fill('an incorrect test phrase')
    await l('.lib-access button[type=submit]').click()
    await l('.lib-error').waitFor()
    await access(false)
    await tabs.last().click()
    assert.equal(await rows.count(), 2)
    assert.equal(await auto.isChecked(), false)
    await rows.first().locator('.danger').click()
    await rows.nth(1).waitFor({ state: 'detached' })
    await l('.lib-apply').click()
    await l('.lib-dialog').waitFor({ state: 'detached' })
    assert.equal(await l('#prompt').inputValue(), prompt)
    assert.equal(await l('[data-mode=single]').getAttribute('aria-pressed'), 'true')
    await open()
    await tabs.last().click()
    await l('.lib-reset').click()
    await l('.lib-empty').waitFor()
    await tabs.first().click()
    assert.equal(await rows.count(), 1)
    await l('.lib-lock').click()
    await l('.lib-reset').click()
    await l('[name=repeat]').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('concentus:pages:library:v1')), null)
    assert.deepEqual(issues, [])
    console.log(
      'PASS',
      locale,
      'Pages library presets, manual and automatic history, encryption, lock, reload, apply, remove, reset',
    )
  } catch (error) {
    console.error(locale, issues)
    throw error
  } finally {
    await context.close()
  }
}

async function main() {
  const root = await realpath(path.resolve(process.argv[2] || 'dist/pages'))
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) await check(browser, root, locale)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
