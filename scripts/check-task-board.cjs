// Chrome + the packaged HTTP service. The two deterministic providers are
// local test doubles. No keys, model subscriptions or third-party network.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus task boards '))
  const clients = ['codex', 'agy'].map((id) => ({
    id,
    status: 'ready',
    models: [],
    verifiedModels: [],
    detail: '',
  }))
  const questions = [],
    discussions = []
  const privateNote = 'PRIVATE_NOTE_FOR_USER'
  const first = 'first independent answer'
  const second = 'second independent answer'
  const finish = Promise.withResolvers()
  const app = createApp(
    {
      discover: async () => clients,
      invoke: async ({ prompt, provider }) => {
        if (prompt.includes('"trigger"')) {
          discussions.push(prompt)
          return JSON.stringify({ to: 'user', text: 'Discussion received.' })
        }
        questions.push(prompt)
        await finish.promise
        return provider === 'codex' ? first : second
      },
    },
    undefined,
    { dataDir },
  )
  let browser
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    browser = await chromium.launch({ channel: 'chrome' })
    const page = await browser.newPage({
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      viewport: { width: 1366, height: 880 },
    })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (r) => {
      if (r.request().url().startsWith(url)) return r.continue()
      errors.push('Unexpected external request')
      return r.abort()
    })
    const l = (s) => page.locator(s)
    const click = (s) => l(s).click()
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const open = async () => {
      await l('.open-task-board:visible').first().click()
      await l('.task-board .ws-board').waitFor()
    }
    const close = async () => {
      await page.keyboard.press('Escape')
      await l('.task-board').waitFor({ state: 'detached' })
    }
    const body = (text) => l('.board-body').filter({ hasText: text })
    const recipients = l('.board-send select')
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    for (const mode of ['单模型', '并行协作', '模型接力', '并行对比']) {
      await l('.mode-switch button').filter({ hasText: mode }).click()
      await open()
      assert.equal(await l('.task-board-scope b').innerText(), mode)
      await close()
    }
    await open()
    assert.equal(await recipients.inputValue(), 'local')
    await l('.board-compose textarea').fill(privateNote)
    await click('.board-post')
    await body(privateNote).waitFor()
    await click('.board-pin')
    await l('.board-byline [aria-label="已置顶"]').waitFor()
    await close()
    // A private note can be the only work in an unsent draft.
    const prompt = l('.task-home textarea')
    for (const text of ['', 'Give one independent answer']) {
      if (text) await prompt.fill(text)
      await btn('新建任务').click()
      assert.equal(await prompt.inputValue(), '')
      await btn('撤销').click()
      assert.equal(await prompt.inputValue(), text)
      await open()
      assert.equal(await l('.board-body').innerText(), privateNote)
      assert.equal(await l('.board-byline span').innerText(), '仅自己')
      assert.equal(await l('.board-byline [aria-label="已置顶"]').count(), 1)
      await close()
    }
    await click('button.send-task')
    await btn('确认执行').click()
    const nextQuestion = l('.chat-composer textarea')
    await nextQuestion.fill('Draft while waiting')
    const editor = await nextQuestion.elementHandle()
    await nextQuestion.press('Enter')
    assert.equal(await l('dialog[open]').count(), 0)
    assert.ok(await l('.chat-composer .stop-reply').isVisible())
    await open()
    await body(privateNote).waitFor()
    assert.ok(await l('.board-use').isDisabled())
    assert.ok(await l('.board-auto').isDisabled())
    await l('.board-compose textarea').fill('Annotation while running')
    await click('.board-post')
    await body('Annotation while running').waitFor()
    finish.resolve()
    await l('.follow-up').waitFor()
    assert.ok(await editor.evaluate((el) => el === document.querySelector('.follow-up textarea')))
    assert.equal(await nextQuestion.inputValue(), 'Draft while waiting')
    assert.equal(questions.length, 2)
    assert.ok(
      !questions.some((text) => text.includes(privateNote) || text.includes(first) || text.includes(second)),
    )
    await click('.board-manage')
    assert.equal(await l('.ws-options input:checked').count(), 2)
    await click('.board-save-members')
    await l('.board-member').first().waitFor()
    await click('.task-board-summary > summary')
    await l('.task-board-list input').first().check()
    const selection = await l('.task-board-picked pre').innerText()
    assert.ok(selection.includes(first) && !selection.includes(second))
    await recipients.selectOption('codex:')
    await click('.task-board-insert')
    assert.equal(await l('.board-compose textarea').inputValue(), selection)
    await click('.board-post')
    await body(first).waitFor()
    assert.equal(discussions.length, 0)
    await click('.board-once')
    await click('.board-start')
    await body('Discussion received.').waitFor()
    assert.equal(discussions.length, 1)
    assert.ok(discussions[0].includes(first))
    assert.ok(!discussions[0].includes(second) && !discussions[0].includes(privateNote))
    await page.setViewportSize({ width: 320, height: 760 })
    assert.ok(
      await l('dialog')
        .first()
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    )
    await l('.board-use').first().click()
    await l('.task-board').waitFor({ state: 'detached' })
    assert.equal(await l('.follow-up .material-card select').inputValue(), '')
    await page.setViewportSize({ width: 1366, height: 880 })
    await btn('新建任务').click()
    await open()
    assert.equal(await l('.board-body').count(), 0)
    await close()
    await btn('我的模型').click()
    await btn('离线演练').click()
    await open()
    await click('.board-manage')
    await click('.board-save-members')
    await l('.board-member').first().waitFor()
    assert.ok(await l('.board-auto').isDisabled())
    await close()
    assert.equal(discussions.length, 1)
    assert.deepEqual(errors, [])
    console.log(
      'PASS four task-board modes, undo with and without a prompt, task continuity, private notes, opt-in comparison, reply approval, fresh task and offline demo',
    )
  } finally {
    finish.resolve()
    await browser?.close()
    app.close()
    app.closeAllConnections()
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 })
  }
}

check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
