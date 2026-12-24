// Headless Chrome against a real local server and a disposable project.
// Model responses are deterministic. No accounts, API keys or external traffic.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, writeFile, readFile, rm, realpath } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'Concentus 项目 ')))
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus reviews '))
  const desktopSecret = 'ab'.repeat(32)
  const file = join(root, 'sum.mjs')
  const original = 'export const total = 1'
  const proposed = 'export const total = 2'
  await writeFile(file, original)
  await writeFile(join(root, 'private.md'), 'SECRET_FIXTURE')
  await writeFile(join(root, 'values.json'), '{"expected":2}')
  await writeFile(
    join(root, 'sum.test.mjs'),
    "import {total} from './sum.mjs'; if (total !== 1) throw Error('bad sum')",
  )
  const calls = []
  const app = createApp(
    {
      discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }],
      invoke: async ({ prompt }) => {
        calls.push(prompt)
        return JSON.stringify({ summary: 'Patch', files: [{ path: 'sum.mjs', content: proposed }] })
      },
    },
    undefined,
    { desktopSecret, dataDir },
  )
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 1366, height: 920 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url))
        return route.continue({
          headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret },
        })
      errors.push('Unexpected external request')
      return route.abort()
    })
    const l = (s) => page.locator(s)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const click = (name) => button(name).click()
    const label = (name) => page.getByLabel(name, { exact: true })
    const layout = async () => {
      assert.equal(page.url(), url)
      assert.match(await page.title(), /Concentus/)
      assert.equal(await l('vite-error-overlay, nextjs-portal').count(), 0)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    }
    try {
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await page.goto(url)
      await l('.service .on').waitFor({ state: 'attached' })
      await click('工作区')
      await label('工作目录').fill(root)
      await click('打开')
      await label('选择 private.md').check()
      await label('选择 sum.mjs').check()
      await click('选择模型')
      await l('.ws-options input').first().check()
      await click('完成')
      await l('.ws-context > summary').click()
      await label('排除此文件').check()
      await label('工作区任务').fill('修正 sum.mjs 的计算')
      await l('.ws-compose .budget-control summary').click()
      await label('最多调用次数').fill('1')
      await l('.ws-context-members summary').first().click()
      assert.doesNotMatch(await l('.ws-context-members').innerText(), /private.md/)
      assert.match(await l('.ws-context-members').innerText(), /sum.mjs/)
      assert.equal(calls.length, 0)
      await layout()
      await page.setViewportSize({ width: 390, height: 844 })
      await layout()
      await page.setViewportSize({ width: 1366, height: 920 })
      await click('开始执行')
      await click('在副本中验证')
      assert.doesNotMatch(await l('dialog').innerText(), /private.md/)
      await l('.ws-verification-plan details summary').click()
      await label('values.json').check()
      assert.match(await l('dialog .ws-code').innerText(), /values\.json/)
      for (const width of [1366, 390, 320]) {
        await page.setViewportSize({ width, height: 844 })
        assert.ok(await label('检查文件 1').evaluate((el) => el.clientWidth >= 145), 'File name hidden')
        assert.ok(await label('values.json').evaluate((el) => el.clientWidth <= 32), 'Checkbox too wide')
        assert.ok(await l('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth))
      }
      await page.setViewportSize({ width: 1366, height: 920 })
      await click('确认验证')
      await l('.ws-verify details').waitFor()
      assert.match(await l('.ws-verify details').innerText(), /原版\s*通过.*修改版\s*通过/)
      assert.equal(calls.length, 1)
      assert.doesNotMatch(calls[0], /private\.md|SECRET_FIXTURE/)
      assert.ok(calls[0].includes(original))
      assert.equal(await readFile(file, 'utf8'), original)
      await click('应用修改')
      await click('确认应用')
      await button('撤销修改').waitFor()
      assert.equal(await readFile(file, 'utf8'), proposed)
      await click('撤销修改')
      await click('确认撤销')
      await button('撤销修改').waitFor({ state: 'detached' })
      assert.equal(await readFile(file, 'utf8'), original)

      // Reopening an already parked review must not lift a failed check.
      await label('选择 sum.test.mjs').check()
      await click('开始执行')
      await click('暂存到本机')
      await click('确认暂存')
      await click('恢复审阅')
      await click('在副本中验证')
      await click('确认验证')
      await l('.ws-verify details').waitFor()
      assert.match(await l('.ws-verify details').innerText(), /原版\s*通过.*修改版\s*退出码 1/)
      assert.ok(await button('应用修改').isDisabled())
      await click('保留暂存并收起')
      await click('恢复审阅')
      await button('重新验证').waitFor()
      assert.ok(await button('应用修改').isDisabled())
      // Advance the service clock only. Foreground notifications do not renew
      // the review. The user can explicitly extend it or reopen the project.
      const now = Date.now
      try {
        const advance = async (minutes) => {
          Date.now = () => now() + minutes * 60000
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        }
        await advance(116)
        await click('延长审阅时间')
        await l('.ws-expiry').waitFor({ state: 'detached' })
        await advance(238)
        await button('重新打开项目').waitFor()
        assert.equal(await button('应用修改').count(), 0)
        await page.setViewportSize({ width: 390, height: 844 })
        await layout()
        await click('重新打开项目')
        await l('.ws-previous > summary').click()
        assert.match(await l('.ws-previous').innerText(), /total = 2/)
        assert.equal(await readFile(file, 'utf8'), original)
        await page.setViewportSize({ width: 1366, height: 920 })
        await click('恢复审阅')
        await button('重新验证').waitFor()
        assert.ok(await button('应用修改').isDisabled())
        await click('放弃修改')
        await click('确认放弃')
        await button('应用修改').waitFor({ state: 'detached' })
      } finally {
        Date.now = now
      }
      await page.evaluate(() =>
        localStorage.setItem(
          'concentus:flows:v1',
          JSON.stringify([
            {
              id: 'budget',
              name: 'Check budget',
              prompt: '',
              mode: 'single',
              demo: false,
              updatedAt: Date.now(),
              steps: [{ provider: 'codex', model: '' }],
            },
          ]),
        ),
      )
      await page.reload()
      await l('button[title="Check budget"]').click()
      await l('.task-home textarea').fill('Check the call budget')
      await l('.task-home textarea').press('Enter')
      await l('dialog .budget-control summary').click()
      await l('dialog').getByLabel('任务总额 (USD)').fill('0')
      await l('dialog .budget-warning').waitFor()
      assert.equal(await button('确认执行').isDisabled(), true)
      assert.equal(calls.length, 2)
      await l('dialog').getByLabel('任务总额 (USD)').fill('')
      await l('dialog').getByLabel('最多调用次数').fill('1')
      await click('确认执行')
      await l('.budget-report:visible').first().waitFor()
      await page.waitForFunction(() =>
        JSON.parse(localStorage.getItem('concentus:history:v1') || '[]').some(
          (r) => r.budget?.calls === 1 && r.results[0].status === 'done',
        ),
      )
      assert.equal(calls.length, 3)
      assert.match(await l('.budget-report:visible').first().innerText(), /费用未知/)
      await l('.language-switch').click()
      await page.setViewportSize({ width: 390, height: 844 })
      await layout()
      assert.match(await l('.budget-report:visible').first().innerText(), /unknown cost/)
      assert.deepEqual(errors, [])
      console.log(
        'PASS workspace preview, file exclusion, budget, copy checks, apply, undo, saved reviews, expiry and bilingual layouts',
      )
    } catch (error) {
      console.error(errors, (await l('body').innerText()).slice(-900))
      throw error
    }
  } finally {
    await browser.close()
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
