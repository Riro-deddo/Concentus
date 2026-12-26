// Exercise a real interrupted HTTP stream in a fresh, in-memory Chrome profile.
// Client discovery, model responses and the reusable preset are fixtures. All replayed
// history snapshots come from this app's own writes in the current profile.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { chromium } = require('playwright-core')

const history = () => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')

async function denyCheckpoint(page) {
  // Abort one write after the user confirms, then let the same profile retry.
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args)
      if (args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = transaction
        queueMicrotask(() => tx.abort())
      }
      return tx
    }
  })
  const before = await page.evaluate(history)
  await page.locator('dialog[open] .primary').click()
  await page
    .locator('.toast')
    .filter({ hasText: /任务未发送|Nothing was sent/ })
    .waitFor()
  assert.equal(await page.evaluate(() => window.concentusFlushHistory()), false)
  assert.deepEqual(await page.evaluate(history), before)
}

async function preview(page) {
  await page.locator('.history-entry > button:first-child').first().click()
  await page.locator('.resume-relay button').click()
  const dialog = page.locator('dialog[open]')
  const saved = dialog.locator('.resume-used summary')
  const outgoing = dialog.locator('.privacy-preview summary')
  assert.doesNotMatch(await dialog.textContent(), /saved contribution/)
  await outgoing.click()
  await dialog.locator('.privacy-content').waitFor()
  if (await saved.count()) {
    await saved.click()
    await dialog.locator('.resume-used pre').first().waitFor()
  }
  await dialog.locator('pre').filter({ hasText: 'saved contribution' }).first().waitFor()
}

