// Drive two workspaces against one disposable project. Both model calls
// must overlap, but approving either proposal must make the other stale.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, realpath, writeFile, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

async function run(browser, locale, createApp) {
  const t = (zh, en) => (locale === 'zh-CN' ? zh : en)
  const desktopSecret = 'ab'.repeat(32)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'Concentus tasks ')))
  const file = join(root, 'sum.mjs')
  const source = 'export const total = 0'
  const finish = [Promise.withResolvers(), Promise.withResolvers()]
  const calls = []
  const errors = []
  const app = createApp(
    {
      discover: async () => [{ id: 'codex', status: 'ready', verifiedModels: [], models: [], detail: '' }],
      invoke: async ({ prompt, signal }) => {
        const index = prompt.includes('ALPHA') ? 0 : 1
        calls.push({ index, prompt })
        await finish[index].promise
        signal.throwIfAborted()
        return JSON.stringify({
          summary: 'Proposal ' + (index + 1),
          files: [{ path: 'sum.mjs', content: 'export const total = ' + (index + 1) }],
        })
      },
    },
    undefined,
    { desktopSecret, resources: () => ({ cores: 4, freeBytes: 8 * 1024 ** 3 }) },
  )
  const page = await browser.newPage({
    locale,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    viewport: { width: 1366, height: 880 },
  })
  try {
    await writeFile(file, source)
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    page.setDefaultTimeout(12000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url))
        return route.continue({
          headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret },
        })
      errors.push('Unexpected external request')
      return route.abort()
    })
    await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
    const l = (s) => page.locator(s)
    const panel = l('[data-workspace-slot]:not([hidden])')
    const tab = (n) => l('.ws-task-select').nth(n - 1)
    const add = l('.ws-task-new')
    const button = (name) => page.getByRole('button', { name, exact: true })
    const editor = panel.locator('textarea[aria-label="' + t('工作区任务', 'Workspace task') + '"]')
    async function visit() {
      await l('.service .on').waitFor({ state: 'attached' })
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent('concentus:home', { detail: { action: 'workspace' } })),
      )
      await add.waitFor()
    }
    async function start(text) {
      await editor.waitFor()
      assert.equal(await editor.inputValue(), '')
      const pick = panel.getByLabel(t('选择 sum.mjs', 'Select sum.mjs'), { exact: true })
      assert.equal(await pick.isChecked(), false)
      await pick.check()
      await button(t('选择模型', 'Choose models')).click()
      await l('.ws-options input').first().check()
      await button(t('完成', 'Done')).click()
      await editor.fill(text)
      await button(t('开始执行', 'Run task')).click()
      await tab(text === 'ALPHA' ? 1 : 2)
        .filter({ hasText: t('执行中', 'Running') })
        .waitFor()
    }
    await page.goto(url)
    await visit()
    await page.getByLabel(t('工作目录', 'Project folder'), { exact: true }).fill(root)
    await button(t('打开', 'Open')).click()
    await start('ALPHA')
    const first = await page.evaluate(() => window.concentusHomeFiles().revision)
    await add.click()
    await start('BETA')
    const second = await page.evaluate(() => window.concentusHomeFiles().revision)
    assert.notEqual(first, second)
    const deadline = Date.now() + 9000
    while (calls.length !== 2 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 40))
    assert.deepEqual(calls.map((c) => c.index).sort(), [0, 1])
    for (const { index, prompt } of calls) {
      assert.ok(prompt.includes(source))
      assert.ok(!prompt.includes(index ? 'ALPHA' : 'BETA'))
    }
    finish[1].resolve()
    await tab(2)
      .filter({ hasText: t('待审', 'Review') })
      .waitFor()
    await tab(1)
      .filter({ hasText: t('执行中', 'Running') })
      .waitFor()
    finish[0].resolve()
    await tab(1)
      .filter({ hasText: t('待审', 'Review') })
      .waitFor()
    assert.equal(await readFile(file, 'utf8'), source)
    await page.waitForFunction(
      () =>
        Object.keys(localStorage).filter((k) => k.startsWith('concentus:draft:v1:workspace:')).length === 2,
    )
    assert.equal(
      await page.evaluate(
        () => Object.keys(sessionStorage).filter((k) => k.startsWith('concentus:review')).length,
      ),
      2,
    )
    await page.reload()
    await visit()
    await tab(2).click()
    await panel.getByText('Proposal 2', { exact: true }).first().waitFor()
    assert.equal(await editor.inputValue(), 'BETA')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.setViewportSize({ width: 1366, height: 880 })
    await button(t('应用修改', 'Apply changes')).click()
    await button(t('确认应用', 'Confirm apply')).click()
    await tab(2)
      .filter({ hasText: t('已完成', 'Done') })
      .waitFor()
    assert.equal(await readFile(file, 'utf8'), 'export const total = 2')
    await tab(1).click()
    await panel.getByText('Proposal 1', { exact: true }).first().waitFor()
    assert.equal(await editor.inputValue(), 'ALPHA')
    await button(t('应用修改', 'Apply changes')).click()
    await button(t('确认应用', 'Confirm apply')).click()
    await panel.getByText(/文件已变更，不能应用|Files changed. Discard/).waitFor()
    assert.equal(await readFile(file, 'utf8'), 'export const total = 2')
    assert.equal(calls.length, 2)
    await button(t('放弃修改', 'Discard changes')).click()
    await button(t('确认放弃', 'Confirm discard')).click()
    await page.waitForFunction(
      () => !Object.keys(sessionStorage).some((k) => k.startsWith('concentus:review')),
    )
    for (let n = 3; n <= 8; n++) {
      await add.click()
      await l('[data-workspace-slot="' + n + '"] .ws-title').waitFor()
    }
    assert.equal(await add.isDisabled(), true)
    assert.equal(await l('.ws-task-select').count(), 8)
    await l('.ws-task-close').click()
    await l('[data-workspace-slot="8"]').waitFor({ state: 'detached' })
    assert.equal(await add.isEnabled(), true)
    await tab(2).click()
    assert.equal(await editor.inputValue(), 'BETA')
    assert.equal(await readFile(file, 'utf8'), 'export const total = 2')
    assert.equal(calls.length, 2)
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      locale,
      'concurrent workspace sessions, separate drafts, recovery, review and conflicting writes',
    )
  } catch (error) {
    console.error(
      'Workspace tabs failed',
      locale,
      calls.length,
      errors,
      (await page.locator('body').innerText()).slice(-580),
    )
    throw error
  } finally {
    finish.forEach((p) => p.resolve())
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
async function main() {
  const { createApp } = await import('../server/http.mjs')
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) await run(browser, locale, createApp)
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
