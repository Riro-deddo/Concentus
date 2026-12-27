const assert = require('node:assert/strict')
const { once } = require('node:events')
const { readFile } = require('node:fs/promises')
const { chromium } = require('playwright-core')
const { version } = require('../package.json')

;(async () => {
  const { createApp } = await import('../server/http.mjs')
  const errors = []
  let manual = 0
  let failNext = false
  const privateData = {
    name: 'private-account@example.com',
    detail: 'C:/Users/private-account/run private-prompt',
    cliVersion: 'private-version',
    models: ['private-model', 'private-disabled'],
    verifiedModels: ['private-model', 'private-model', 'private-disabled'],
    deniedModels: ['private-disabled'],
    token: 'private-token',
  }
  const app = createApp({
    supportsScanProgress: true,
    discover: async (_force, accounts, progress) => {
      if (failNext) {
        failNext = false
        throw Error('test scan failed')
      }
      if (accounts) manual++
      const clients = [
        { ...privateData, id: 'codex', status: 'ready', cliSource: 'system' },
        {
          ...privateData,
          id: 'agy',
          setupStatus: 'failed',
          setupRepair: true,
          setupError: 'network',
          setupCancellable: true,
          setupPercent: 36,
          setupInfo: {
            id: 'private-path',
            action: 'repair',
            stage: 'connect',
            received: 2024,
            issue: 'throttled',
            attempts: [{ http: 429, received: 0, ms: 34, issue: 'private-data', note: 'private-message' }],
          },
          cliSource: 'managed',
          ...(accounts
            ? { status: 'ready', probeAttempts: 2, probeMs: 8460, previousProbe: 'timeout' }
            : { status: 'installed', probeReason: 'timeout' }),
        },
        { ...privateData, id: 'claude', status: 'missing', cliInstalled: false, desktopInstalled: true },
        { ...privateData, id: 'qwencli', status: 'login', qwenLogin: 'offline' },
        { ...privateData, id: 'ollama', status: 'installed', verifiedModels: [], models: [] },
        { ...privateData, id: 'gemini', status: 'missing' },
        { ...privateData, id: 'deepseek', status: 'configured' },
      ]
      clients.forEach((row) => progress?.(row))
      return clients
    },
    invoke: async () => assert.fail('Diagnostics must not invoke a model'),
  })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port + '/'
    for (const blocked of [false, true]) {
      const context = await browser.newContext({
        locale: blocked ? 'en-US' : 'zh-CN',
        viewport: { width: 1180, height: 780 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      })
      context.setDefaultTimeout(8000)
      const posts = []
      context.on('weberror', (e) => errors.push(e.error().message))
      await context.route('**/*', (route) => {
        const request = route.request()
        if (!request.url().startsWith(base)) return route.abort()
        if (request.method() === 'POST') posts.push(new URL(request.url()).pathname)
        return route.continue()
      })
      if (blocked)
        await context.addInitScript(() => {
          if (location.protocol === 'http:') localStorage.setItem('concentus:theme', 'dark')
        })
      const page = await context.newPage()
      await page.goto(base)
      await page.locator('.service .on').waitFor({ state: 'attached' })
      await page.locator('aside .bottom > button').click()
      const start = manual
      const entry = page.locator('button.health-setting')
      await entry.waitFor()
      await page.evaluate((blocked) => {
        if (blocked)
          Object.defineProperty(window, 'indexedDB', {
            get() {
              throw Error('private-indexedDB-disabled')
            },
          })
        // Only read index metadata and keys. No history body reads or writes.
        window.probes = []
        const get = IDBObjectStore.prototype.get
        IDBObjectStore.prototype.get = function (key) {
          if (this.name === 'history') window.probes.push([this.transaction.mode, key])
          return get.call(this, key)
        }
      }, blocked)
      await entry.click()
      const panel = page.locator('dialog[open] .health-panel')
      await panel.locator('[data-storage="' + (blocked ? 'unavailable' : 'ok') + '"]').waitFor()
      assert.equal(manual, start)
      assert.equal(await panel.locator('[data-client]').count(), 6)
      assert.doesNotMatch(await panel.innerText(), /private-/i)
      assert.match(await panel.innerText(), blocked ? /timed out/i : /超时/)
      assert.equal(await panel.evaluate((el) => el.closest('.shell').classList.contains('dark')), blocked)
      assert.deepEqual(await page.evaluate(() => window.probes), blocked ? [] : [['readonly', 'index:v2']])
      if (blocked) await page.setViewportSize({ width: 360, height: 640 })
      assert.ok(
        await panel.evaluate((el) =>
          [el, el.closest('dialog')].every((n) => n.scrollWidth <= n.clientWidth + 1),
        ),
      )
      await panel.locator('.health-refresh').click()
      await panel.locator('[data-client="agy"][data-status="ready"]').waitFor()
      assert.equal(manual, start + 1)
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        panel.locator('.health-export').click(),
      ])
      const raw = await readFile(await file.path(), 'utf8')
      assert.doesNotMatch(raw, /private-|Users|verifiedModels|userAgent|prompt|rawOutput|example\.com/i)
      const data = JSON.parse(raw)
      assert.equal(data.version, version)
      assert.equal(data.storage.status, blocked ? 'unavailable' : 'ok')
      assert.equal(data.clients.length, 6)
      const setup = data.clients.find((c) => c.id === 'agy').setup
      assert.equal(setup.percent, 36)
      assert.equal(setup.retained, true)
      assert.equal(setup.action, 'repair')
      assert.equal(setup.issue, 'throttled')
      assert.equal(setup.attempts[0].http, 429)
      assert.match(await panel.innerText(), /HTTP 429/)
      assert.equal(data.clients.find((c) => c.id === 'ollama').status, 'empty')
      assert.equal(data.clients.find((c) => c.id === 'qwencli').status, 'offline')
      assert.equal(data.clients.find((c) => c.id === 'gemini').status, 'missing')
      assert.equal(data.ready, 2)
      assert.equal(data.updates, 'browser')
      assert.equal(data.clients.find((c) => c.id === 'codex').models, 1)
      assert.equal(data.clients.find((c) => c.id === 'claude').source, 'desktop')
      assert.equal(data.clients.find((c) => c.id === 'agy').source, 'managed')
      const last = data.scans.findLast((s) => s.reason === 'manual')
      assert.equal(last.outcome, 'applied')
      const agy = last.clients.find((c) => c.id === 'agy')
      assert.equal(agy.attempts, 2)
      assert.equal(agy.elapsedMs, 8460)
      assert.equal(agy.retryCause, 'timeout')
      assert.deepEqual(posts, ['/api/clients/refresh'])
      failNext = true
      await panel.locator('.health-refresh').click()
      await panel.locator('[data-scan-stale]').waitFor()
      assert.equal(await panel.locator('[data-tone=online]').count(), 1)
      assert.equal(await panel.locator('[data-client]').count(), 6)
      assert.equal(await panel.locator('[data-status=ready]').count(), 0)
      await panel.locator('.health-refresh').click()
      await panel.locator('[data-client="agy"][data-status=ready]').waitFor()
      assert.equal(manual, start + 2)
      assert.equal(await panel.locator('[data-scan-stale]').count(), 0)
      assert.deepEqual(posts, Array(3).fill('/api/clients/refresh'))
      await page.route('**/api/clients/refresh', (r) => r.abort(), { times: 1 })
      const heartbeat = page.waitForResponse(base + 'api/status')
      await panel.locator('.health-refresh').click()
      assert.equal((await heartbeat).status(), 200)
      await panel.locator('[data-scan-stale]').waitFor()
      assert.equal(await panel.locator('[data-tone=online]').count(), 1)
      await panel.locator('.health-refresh').click()
      await panel.locator('[data-client="agy"][data-status=ready]').waitFor()
      assert.equal(manual, start + 3)
      await page.route('**/api/clients/refresh', (r) => r.fulfill({ status: 404, json: {} }))
      await panel.locator('.health-refresh').click()
      await panel.locator('[data-limited-refresh]').waitFor()
      assert.equal(await panel.locator('[data-tone=online]').count(), 1)
      assert.equal(manual, start + 3)
      await context.close()
      console.log(
        'PASS',
        blocked ? 'compact dark English with unavailable storage' : 'light Chinese with read-only storage',
        'manual recheck, redacted local report',
      )
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