async function scenario(browser, { locale, compare, relay, capped, loseService }) {
  const { createApp } = await import('../server/http.mjs')
  const clients = ['codex', 'agy'].map((id) => ({
    id,
    status: 'ready',
    models: [],
    verifiedModels: [],
    detail: '',
  }))
  const flow = {
    id: 'recovery',
    name: 'Check recovery',
    prompt: 'Review the schedule',
    updatedAt: Date.now(),
    demo: false,
    steps: clients.map(({ id: provider }) => ({ provider, model: '' })),
    ...(relay ? { mode: 'relay', tokenLimit: 1024 } : { mode: 'parallel', compare, rounds: 0 }),
  }
  const team = !relay && !compare
  const calls = []
  const blocked = new AbortController()
  const interrupted = new AbortController()
  const waitFor = async (controller) => {
    if (!controller.signal.aborted)
      await once(controller.signal, 'abort', { signal: AbortSignal.timeout(12000) })
  }
  const app = createApp(
    {
      discover: async () => clients,
      invoke: async ({ provider, signal, prompt }) => {
        calls.push({ provider, prompt })
        if (provider === 'agy') {
          if (calls.filter((c) => c.provider === 'agy').length === 1) {
            blocked.abort()
            await once(signal, 'abort')
            interrupted.abort()
            throw signal.reason
          }
          return 'completed remaining item'
        }
        if (team && calls.length === 1)
          return JSON.stringify({
            tasks: [
              { id: 1, task: 'plan days' },
              { id: 2, task: 'check dates' },
            ],
          })
        if (team && prompt.includes('completed remaining item')) return 'reviewed both items'
        if (relay) return { text: 'saved contribution', limited: true }
        return 'saved contribution'
      },
    },
    undefined,
    { resources: () => ({ cores: 4, freeBytes: 2 ** 32 }) },
  )
  const context = await browser.newContext({ locale, reducedMotion: 'reduce', serviceWorkers: 'block' })
  const issues = []
  context.setDefaultTimeout(12000)
  context.on('weberror', (e) => issues.push(e.error().message))
  context.on('console', (m) => {
    if (['warning', 'error'].includes(m.type())) issues.push(m.text())
  })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    await context.route('**/*', (route) => {
      if (route.request().url().startsWith(url)) return route.continue()
      issues.push('Unexpected external request')
      return route.abort()
    })
    async function open(snapshot, disconnected = false) {
      const page = await context.newPage()
      if (disconnected)
        await page.addInitScript(() => {
          // Model a suspended tab which missed both change notifications.
          Object.defineProperty(window, 'BroadcastChannel', { value: undefined })
          Object.defineProperty(navigator, 'locks', { value: undefined })
          window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true)
        })
      // Simulate a WebView restoring a stale (or missing) localStorage mirror
      // on cold start. Leave the committed database and the app code intact.
      if (snapshot !== undefined)
        await page.addInitScript((snapshot) => {
          if (snapshot === null) localStorage.removeItem('concentus:history:v1')
          else localStorage.setItem('concentus:history:v1', snapshot)
        }, snapshot)
      await page.goto(url)
      await page.locator('.service .on').waitFor({ state: 'attached' })
      assert.equal(page.url(), url)
      assert.match(await page.title(), /Concentus/)
      assert.equal(await page.locator('vite-error-overlay, nextjs-portal').count(), 0)
      return page
    }
    // Simulate an upgrade from a profile with only the old history format.
    const legacy = {
      id: 'legacy',
      time: Date.now() - 60000,
      prompt: 'Keep this local answer',
      mode: 'single',
      steps: [flow.steps[0]],
      results: [{ status: 'done', output: 'Before upgrade' }],
    }
    const page = await open(compare ? JSON.stringify([legacy]) : undefined)
    await page.evaluate((flow) => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        write.call(this, key, value)
        if (
          key === 'concentus:history:v1' &&
          JSON.parse(value)[0]?.results.every((r) => r.status === 'stopped')
        )
          window.initialCheckpoint ??= value
      }
      const key = 'concentus:flows:v1'
      localStorage.setItem(key, JSON.stringify([flow]))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    }, flow)
    await page.getByTitle(flow.name, { exact: true }).click()
    await page.locator('button.send-task').click()
    if (capped) {
      await denyCheckpoint(page)
      assert.equal(calls.length, 0)
      await page.locator('button.send-task').click()
      await page.locator('dialog .budget-control summary').click()
      await page.getByLabel('Max calls', { exact: true }).fill('2')
    }
    await page.locator('dialog[open] button.primary').click()
    await page.waitForFunction(() =>
      JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]?.results.some(
        (r) => r.status === 'done' && r.output === 'saved contribution',
      ),
    )
    const [before] = await page.evaluate(history)
    assert.ok(before.interrupted)
    assert.equal(before.results.filter((r) => r.status === 'done').length, team ? 2 : 1)
    assert.equal(await page.locator('[data-task-active]').count(), 1)
    await waitFor(blocked)
    const initial = await page.evaluate(() => window.initialCheckpoint)
    assert.equal(JSON.parse(initial)[0].id, before.id)
    const pending = calls.length
    assert.equal(pending, team ? 3 : 2)
    // Exercise the desktop's graceful shutdown path as well as abrupt loss.
    if (loseService) {
      // The native shell can close the service while the renderer is still
      // saving interruption diagnostics. Never discard verified work or
      // persist an unreviewed diagnostic when the service disappears.
      let probes = 0
      await page.route('**/api/privacy-check', (route) => {
        probes++
        return route.fulfill({ json: {} })
      })
      assert.equal(await page.evaluate(() => window.concentusFlushHistory(true)), true)
      const [stopped] = await page.evaluate(history)
      assert.ok(probes > 0)
      const unfinished = stopped.results.filter((r) => r.status !== 'done')
      assert.ok(unfinished.length > 0)
      assert.ok(
        unfinished.every((r) => r.status === 'stopped' && !r.error && !r.privacyRemoved && !r.output),
        'interrupted diagnostics must not block recovery',
      )
    }
    if (relay) assert.equal(await page.evaluate(() => window.concentusFlushHistory(true)), true)
    await page.close()
    await waitFor(interrupted)
    let reopened = await open(team ? initial : relay ? null : '[]')
    if (compare) assert.deepEqual((await reopened.evaluate(history))[1], legacy)
    const [restored] = await reopened.evaluate(history)
    assert.equal(restored.id, before.id)
    assert.deepEqual(
      restored.results.filter((r) => r.status === 'done'),
      before.results.filter((r) => r.status === 'done'),
      'completed steps lost after reopen',
    )
    await preview(reopened)
    await reopened.keyboard.press('Escape')
    await reopened.locator('.resume-relay button').click()
    assert.equal(calls.length, pending)
    let stale, watching
    if (team) {
      await denyCheckpoint(reopened)
      assert.equal(calls.length, pending)
      await reopened.close()
      reopened = await open()
      assert.deepEqual(await reopened.evaluate(history), [restored])
      await preview(reopened)
      watching = await open()
      await preview(watching)
      stale = await open(undefined, true)
      await preview(stale)
    }
    await reopened.locator('dialog[open] .primary').click()
    if (capped) {
      await reopened.getByLabel('Max calls', { exact: true }).fill('1')
      assert.equal(calls.length, pending)
      await reopened.getByRole('button', { name: 'Approve and resume' }).click()
    }
    await reopened.waitForFunction((id) => {
      const [run] = JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')
      return run && run.id !== id && !run.interrupted && !document.querySelector('[data-task-active]')
    }, before.id)
    const [result, source] = await reopened.evaluate(history)
    if (compare) assert.deepEqual((await reopened.evaluate(history))[2], legacy)
    assert.equal(await reopened.evaluate(() => window.concentusFlushHistory()), true)
    if (stale) {
      await watching.locator('dialog[open]').waitFor({ state: 'detached' })
      assert.equal(await watching.locator('.resume-task button').count(), 0)
      await watching.close()
      // A second window with the old confirmation still open cannot launch
      // the same continuation twice, even without the Web Locks API.
      await stale.locator('dialog[open] .primary').click()
      await stale
        .locator('.toast')
        .filter({ hasText: /断点已更新或删除/ })
        .waitFor()
      assert.deepEqual(await stale.evaluate(history), [result, source])
      assert.equal(await stale.evaluate(() => window.concentusFlushHistory()), true)
      await stale.close()
    }
    assert.equal(source.id, before.id)
    assert.equal(source.resumedBy, result.id)
    assert.equal(result.prompt, flow.prompt)
    for (const [i, row] of before.results.entries()) {
      assert.equal(result.results[i].status, 'done')
      if (row.status === 'done') {
        assert.equal(result.results[i].carried, true)
        assert.equal(result.results[i].output, row.output)
      } else assert.ok(!result.results[i].carried)
    }
    assert.deepEqual(
      calls.slice(pending).map((c) => c.provider),
      team ? ['agy', 'codex'] : ['agy'],
    )
    if (capped) assert.equal(result.budget.calls, 1)
    if (compare) {
      assert.equal(calls.at(-1).prompt, flow.prompt)
      assert.equal(result.results.at(-1).output, 'completed remaining item')
    } else {
      assert.ok(result.results.at(-1).final)
      assert.match(calls.at(-1).prompt, /saved contribution/)
      assert.match(result.results.at(-1).output, team ? /reviewed both items/ : /completed remaining item/)
    }
    if (team) {
      // Replay an older mirror after each deletion. Neither the deleted task nor
      // the continuation pointer should come back from an older database record.
      const full = await reopened.evaluate(history)
      await reopened.locator('.history-entry').first().hover()
      await reopened.locator('.history-entry .side-remove').first().click()
      await reopened.locator('dialog[open] .danger').click()
      await reopened.waitForFunction(
        () => JSON.parse(localStorage.getItem('concentus:history:v1')).length === 1,
      )
      await reopened.close()
      const single = await open(JSON.stringify(full))
      const afterDelete = await single.evaluate(history)
      assert.deepEqual(
        afterDelete.map((r) => r.id),
        [before.id],
      )
      assert.equal(afterDelete[0].resumedBy, undefined)
      await single.locator('nav .combo-heading:has(.side-clear)').last().hover()
      await single.getByLabel('清空历史记录', { exact: true }).click()
      await single.locator('dialog[open] .danger').click()
      await single.waitForFunction(
        () => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]').length === 0,
      )
      await single.close()
      const empty = await open(JSON.stringify(afterDelete))
      assert.deepEqual(await empty.evaluate(history), [])
    }
    assert.deepEqual(issues, [])
    const mode = team ? 'team' : compare ? 'capped comparison' : 'relay'
    console.log(`PASS ${locale} interrupted ${mode}${loseService ? ' with unavailable privacy service' : ''}, no duplicate calls`)
  } finally {
    await context.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

async function check() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    await scenario(browser, { locale: 'zh-CN', loseService: true })
    await scenario(browser, { locale: 'zh-CN' })
    await scenario(browser, { locale: 'en-US', compare: true, capped: true })
    await scenario(browser, { locale: 'zh-CN', relay: true })
    await require('./check-web-handoff.cjs')(browser)
  } finally {
    await browser.close()
  }
}
check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
