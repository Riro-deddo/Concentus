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
    probes = 0
  const releaseModels = Promise.withResolvers()
  const clients = createConnections({
    native: {
      async probeClients(_models, report, force) {
        batches++
        return scanClients(
          ['agy', 'codex'],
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
      probeOllama: async () => row('ollama', 'missing'),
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
    await trigger('unsupported')
    await status('installed')
    assert.equal((await settled()).issue, 'unknown')
    assert.equal(probes, 2)
    signed = false
    await trigger('logout')
    await status('login')
    assert.equal((await settled()).status, 'login')
    assert.equal(probes, 0)
    assert.deepEqual(errors, [])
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
