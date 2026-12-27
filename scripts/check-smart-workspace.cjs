// Offline Chrome and the real HTTP service. Exercise the local recommender,
// project memory and a verification in independent copies of a throwaway project.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, writeFile, readFile, rm, realpath, mkdir } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'Smart Workspace ')))
  const root = join(dir, 'Project')
  const file = join(root, 'src/login.mjs')
  const original = "import {ok} from './session.mjs'\nexport const ready = !ok"
  const calls = []
  const deepCalls = []
  let deep = false
  const app = createApp(
    {
      discover: async () =>
        ['codex', 'agy'].map((id) => ({ id, status: 'ready', models: [], verifiedModels: [], detail: '' })),
      invoke: async ({ prompt }) => {
        if (deep) {
          deepCalls.push(prompt)
          if (deepCalls.length === 1)
            return JSON.stringify({
              tasks: [
                { id: 1, task: 'Check' },
                { id: 2, task: 'Verify' },
              ],
            })
          if (deepCalls.length === 6) throw Error('Temporary outage')
          return 'Synthetic contribution ' + deepCalls.length
        }
        calls.push(prompt)
        return JSON.stringify({
          summary: 'Check the login result.',
          files: [{ path: 'src/login.mjs', content: original.replace('!ok', 'ok') }],
        })
      },
    },
    undefined,
    { dataDir: join(dir, 'storage') },
  )
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'test'))
    await writeFile(file, original)
    await writeFile(join(root, 'src/session.mjs'), 'export const ok = true')
    await writeFile(
      join(root, 'test/login.test.mjs'),
      "import test from 'node:test'\nimport {ready} from '../src/login.mjs'\ntest('login succeeds', () => { if(!ready) throw Error('regression') })",
    )
    await writeFile(join(root, '.env'), 'SHOULD_NOT_LEAVE_THIS_FILE')
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
    const errors = []
    page.setDefaultTimeout(16000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type())) errors.push(m.text())
    })
    let picked = 0
    await page.route('**/*', (route) => {
      const request = route.request()
      if (request.url() === url + 'api/workspace' && request.postDataJSON().action === 'pick') {
        // The native picker cannot be automated on headless Linux. Only its
        // return value is supplied here. Folder opening uses the real API.
        picked++
        return route.fulfill({ json: { path: root } })
      }
      if (request.url().startsWith(url)) return route.continue()
      errors.push('Unexpected remote request')
      return route.abort()
    })
    const el = (s) => page.locator(s)
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    const label = (name) => page.getByLabel(name, { exact: true })
    try {
      await page.goto(url)
      await el('.service .on').waitFor({ state: 'attached' })
      const project = async (task) => {
        await label('任务描述').fill(task)
        await el('.compose-tools .add-material').click()
        await el('.material-menu button').filter({ hasText: '打开项目文件夹' }).click()
      }
      const waitForDraft = (text) =>
        page.waitForFunction(
          (value) => document.querySelector('.ws-compose > textarea')?.value === value,
          text,
        )
      await project('修复登录按钮')
      await waitForDraft('修复登录按钮')
      assert.equal(picked, 1)
      // The browser build must never expose the desktop new-tab bridge.
      assert.equal(await page.evaluate(() => typeof window.concentusHomeFiles), 'undefined')
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent('concentus:home', { detail: { action: 'chat' } })),
      )
      await el('.ws-compose textarea').waitFor()
      await click('新建任务')
      await project('Do not overwrite the previous draft')
      await click('选择文件夹')
      await click('取消')
      assert.equal(picked, 2)
      assert.equal(await label('工作区任务').inputValue(), '修复登录按钮')
      await label('工作区任务').evaluate((editor) => {
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(new File(['E_LOGIN_EXPIRED'], 'failure.log', { type: 'text/plain' }))
        editor.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
      })
      await click('插入草稿')
      assert.match(await label('工作区任务').inputValue(), /^修复登录按钮[\s\S]+E_LOGIN_EXPIRED/)
      await el('.ws-tab-board').click()
      await el('.board-compose textarea').fill('DECISION_DO_NOT_AUTO_SHARE')
      await el('.board-post').click()
      await el('.board-decision').click()
      assert.match(await label('项目笔记').inputValue(), /DECISION_DO_NOT_AUTO_SHARE/)
      await click('保存记忆')
      await click('项目记忆')
      await label('项目笔记').fill('Existing draft')
      await page.keyboard.press('Escape')
      await click('项目记忆')
      assert.equal(await label('项目笔记').inputValue(), 'Existing draft')
      await el('.ws-memory-editor').locator('xpath=..').locator('.line .icon').click()
      const beforeRefresh = await label('工作区任务').inputValue()
      await writeFile(join(root, 'added.txt'), 'new local file')
      await click('切换目录')
      await click('选择文件夹')
      await el('.ws-files').getByText('added.txt', { exact: true }).waitFor()
      assert.equal(await label('工作区任务').inputValue(), beforeRefresh)
      await el('.ws-tab-board').click()
      await el('.board-decision').click()
      await el('.ws-memory-append').waitFor()
      assert.match(
        await el('.ws-memory-preview').innerText(),
        /Existing draft[\s\S]+DECISION_DO_NOT_AUTO_SHARE/,
      )
      await el('.ws-memory-editor .actions .outline').first().click()
      assert.equal(await label('项目笔记').inputValue(), 'Existing draft')
      await page.keyboard.press('Escape')
      await el('.ws-tab-board').click()
      await el('.board-decision').click()
      await el('.ws-memory-append').click()
      assert.equal(await label('项目笔记').inputValue(), 'Existing draft\n\nDECISION_DO_NOT_AUTO_SHARE')
      await el('.ws-memory-cancel').click()
      await el('.ws-memory-discard').click()
      console.log('PASS same-folder refresh, close, reopen, preview, cancel, append and explicit discard')
      await click('新建任务')
      await el('.open-task-board:visible').first().click()
      await el('.task-board .board-compose textarea').fill('DRAFT_DECISION')
      await el('.task-board .board-post').click()
      await el('.task-board .board-decision').click()
      assert.equal(await label('项目笔记').inputValue(), 'DECISION_DO_NOT_AUTO_SHARE\n\nDRAFT_DECISION')
      await el('.ws-memory-cancel').click()
      await el('.ws-memory-discard').click()
      await click('项目记忆')
      assert.equal(await label('项目笔记').inputValue(), 'DECISION_DO_NOT_AUTO_SHARE')
      await el('.ws-memory-cancel').click()
      assert.doesNotMatch(await label('工作区任务').inputValue(), /DRAFT_DECISION/)
      await label('工作区任务').fill('修复登录按钮')
      await click('推荐文件')
      await el('.ws-suggest-list').waitFor()
      const list = await el('.ws-suggest-list').innerText()
      assert.match(list, /test\/login\.test\.mjs/)
      assert.doesNotMatch(list, /\.env|SHOULD_NOT_LEAVE_THIS_FILE/)
      assert.equal(await el('.ws-files input:checked').count(), 0)
      for (const width of [1366, 390, 320]) {
        await page.setViewportSize({ width, height: 820 })
        assert.ok(await el('dialog').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
        assert.ok(
          await el('.ws-suggest-list').evaluate(
            (list) =>
              list.scrollWidth <= list.clientWidth + 1 &&
              [...list.querySelectorAll('label')].every(
                (row) =>
                  row.querySelector('input').clientWidth <= 28 && row.querySelector('span').clientWidth > 100,
              ),
          ),
          'File names and reasons must fit next to compact checkboxes',
        )
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      }
      await page.setViewportSize({ width: 1366, height: 900 })
      for (const path of ['src/login.mjs', 'src/session.mjs'])
        await el('.ws-suggest-list label').filter({ hasText: path }).locator('input').check()
      await click('加入选择 · 2')
      assert.equal(await el('.ws-files input:checked').count(), 2)
      await click('选择模型')
      await el('.ws-options label').filter({ hasText: 'Codex' }).locator('input').check()
      await el('.ws-options label').filter({ hasText: 'Antigravity' }).locator('input').check()
      await click('完成')
      await label('速度策略').selectOption('deep')
      await label('执行权限').selectOption('read')
      deep = true
      await click('开始执行')
      await click('仅重试终审 · 1 次')
      assert.equal(deepCalls.length, 6)
      await click('取消')
      await click('仅重试终审 · 1 次')
      assert.equal(deepCalls.length, 6)
      await click('批准 1 次调用')
      await el('.ws-reports').waitFor()
      assert.equal(deepCalls.length, 7)
      assert.equal(deepCalls[6], deepCalls[5])
      assert.ok(deepCalls.every((prompt) => !prompt.includes('DECISION_DO_NOT_AUTO_SHARE')))
      assert.match(await el('.ws-reports').textContent(), /已沿用/)
      assert.equal(await readFile(file, 'utf8'), original)
      console.log('PASS one explicitly approved retry reuses all five completed workspace steps')
      deep = false
      await click('选择模型')
      await el('.ws-options label').filter({ hasText: 'Antigravity' }).locator('input').uncheck()
      await click('完成')
      await label('速度策略').selectOption('balanced')
      await label('执行权限').selectOption('review')
      assert.equal(calls.length, 0)
      await click('开始执行')
      await click('在副本中验证')
      assert.equal(calls.length, 1)
      assert.doesNotMatch(calls[0], /SHOULD_NOT_LEAVE_THIS_FILE|DECISION_DO_NOT_AUTO_SHARE|login\.test\.mjs/)
      await el('.ws-related-test').click()
      assert.equal(await label('检查文件 2').inputValue(), 'test/login.test.mjs')
      assert.equal(await label('检查方式 2').inputValue(), 'test')
      await click('确认验证')
      await el('.ws-verify details').nth(1).waitFor()
      assert.match(await el('.ws-steps').innerText(), /副本已验证/)
      assert.equal(await readFile(file, 'utf8'), original)
      assert.equal(page.url(), url)
      assert.match(await page.title(), /Concentus/)
      assert.equal(await el('vite-error-overlay, nextjs-portal').count(), 0)
      assert.deepEqual(errors, [])
      console.log(
        'PASS project handoff, attachment drop, explicit suggestions, decision privacy, matching tests, independent copies and narrow layouts',
      )
    } catch (error) {
      console.error(errors, (await el('body').innerText()).slice(-800))
      throw error
    }
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
