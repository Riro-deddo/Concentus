const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
;(async () => {
  const { createApp } = await import('../server/http.mjs')
  const { createConnections } = await import('../server/connections.mjs')
  const { scanClients } = await import('../server/providers.mjs')
  const agy = 'article[aria-label="Antigravity"]'
  const row = (id, status, extra = {}) => ({
    id,
    status,
    cliInstalled: true,
    models: [],
    detail: 'local-private-fixture',
    ...extra,
  })
  let signed = false,
    mode = 'initial',
    batches = 0,
    localChecks = 0,
    probes = 0
  const releaseModels = Promise.withResolvers()
  const targets = []
  const clients = createConnections({
    native: {
      async probeClients(_models, report, force, _allow, _activity, manual, only) {
        if (only) targets.push([only, manual])
        batches++
        if (mode === 'interrupted') throw Error('Simulated client interruption')
        return scanClients(
          only ? [only] : ['agy', 'codex'],
          async (id, early) => {
            if (id === 'codex') {
              return row(id, 'login')
            }
            if (!signed) return row(id, 'login')
            probes++
            if (mode === 'focus') await delay(370)
            if (mode === 'recover' && probes === 1) return row(id, 'installed', { probeReason: 'timeout' })
            if (mode === 'unsupported') return row(id, 'installed', { probeReason: 'unknown' })
            if (mode === 'recover') {
              early(row(id, 'ready', { modelScan: true }))
              await releaseModels.promise
            }
            return row(id, 'ready', { verifiedModels: ['private-model-fixture'] })
          },
          report,
          force,
        )
      },
      probeOllama: async () => {
        localChecks++
        return row('ollama', 'ready', { models: ['local'], verifiedModels: ['local'] })
      },
    },
  })
  const server = createApp(clients)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port + '/'
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  try {
    await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await page.goto(origin)
    await page.locator('.service .on').waitFor({ state: 'attached' })
    await page.locator('aside nav button:nth-child(4)').click()
    await page.locator('.connect-tabs button:last-child').click()
    const status = (name) => page.locator(agy + ' .status.' + name).waitFor({ state: 'attached' })
    await status('login')
    const trigger = async (name, focus = false) => {
      mode = name
      batches = 0
      probes = 0
      await page.evaluate((focus) => {
        const button = document.querySelector('.model-refresh button')
        if (!button || button.disabled) throw Error('no manual refresh')
        if (focus) window.dispatchEvent(new Event('focus'))
        button.click()
        if (focus) window.dispatchEvent(new Event('focus'))
      }, focus)
    }
    const settled = async () => {
      await page.waitForFunction(
        () =>
          window.concentusScanTrace().at(-1)?.outcome === 'applied' &&
          !document.querySelector('.model-refresh button').disabled,
      )
      const log = await page.evaluate(() => window.concentusScanTrace())
      assert(!JSON.stringify(log).includes('private'))
      const last = log.at(-1)
      assert.equal(last.reason, 'manual')
      assert.equal(batches, 1)
      return last.clients.find((r) => r.id === 'agy')
    }
    signed = true
    await trigger('recover')
    await status('ready')
    assert.equal(await page.locator('.model-refresh button').isDisabled(), true)
    releaseModels.resolve()
    const recovered = await settled()
    assert.equal(recovered.attempts, 2)
    assert.equal(recovered.retryCause, 'timeout')
    await trigger('focus', true)
    assert.equal((await settled()).status, 'ready')
    assert.equal(probes, 1)
    const refreshCard = async (id, outcome) => {
      const start = await page.evaluate(() => window.concentusScanTrace().at(-1).id)
      await page.locator('article[aria-label="' + id + '"] .refresh-client').click()
      await page.waitForFunction(
        ({ start, outcome }) => {
          const last = window.concentusScanTrace().at(-1)
          return last.id > start && last.outcome === outcome
        },
        { start, outcome },
      )
    }
    const localBefore = localChecks
    const incomplete = page.locator('article[data-scan-incomplete]')
    mode = 'interrupted'
    await refreshCard('Antigravity', 'failed')
    assert.equal(await incomplete.count(), 1)
    assert.equal(await page.locator('article[aria-label=Codex] .status.login').count(), 1)
    assert.equal(await page.locator('article[aria-label=Ollama] .status.ready').count(), 1)
    assert.equal(await incomplete.locator('button').count(), 1)
    assert.match(await incomplete.innerText(), /Last success/)
    mode = 'ok'
    await refreshCard('Antigravity', 'applied')
    await status('ready')
    assert.equal(localChecks, localBefore)
    const before = batches
    await refreshCard('Ollama', 'applied')
    assert.equal(localChecks, localBefore + 1)
    assert.equal(batches, before)
    await trigger('interrupted')
    await page
      .locator('.toast')
      .filter({ hasText: /Partial scan/ })
      .waitFor()
    assert.equal(await incomplete.count(), 2)
    assert.equal(await page.evaluate(() => window.concentusScanTrace().at(-1).outcome), 'partial')
    mode = 'ok'
    await refreshCard('Antigravity', 'partial')
    assert.equal(await incomplete.count(), 1)
    await refreshCard('Codex', 'applied')
    assert.equal(await incomplete.count(), 0)
    assert.deepEqual(targets.splice(0), [
      ['agy', true],
      ['agy', true],
      ['agy', true],
      ['codex', true],
    ])
    assert.equal(localChecks, localBefore + 2)
    await trigger('unsupported')
    await status('installed')
    assert.equal((await settled()).issue, 'unknown')
    assert.equal(probes, 2)
    signed = false
    await trigger('logout')
    await status('login')
    assert.equal((await settled()).status, 'login')
    assert.equal(probes, 0)
    const card = page.locator(agy + ' .login-diagnostics')
    await card.locator('summary').click()
    await card.getByRole('button', { name: 'Refresh status' }).click()
    await page.waitForFunction(() => {
      const last = window.concentusScanTrace().at(-1)
      return last.reason === 'manual' && last.outcome === 'applied' && last.clients.length === 1
    })
    assert.deepEqual(targets, [['agy', true]])
    assert.equal(await page.locator('article[aria-label=Codex]').count(), 1)
    const oldService = []
    await page.route('**/api/clients/refresh', (r) => {
      oldService.push(r.request().postDataJSON())
      return r.fulfill({ status: 400, json: { error: 'Unsupported' } })
    })
    await card.getByRole('button', { name: 'Refresh status' }).click()
    await page
      .locator('.toast')
      .filter({ hasText: /Update the service/ })
      .waitFor()
    assert.deepEqual(oldService, [{ client: 'agy' }])
    assert.equal(await page.locator('.service .on').count(), 1)
    assert.equal(await page.locator('article[aria-label=Codex]').count(), 1)
    assert.deepEqual(errors, [])
    await checkCatalog(browser, createApp)
    console.log(
      'PASS fast status before model discovery, bounded retry, focus merge, logout and sanitized diagnostics',
    )
  } finally {
    releaseModels.resolve()
    await browser.close()
    server.emit('shutdown')
    server.closeAllConnections()
    server.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})

// Deliver a snapshot captured before a save after the fresh scan. Then keep
// a dialog open while a second writer edits a different setting.
async function checkCatalog(browser, createApp) {
  const { createCatalog } = await import('../server/catalog.mjs')
  const catalog = createCatalog({
    file: null,
    fetchImpl: async () => {
      throw Error('Offline')
    },
  })
  const app = createApp(
    { discover: async () => [{ id: 'codex', status: 'ready', models: [], verifiedModels: [], detail: '' }] },
    catalog,
  )
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' })
  const read = Promise.withResolvers()
  const release = Promise.withResolvers()
  page.setDefaultTimeout(10000)
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (route) =>
      route.request().url().startsWith(origin) ? route.continue() : route.abort(),
    )
    await page.route('**/api/catalog', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      read.resolve()
      await release.promise
      await route.fulfill({ response })
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const open = () => button('同步设置').click()
    const save = async () => {
      await button('保存设置').click()
      await page.locator('#sync-options').waitFor({ state: 'detached' })
    }
    await page.clock.install()
    await page.goto(origin)
    await page.locator('.service .on').waitFor({ state: 'attached' })
    await button('我的模型').click()
    await button('同步设置').waitFor()
    const poll = page.waitForRequest((r) => r.url() === origin + 'api/catalog')
    await page.clock.fastForward(120010)
    await poll
    await read.promise
    await open()
    await page.locator('input[name=accounts]').uncheck()
    await save()
    assert.equal(catalog.snapshot().accounts, false)
    const received = page.waitForResponse(
      (r) => r.url() === origin + 'api/catalog' && r.request().method() === 'GET',
    )
    release.resolve()
    await (await received).finished()
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
    await open()
    assert.equal(await page.locator('input[name=accounts]').isChecked(), false)
    await page.locator('input[name=auto]').uncheck()
    await save()
    assert.equal(catalog.snapshot().accounts, false)
    assert.equal(catalog.snapshot().auto, false)
    // A stale form must never overwrite a preference the user didn't touch.
    await open()
    await catalog.action({ action: 'settings', accounts: true })
    assert.equal(catalog.snapshot().accounts, true)
    await page.locator('input[name=auto]').check()
    await button('保存设置').click()
    await page.getByText(/后台权限已变化，已重新读取/).waitFor()
    assert.equal(catalog.snapshot().auto, false)
    assert.equal(catalog.snapshot().accounts, true)
    assert.equal(await page.locator('input[name=auto]').isChecked(), false)
    assert.equal(await page.locator('input[name=accounts]').isChecked(), true)
    await page.locator('input[name=auto]').check()
    await save()
    assert.equal(catalog.snapshot().accounts, true)
    assert.equal(catalog.snapshot().auto, true)
    console.log('PASS stale catalog poll ignored, unrelated preferences survive concurrent edits')
  } finally {
    release.resolve()
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
