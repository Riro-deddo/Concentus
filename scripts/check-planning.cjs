// Headless Chrome against a real local server and a disposable project.
// Model responses are deterministic. No accounts, API keys or external traffic.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, writeFile, readFile, rm, realpath } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { chromium } = require('playwright-core')

async function checkReviewRetry(browser, createApp, root, desktopSecret, cap) {
  const calls = []
  const model = 'deepseek-chat'
  const app = createApp(
    {
      discover: async () => [
        { id: 'codex', status: 'ready', verifiedModels: [], models: [], detail: '' },
        { id: 'deepseek', status: 'ready', verifiedModels: [model], models: [model], detail: '' },
      ],
      apiLimits: () => ({ calls: cap }),
      invoke: async ({ provider, onUsage }) => {
        calls.push(provider)
        onUsage?.({ inputTokens: 100, outputTokens: 50 })
        if (calls.length === 1) return '{"tasks":[{"id":1,"task":"read"},{"id":2,"task":"check"}]}'
        if (calls.length === 6) throw Error('review failed')
        return 'Review response'
      },
    },
    undefined,
    { desktopSecret },
  )
  const page = await browser.newPage({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    viewport: { width: 1366, height: 820 },
  })
  const errors = []
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url))
        return route.continue({
          headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret },
        })
      errors.push('Unexpected external request')
      return route.abort()
    })
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const label = (name) => page.getByLabel(name, { exact: true })
    const click = (name) => button(name).click()
    await page.locator('.service .on').waitFor({ state: 'attached' })
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('concentus:home', { detail: { action: 'workspace' } })),
    )
    await label('工作目录').fill(root)
    await click('打开')
    await label('选择 sum.mjs').check()
    await click('选择模型')
    for (const input of await page.locator('.ws-options input').all()) await input.check()
    await click('完成')
    await label('检验模型').selectOption('1')
    await label('执行权限').selectOption('read')
    await label('速度策略').selectOption('deep')
    await label('工作区任务').fill('检查 sum.mjs')
    if (cap === 2) {
      await page.getByText(/DeepSeek.*需要 3 次.*剩余 2 次/).waitFor()
      assert.ok(await button('开始执行').isDisabled())
      assert.equal(calls.length, 0)
    } else {
      await click('开始执行')
      const retry = button('仅重试终审 · 1 次')
      if (cap === 3) {
        await page.getByText(/无法单独重试终审.*剩余 0 次/).waitFor()
        assert.equal(await retry.count(), 0)
        assert.equal(calls.length, 6)
      } else {
        await retry.click()
        await click('取消')
        assert.equal(calls.length, 6)
        await retry.click()
        await click('批准 1 次调用')
        const totals = page.locator('.workspace-totals')
        await totals.waitFor()
        assert.match(await totals.innerText(), /7 次调用.*1050 Tokens/)
        await totals.locator('summary').click()
        await page.locator('.language-switch').click()
        await totals.filter({ hasText: 'Across attempts' }).waitFor()
        await page.setViewportSize({ width: 390, height: 844 })
        await totals.scrollIntoViewIfNeeded()
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        assert.equal(calls.length, 7)
        assert.equal(calls[6], 'deepseek')
        assert.match(await totals.innerText(), /Cumulative calls · 7/)
      }
    }
    assert.deepEqual(errors, [])
    console.log('PASS deep workspace', cap)
  } catch (e) {
    console.error('Incomplete workspace retry check', cap, calls.length, errors)
    throw e
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'Concentus 项目 ')))
  const priorRoot = await realpath(await mkdtemp(join(tmpdir(), 'Concentus prior ')))
  await writeFile(join(priorRoot, 'sum.mjs'), 'export const total = 99')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus reviews '))
  const desktopSecret = 'ab'.repeat(32)
  const file = join(root, 'sum.mjs')
  const original = 'export const total = 1'
  const proposed = 'export const total = 2'
  await writeFile(file, original)
  await writeFile(join(root, 'private.md'), 'SECRET_FIXTURE')
  await writeFile(join(root, 'renamed.json'), '{"format":"concentus-history-v2","runs":["PRIOR_TASK"]}')
  await writeFile(join(root, '.env'), 'NEVER_LIST_THIS')
  await writeFile(join(root, 'values.json'), '{"expected":2}')
  await writeFile(
    join(root, 'sum.test.mjs'),
    "import {total} from './sum.mjs'; if (total !== 1) throw Error('bad sum')",
  )
  const calls = []
  const app = createApp(
    {
      discover: async () => [
        { id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' },
        { id: 'ollama', status: 'ready', models: ['coder:7b'], verifiedModels: ['coder:7b'], detail: '' },
      ],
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
    const context = await browser.newContext({
      locale: 'zh-CN',
      viewport: { width: 1366, height: 920 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    context.setDefaultTimeout(10000)
    const page = await context.newPage()
    const errors = []
    let dropFrame = true,
      dropApply = true
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text())
    })
    await context.route('**/*', (route) => {
      if (route.request().url().startsWith(url))
        return route.continue({
          headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret },
        })
      errors.push('Unexpected external request')
      return route.abort()
    })
    // Legacy clients receive NDJSON directly. With short polling the first
    // reply just registers a channel. Only its final batch can lose a result.
    async function interruptDevelopment(tab, { enabled = () => true, committed, keepProgress = false }) {
      const channels = new Set()
      const disconnected = new Set()
      const forward = (route) =>
        route.fetch({ headers: { ...route.request().headers(), 'x-concentus-desktop': desktopSecret } })
      function drop(route, response, lines, batch) {
        const events = lines
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
        const results = events.filter((e) => e.result)
        assert.equal(results.length, 1)
        committed(results[0].result)
        if (!keepProgress) return route.fulfill({ response, body: '' })
        const kept = events
          .filter((e) => !e.result)
          .map((e) => JSON.stringify(e) + '\n')
          .join('')
        return route.fulfill({ response, body: batch ? JSON.stringify({ ...batch, lines: kept }) : kept })
      }
      await tab.route(url + 'api/workspace', async (route) => {
        const { action, taskChannel } = route.request().postDataJSON()
        if (action !== 'develop-v2' || !enabled()) return route.fallback()
        const response = await forward(route)
        assert.ok(response.ok())
        if (response.headers()['content-type']?.includes('application/x-ndjson'))
          return drop(route, response, await response.text())
        assert.equal((await response.json()).accepted, true)
        assert.ok(taskChannel)
        channels.add(taskChannel)
        return route.fulfill({ response })
      })
      await tab.route(url + 'api/task-events', async (route) => {
        const { channel, cursor } = route.request().postDataJSON()
        // Either a transient frame loss (replay succeeds), or an outage
        // lasting through all reads. The latter must still use the existing
        // operation receipt, including after pause or page reload.
        if (disconnected.has(channel)) return route.fulfill({ contentType: 'application/json', body: '' })
        if (!channels.has(channel)) return route.fallback()
        const response = await forward(route)
        assert.ok(response.ok())
        const batch = await response.json()
        if (!batch.finished) return route.fulfill({ response })
        channels.delete(channel)
        if (!keepProgress && cursor !== undefined) disconnected.add(channel)
        return drop(route, response, batch.lines, batch)
      })
    }
    // Simulate a connection closing after the service committed the result.
    // Keep every progress frame and remove only the receipt. No request
    // may invoke a model twice or repeat the write after a lost response.
    await interruptDevelopment(page, {
      enabled: () => dropFrame,
      committed: () => {
        dropFrame = false
      },
      keepProgress: true,
    })
    await page.route(url + 'api/workspace', async (route) => {
      const request = route.request()
      const { action } = request.postDataJSON()
      if (action !== 'apply' || !dropApply) return route.fallback()
      const response = await route.fetch({
        headers: { ...request.headers(), 'x-concentus-desktop': desktopSecret },
      })
      assert.equal((await response.json()).ok, true)
      dropApply = false
      return route.fulfill({ response, body: '{' })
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
      const home = (action, value, revision) =>
        page.evaluate((detail) => window.dispatchEvent(new CustomEvent('concentus:home', { detail })), {
          action,
          value,
          revision,
        })
      // The very next keystroke after a native chat shortcut belongs in the
      // existing draft, even when a frame is queued before React commits.
      const returnToChat = async () => {
        const focused = await page.evaluate(() => {
          window.dispatchEvent(new CustomEvent('concentus:home', { detail: { action: 'chat' } }))
          return document.activeElement?.matches('.composer textarea')
        })
        assert.equal(focused, true, 'Chat focus was deferred past the shortcut')
        await l('.composer textarea:focus').waitFor()
        assert.equal(await label('任务描述').inputValue(), '保留此草稿')
      }
      assert.equal(await page.evaluate(() => window.concentusHomeFiles), undefined)
      await label('任务描述').fill('保留此草稿')
      await home('workspace')
      await label('工作目录').fill(priorRoot)
      await click('打开')
      await label('工作区任务').waitFor()
      const previous = await page.evaluate(() => window.concentusHomeFiles())
      assert.deepEqual(previous.paths, ['sum.mjs'])
      await click('切换目录')
      await label('工作目录').fill(root)
      await click('打开')
      await page.waitForFunction(() => window.concentusHomeFiles?.().paths.includes('values.json'))
      await home('file', 'sum.mjs', previous.revision)
      await l('.toast').filter({ hasText: '重新搜索' }).waitFor()
      assert.equal(await label('筛选文件').inputValue(), '')
      assert.equal(await label('选择 sum.mjs').isChecked(), false)
      await label('工作区任务').fill('保留项目草稿')
      await returnToChat()
      await home('search')
      await l('.task-history').waitFor()
      const list = await page.evaluate(() => window.concentusHomeFiles())
      assert.notEqual(list.revision, previous.revision)
      assert.deepEqual(Object.keys(list).sort(), ['paths', 'revision', 'truncated'])
      assert.equal(list.truncated, false)
      assert.deepEqual(await page.evaluate((rev) => window.concentusHomeFiles(rev).paths, list.revision), [])
      assert.deepEqual(list.paths, ['private.md', 'sum.mjs', 'sum.test.mjs', 'values.json'])
      await home('matches', 'sum mjs', list.revision)
      await l('.ws-search input:focus').waitFor()
      assert.equal(await l('.ws-file').count(), 2)
      await returnToChat()
      await home('file', 'sum.mjs', previous.revision)
      await l('.toast').filter({ hasText: '重新搜索' }).waitFor()
      assert.equal(await label('任务描述').inputValue(), '保留此草稿')
      await home('file', 'sum.mjs', list.revision)
      await l('.ws-file button:focus').waitFor()
      assert.equal(await label('筛选文件').inputValue(), 'sum.mjs')
      assert.equal(await label('选择 sum.mjs').isChecked(), false)
      assert.equal(await label('工作区任务').inputValue(), '保留项目草稿')
      await home('file', '../removed.mjs', list.revision)
      await l('.toast').filter({ hasText: '重新搜索' }).waitFor()
      assert.equal(await label('筛选文件').inputValue(), 'sum.mjs')
      assert.equal(await l('dialog[open]').count(), 0)
      assert.equal(calls.length, 0)
      await label('筛选文件').fill('')
      await click('项目记忆')
      await home('chat')
      await label('项目笔记').waitFor()
      const blockedNote = 'sk-' + '9b'.repeat(20)
      await label('项目笔记').fill(blockedNote)
      await click('保存记忆')
      await l('.ws-memory-editor .error').filter({ hasText: '笔记未保存' }).waitFor()
      assert.equal(
        await page.evaluate((text) => JSON.stringify(localStorage).includes(text), blockedNote),
        false,
      )
      await label('项目笔记').fill('First note')
      await click('保存记忆')
      const other = await context.newPage()
      await other.goto(url)
      const hit = (name) => other.getByRole('button', { name, exact: true }).click()
      await hit('工作区')
      await other.getByLabel('工作目录', { exact: true }).fill(root)
      await hit('打开')
      await hit('项目记忆')
      const field = other.getByLabel('项目笔记', { exact: true })
      assert.equal(await field.inputValue(), 'First note')
      await click('项目记忆')
      await click('清除记忆')
      await field.fill('Changed in another window')
      await hit('保存记忆')
      await l('dialog[open] .error').waitFor()
      assert.ok(await button('确认清除').isDisabled())
      await click('关闭')
      await click('项目记忆')
      assert.equal(await label('项目笔记').inputValue(), 'Changed in another window')
      await click('清除记忆')
      await click('确认清除')
      await other.close()
      await label('选择 private.md').check()
      await label('选择 sum.mjs').check()
      await click('选择模型')
      await l('.ws-options input').first().check()
      await click('完成')
      await l('.ws-context > summary').click()
      await label('排除此文件').check()
      const interruptReview = (route) => route.fulfill({ json: {} })
      await page.route('**/api/privacy-check', interruptReview)
      await label('工作区任务').fill('修正 sum.mjs 的计算')
      await label('选择 renamed.json').check()
      const consent = l('.ws-export-consent')
      await consent.waitFor()
      assert.match(await consent.innerText(), /历史备份/)
      assert.match(await consent.innerText(), /Codex/i)
      assert.doesNotMatch(await consent.innerText(), /PRIOR_TASK/)
      assert.ok(await button('开始执行').isDisabled())
      await consent.locator('input').check()
      await l('.ws-compose .retry-privacy').waitFor()
      assert.ok(await button('开始执行').isDisabled())
      assert.equal(calls.length, 0)
      await page.unroute('**/api/privacy-check', interruptReview)
      await l('.ws-compose .retry-privacy').click()
      await l('.ws-compose button.primary:enabled').waitFor()
      assert.ok(await button('开始执行').isEnabled())
      await label('工作区任务').fill('修正 sum.mjs 的计算结果')
      await consent.waitFor()
      assert.equal(await consent.locator('input').isChecked(), false)
      assert.ok(await button('开始执行').isDisabled())
      await l('.ws-review-exports summary').click()
      assert.doesNotMatch(await l('.ws-review-exports').innerText(), /PRIOR_TASK/)
      await click('从本次选择排除导出')
      assert.ok(!(await label('选择 renamed.json').isChecked()))
      assert.ok(await label('选择 sum.mjs').isChecked())
      assert.match(await readFile(join(root, 'renamed.json'), 'utf8'), /PRIOR_TASK/)
      await label('工作区任务').fill('修正 sum.mjs 的计算')
      await l('.ws-compose .budget-control summary').click()
      await label('最多调用次数').fill('1')
      await l('.ws-context-members summary').first().click()
      assert.doesNotMatch(await l('.ws-context-members').innerText(), /private.md/)
      assert.match(await l('.ws-context-members').innerText(), /sum.mjs/)
      await l('.ws-compose .privacy-preview summary').click()
      const shared = l('.ws-compose .ws-share-view')
      await shared.waitFor()
      assert.equal(await shared.count(), 1)
      assert.match(await shared.innerText(), /sum\.mjs/)
      assert.doesNotMatch(await l('.ws-compose .privacy-preview').innerText(), /private\.md/)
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
      assert.equal(dropFrame, false)
      assert.equal(dropApply, false)
      await click('撤销修改')
      await click('确认撤销')
      await button('撤销修改').waitFor({ state: 'detached' })
      assert.equal(await readFile(file, 'utf8'), original)

      await click('开始执行')
      await click('暂存到本机')
      await click('确认暂存')
      await button('恢复审阅').waitFor()
      dropFrame = true
      await label('执行权限').selectOption('auto')
      await click('开始执行')
      await click('允许并执行')
      await button('撤销修改').waitFor()
      assert.equal(await readFile(file, 'utf8'), proposed)
      assert.equal(calls.length, 3)
      assert.equal(dropFrame, false)
      await click('恢复审阅')
      await click('保留暂存并收起')
      await button('撤销修改').waitFor()
      await click('删除暂存')
      await click('删除')
      await button('恢复审阅').waitFor({ state: 'detached' })
      await label('选择 sum.mjs').uncheck()
      await label('选择 values.json').check()
      await page.setViewportSize({ width: 390, height: 844 })
      await click('项目快照')
      await l('.ws-snap-row .text').first().click()
      await label('恢复 sum.mjs').check()
      assert.match(await l('.ws-snap-file .ws-diff').innerText(), /total = 1/)
      assert.ok(await l('dialog[open]').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await click('恢复所选 (1)')
      await click('确认恢复')
      await l('.ws-expiry').filter({ hasText: '已恢复' }).waitFor()
      assert.equal(await readFile(file, 'utf8'), original)
      assert.equal(await button('撤销修改').count(), 0)
      await page.setViewportSize({ width: 1366, height: 920 })
      await label('选择 sum.mjs').waitFor()
      await page.waitForFunction(() => !document.querySelector('[aria-label="选择 sum.mjs"]')?.disabled)
      assert.equal(await label('选择 sum.mjs').isChecked(), false)
      assert.equal(await label('选择 values.json').isChecked(), true)
      await label('选择 sum.mjs').check()
      await label('选择 values.json').uncheck()
      await label('执行权限').selectOption('review')
      await click('选择模型')
      await l('.ws-options input').first().check()
      await click('完成')

      // This test entry was chosen in the verification dialog, outside the
      // files sent to the model. It must survive storage and window reload.
      await click('开始执行')
      await click('暂存到本机')
      await click('确认暂存')
      await click('恢复审阅')
      await click('在副本中验证')
      await label('检查文件 1').selectOption('sum.test.mjs')
      await click('确认验证')
      await l('.ws-verify details').waitFor()
      assert.match(await l('.ws-verify details').innerText(), /原版\s*通过.*修改版\s*退出码 1/)
      assert.ok(await button('应用修改').isDisabled())
      await click('保留暂存并收起')
      await click('恢复审阅')
      await button('重新验证').waitFor()
      assert.ok(await button('应用修改').isDisabled())
      await click('重新验证')
      assert.equal(await label('检查文件 1').inputValue(), 'sum.test.mjs')
      assert.equal(await label('检查方式 1').inputValue(), 'test')
      assert.ok(await label('检查方式 1').isDisabled())
      await click('取消')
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
      assert.equal(calls.length, 4)
      await l('dialog').getByLabel('任务总额 (USD)').fill('')
      await l('dialog').getByLabel('最多调用次数').fill('1')
      await click('确认执行')
      await l('.budget-report:visible').first().waitFor()
      await page.waitForFunction(() =>
        JSON.parse(localStorage.getItem('concentus:history:v1') || '[]').some(
          (r) => r.budget?.calls === 1 && r.results[0].status === 'done',
        ),
      )
      assert.equal(calls.length, 5)
      // A truncated final frame and a stalled receipt lookup are independent.
      // Pause polling, then recover the existing proposal without a second call.
      for (const reload of [false, true]) {
        const fresh = await context.newPage()
        const press = (name) => fresh.getByRole('button', { name, exact: true }).click()
        const before = calls.length
        let hold = true
        await interruptDevelopment(fresh, { committed: (result) => assert.equal(result.status, 'pending') })
        await fresh.route(url + 'api/workspace', async (route) => {
          const { action } = route.request().postDataJSON()
          if (action === 'receipt' && hold) return route.fulfill({ json: { status: 'running' } })
          return route.fallback()
        })
        await fresh.goto(url)
        await press('工作区')
        await fresh.getByLabel('工作目录', { exact: true }).fill(root)
        await press('打开')
        await fresh.getByLabel('选择 sum.mjs', { exact: true }).check()
        await press('选择模型')
        await fresh.locator('.ws-options input').first().check()
        await press('完成')
        await fresh.getByLabel('工作区任务', { exact: true }).fill('recover proposal')
        await press('开始执行')
        await press('停止查询')
        await fresh.getByRole('button', { name: '重试恢复待审修改' }).waitFor()
        hold = false
        if (reload) {
          await fresh.reload()
          await press('工作区')
        } else await press('重试恢复待审修改')
        await fresh.locator('.ws-result .ws-diff').waitFor()
        assert.match(await fresh.locator('.ws-result .ws-diff').innerText(), /total = 2/)
        await press('放弃修改')
        await press('确认放弃')
        await fresh.locator('.ws-result').waitFor({ state: 'detached' })
        await press('切换目录')
        await press('打开')
        await fresh.locator('.ws-open').waitFor({ state: 'detached' })
        assert.equal(calls.length, before + 1)
        assert.equal(await readFile(file, 'utf8'), original)
        await fresh.close()
      }
      // Drop the final response *after* committing each write, then pause the
      // receipt lookup. Retrying must never change the audience or send again.
      for (const automatic of [true, false]) {
        const fresh = await context.newPage()
        const button = (name) => fresh.getByRole('button', { name, exact: true })
        const press = (name) => button(name).click()
        const label = (name) => fresh.getByLabel(name, { exact: true })
        const before = calls.length
        let drop = automatic ? 'develop-v2' : 'apply'
        const writes = []
        await interruptDevelopment(fresh, {
          enabled: () => drop === 'develop-v2',
          committed: (result) => {
            assert.equal(result.status, 'applied')
            writes.push('develop-v2')
          },
        })
        await fresh.route(url + 'api/workspace', async (route) => {
          const request = route.request()
          const { action } = request.postDataJSON()
          if (action === 'receipt') return route.fulfill({ json: { status: 'running' } })
          if (action === 'develop-v2' || action !== drop) return route.fallback()
          writes.push(action)
          const reply = await route.fetch({
            headers: { ...request.headers(), 'x-concentus-desktop': desktopSecret },
          })
          assert.ok(reply.ok())
          return route.fulfill({ response: reply, body: '{' })
        })
        await fresh.goto(url)
        await press('工作区')
        await label('工作目录').fill(root)
        await press('打开')
        await label('选择 sum.mjs').check()
        await press('选择模型')
        await fresh
          .locator('.ws-options label')
          .filter({ hasText: /Ollama/ })
          .locator('input')
          .check()
        await press('完成')
        await fresh.locator('.ws-context > summary').click()
        await label('仅本地 Ollama').check()
        await label('工作区任务').fill('local only')
        await fresh.locator('.ws-compose .budget-control summary').click()
        await label('最多调用次数').fill('1')
        if (automatic) await label('执行权限').selectOption('auto')
        await press('开始执行')
        if (automatic) await press('允许并执行')
        else {
          await press('应用修改')
          await press('确认应用')
        }
        await press('停止查询')
        await press('重试恢复待审修改')
        const result = fresh.locator('.ws-result').filter({ hasText: '已应用修改' })
        await result.waitFor()
        assert.match(await result.innerText(), /Ollama · coder:7b/)
        assert.equal(await readFile(file, 'utf8'), proposed)
        assert.equal(await label('选择 sum.mjs').isChecked(), true)
        assert.equal(await label('最多调用次数').inputValue(), '1')
        await press('项目记忆')
        assert.match(await fresh.locator('.ws-memory-last strong').innerText(), /已写入/)
        await press('关闭')
        await press('选择模型')
        await fresh.locator('.ws-options label').filter({ hasText: /Codex/ }).locator('input').check()
        await press('完成')
        await label('仅本地 Ollama').waitFor({ state: 'attached' })
        assert.equal(await label('仅本地 Ollama').isChecked(), true)
        assert.equal(await button('开始执行').isDisabled(), true)
        const firstWrite = drop
        if (automatic) {
          drop = 'undo'
          await press('撤销修改')
          await press('确认撤销')
          await press('停止查询')
          await press('重新核对操作')
        } else {
          drop = 'snapshot-restore'
          await press('项目快照')
          await fresh.locator('.ws-snap-row .text').first().click()
          await label('恢复 sum.mjs').check()
          await press('恢复所选 (1)')
          await press('确认恢复')
          await fresh.locator('dialog[open] button').filter({ hasText: '停止查询' }).last().click()
          await fresh.locator('dialog[open]').getByRole('button', { name: '重新核对操作' }).click()
        }
        await fresh.locator('.ws-result').waitFor({ state: 'detached' })
        assert.equal(await button('撤销修改').count(), 0)
        await press('项目记忆')
        assert.match(
          await fresh.locator('.ws-memory-last strong').innerText(),
          automatic ? /已撤销/ : /此后恢复过快照/,
        )
        await press('关闭')
        assert.deepEqual(writes, [firstWrite, drop])
        assert.equal(await readFile(file, 'utf8'), original)
        assert.equal(calls.length, before + 1)
        await fresh.close()
      }
      assert.match(await l('.budget-report:visible').first().innerText(), /费用未知/)
      await l('.language-switch').click()
      await l('.budget-report:visible').first().filter({ hasText: 'unknown cost' }).waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await layout()
      assert.match(await l('.budget-report:visible').first().innerText(), /unknown cost/)
      assert.deepEqual(errors, [])
      for (const cap of [2, 3, 4]) await checkReviewRetry(browser, createApp, root, desktopSecret, cap)
      console.log(
        'PASS workspace preview, file exclusion, budget, copy checks, apply, undo, saved reviews, expiry, receipt recovery, snapshots, cross-window notes and bilingual layouts',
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
    await rm(priorRoot, { recursive: true, force: true, maxRetries: 3 })
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
  }
}
check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
