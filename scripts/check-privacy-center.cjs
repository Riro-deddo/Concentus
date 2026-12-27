// Real local service, synthetic saved routes, no provider or GeoJS traffic.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const { once } = require('node:events')

async function permissions(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const { createConnections } = await import('../server/connections.mjs')
  const { createCatalog } = await import('../server/catalog.mjs')
  const zh = locale === 'zh-CN'
  const discovery = Promise.withResolvers(),
    started = Promise.withResolvers()
  const errors = []
  const library = createCatalog({
    file: null,
    localIcons: () => true,
    iconCache: { status: () => ({}), cancel() {}, images: () => [] },
    fetchImpl: async (_url, { signal }) => {
      started.resolve(signal)
      await once(signal, 'abort')
      throw signal.reason
    },
  })
  const clients = createConnections({
    native: { discover: () => discovery.promise },
    discoverAccounts: library.discoverAccounts,
    fetchImpl: () => errors.push('unexpected request'),
  })
  const app = createApp(clients, library)
  const page = await browser.newPage({
    locale,
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await library.action({ action: 'settings', auto: false, accounts: false, icons: true })
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await page.goto(origin)
    const l = (s) => page.locator(s)
    await l('aside .bottom > button').click()
    await l('button.privacy-setting').click()
    const panel = l('.network-pause')
    await panel
      .locator('[data-permission=icons]')
      .filter({ hasText: zh ? /代理限制/ : /proxy policy/ })
      .waitFor()
    assert.equal(await panel.locator('[data-permission]').count(), 3)
    assert.match(await panel.locator('strong').innerText(), zh ? /未生效/ : /inactive/)
    assert.equal(await l('.service .on').count(), 0)
    await library.action({ action: 'settings', auto: false, accounts: true, icons: true })
    await clients.activity.run('list', 'codex', 'client', 'background', async () => [])
    await clients.activity.run(
      'list',
      'codex',
      'client',
      'background',
      async () => new Response('', { status: 503 }),
    )
    clients.activity.queue('list', 'codex', 'client', 'manual').cancel()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const accounts = panel.locator('[data-permission=accounts]')
    await accounts.filter({ hasText: zh ? /首次扫描中/ : /First scan pending/ }).waitFor()
    assert.doesNotMatch(await accounts.innerText(), /无可同步账号|No eligible accounts/)
    assert.match(await accounts.innerText(), zh ? /最近发起方 · 后台/ : /Last activity · Background/)
    await accounts.locator('[data-sync-receipt] summary').click()
    const receipt = await accounts.locator('[data-sync-receipt]').innerText()
    assert.match(receipt, zh ? /最近入队 · 用户操作/ : /Last queued · User action/)
    assert.match(receipt, zh ? /最近结束 · 后台 · 失败/ : /Last finished · Background · Failed/)
    assert.match(receipt, zh ? /启动前取消 1/ : /Canceled before start 1/)
    assert.match(receipt, zh ? /请求正常结束 1/ : /Requests completed 1/)
    assert.match(receipt, zh ? /失败 1/ : /Failed 1/)
    await l('.pause-all').click()
    await panel
      .locator('strong')
      .filter({ hasText: zh ? /已暂停/ : /paused/ })
      .waitFor()
    assert.equal(library.networkSummary().icons, false)
    discovery.resolve([])
    await l('.service .on').waitFor({ state: 'attached' })
    const run = library.action({ action: 'refresh' })
    const stopped = assert.rejects(run, /本次目录同步已停止/)
    const signal = await started.promise
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await panel
      .locator('[data-permission=auto]')
      .filter({ hasText: zh ? /用户操作/ : /User action/ })
      .waitFor()
    assert.match(await panel.locator('strong').innerText(), zh ? /已暂停/ : /paused/)
    await page.setViewportSize({ width: 320, height: 720 })
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await l('.stop-sync').click()
    await stopped
    assert.ok(signal.aborted)
    await l('.stop-sync').waitFor({ state: 'detached' })
    await panel
      .locator('[data-permission=auto]')
      .filter({ hasText: zh ? /已结束 1/ : /Ended 1/ })
      .filter({ hasText: zh ? /最近发起方 · 用户操作/ : /Last activity · User action/ })
      .waitFor()
    assert.equal(library.networkSummary().auto, false)
    await l('.explain-network').click()
    assert.match(await l('.network-activity').innerText(), /Open WebUI/)
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      locale,
      'early pause, effective permissions, manual sync cancellation and scope notes',
    )
  } finally {
    discovery.resolve([])
    library.close()
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await clients.clear()
  }
}

async function verify(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const { createConnections } = await import('../server/connections.mjs')
  const { createCatalog } = await import('../server/catalog.mjs')
  const zh = locale === 'zh-CN'
  const calls = [],
    unexpected = [],
    posts = []
  const stop = () => {
    unexpected.push('network')
    throw Error('Unexpected external traffic')
  }
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: stop,
    transport: stop,
    testTransport: stop,
    locationTransport: async (proxy, signal) => {
      calls.push(proxy.host)
      assert.ok(!signal.aborted)
      if (proxy.host === 'moonshot.invalid')
        return Response.json({ error: 'fixture-upstream' }, { status: 429 })
      return Response.json({
        ip: '203.0.113.17',
        country_code: 'GB',
        country: 'United Kingdom',
        region: 'England',
        city: 'London',
        bogus: 'fixture-upstream',
      })
    },
  })
  const library = createCatalog({ file: null, fetchImpl: stop })
  const app = createApp(clients, library)
  const context = await browser.newContext({
    locale,
    viewport: { width: zh ? 1280 : 390, height: 800 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => unexpected.push(e.message))
  page.on('console', (m) => {
    if (/fixture-|203\.0\.113/.test(m.text())) unexpected.push('console')
  })
  try {
    for (const id of ['deepseek', 'moonshot']) {
      await clients.configureApi(id, {
        action: 'save',
        revision: clients.apiSettings(id).settings.revision,
        settings: {
          enabled: true,
          type: 'https',
          host: id + '.invalid',
          port: 8443,
          auth: true,
          autoRefresh: false,
          username: 'fixture-login',
          password: 'fixture-credential',
        },
      })
    }
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (route) => {
      const req = route.request()
      if (!req.url().startsWith(origin)) {
        unexpected.push('browser')
        return route.abort()
      }
      if (req.method() === 'POST') posts.push(req.postData())
      return route.continue()
    })
    if (!zh) await page.addInitScript(() => localStorage.setItem('concentus:theme', 'dark'))
    await page.goto(origin)
    const l = (s) => page.locator(s)
    const open = async () => {
      await l('aside .bottom > button').click()
      await l('button.privacy-setting').click()
      await l('.privacy-center').waitFor()
    }
    const fits = async () =>
      assert.ok(
        await page.evaluate(() =>
          [document.documentElement, document.querySelector('dialog[open]')].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
        ),
      )
    await l('.service .on').waitFor({ state: 'attached' })
    if (!zh) await page.setViewportSize({ width: 1200, height: 800 })
    await open()
    await l('[data-permission=accounts]')
      .filter({ hasText: zh ? /无可同步账号/ : /No eligible accounts/ })
      .waitFor()
    const select = l('.privacy-center select')
    await select.selectOption('deepseek')
    const scanner = l('.privacy-center textarea')
    const log = 'x'.repeat(11987) + '中文 🌏\nEurope/London'
    await scanner.fill(log)
    assert.equal(await scanner.inputValue(), log)
    assert.match(await l('.privacy-findings small').innerText(), zh ? /时区/ : /Time zone/)
    assert.ok((await l('.scan-complete').innerText()).includes(log.length + ' / ' + log.length))
    await scanner.fill('y'.repeat(1024 * 1024 + 1))
    assert.match(await l('.privacy-findings small').innerText(), zh ? /未检查/ : /Nothing was checked/)
    assert.equal(await l('.scan-complete').count(), 0)
    assert.match(await l('.scan-incomplete').innerText(), /0 \/ 1048577/)
    await l('.privacy-findings button').click()
    assert.equal(await scanner.inputValue(), '')
    await l('.privacy-center textarea').fill(
      'fixture-local 2026-12-26T10:00:00+08:00 192.168.0.1 /Users/dev/test',
    )
    const labels = await l('.privacy-findings small').innerText()
    for (const re of zh ? [/时区/, /局域网/, /路径/] : [/Time zone/, /network address/, /path/i])
      assert.match(labels, re)
    assert.doesNotMatch(labels, /fixture|192\.168|Users/)
    assert.deepEqual(calls, [])
    await l('.exit-location > button').click()
    await l('.exit-result strong')
      .filter({ hasText: /London/ })
      .waitFor()
    assert.deepEqual(calls, ['deepseek.invalid'])
    assert.doesNotMatch(await l('.privacy-center').innerText(), /203\.0\.113|fixture-upstream|\.invalid/)
    await l('.exit-result button').click()
    assert.equal(await l('.exit-result code').innerText(), '203.0.113.17')
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 780 })
      await fits()
      if (process.env.CONCENTUS_PRIVACY_SHOTS)
        await l('dialog[open]').screenshot({
          path: require('node:path').join(process.env.CONCENTUS_PRIVACY_SHOTS, locale + '-' + width + '.png'),
        })
    }
    await select.selectOption('moonshot')
    assert.equal(await l('.exit-result').count(), 0)
    await l('.exit-location > button').click()
    await l('.exit-location [role=alert]')
      .filter({ hasText: zh ? /频繁/ : /Too many/ })
      .waitFor()
    assert.doesNotMatch(await l('.privacy-center').innerText(), /London|fixture-upstream/)
    await l('.network-overview summary').click()
    const routes = l('.network-overview li')
    assert.equal(await routes.count(), 20)
    assert.equal(await routes.filter({ hasText: zh ? /自定义代理/ : /Custom proxy/ }).count(), 2)
    await fits()
    await l('.network-pause button').click()
    await l('.network-pause [role=status]')
      .filter({ hasText: zh ? /已暂停/ : /paused/ })
      .waitFor()
    assert.equal(library.snapshot().accounts, false)
    assert.equal(library.snapshot().auto, false)
    assert.doesNotMatch(await l('.network-overview').innerText(), /fixture|\.invalid|203\.0\.113/)
    const activity = l('.network-activity')
    await activity
      .locator('summary')
      .filter({ hasText: zh ? /已发起 2/ : /Started 2/ })
      .click()
    assert.match(await activity.innerText(), /GeoJS/)
    assert.doesNotMatch(await activity.innerText(), /fixture|\.invalid|203\.0\.113|London/)
    await fits()
    // A second tab changes permissions and an API route. The foreground
    // window must re-read clients, including configuration-only changes.
    const second = await page.context().newPage()
    try {
      await second.route('**/*', (route) =>
        route.request().url().startsWith(origin) ? route.continue() : route.abort(),
      )
      await second.goto(origin)
      await second.locator('.service .on').waitFor({ state: 'attached' })
      await page.bringToFront()
      let refreshed = false
      page.on('response', (r) => {
        if (r.url() === origin + 'api/clients' && r.status() === 200) refreshed = true
      })
      const statuses = await second.evaluate(async () => {
        const headers = { 'X-Local-Client': '1', 'Content-Type': 'application/json' }
        const path = '/api/network/moonshot'
        const { settings } = await (await fetch(path, { headers })).json()
        const post = async (url, body) =>
          (await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })).status
        return [
          await post(path, { action: 'pause', revision: settings.revision }),
          await post('/api/catalog', { action: 'settings', accounts: true }),
        ]
      })
      assert.deepEqual(statuses, [200, 200])
      await routes
        .filter({ hasText: zh ? /已停止/ : /Blocked/ })
        .first()
        .waitFor()
      assert.equal(refreshed, true)
    } finally {
      await second.close()
    }
    await l('.network-pause [role=status]')
      .filter({ hasText: zh ? /已开启/ : /enabled/ })
      .waitFor()
    await l('[data-permission=accounts]')
      .filter({ hasText: zh ? /无可同步账号/ : /No eligible accounts/ })
      .waitFor()
    await l('.network-pause button').click()
    await l('.network-pause [role=status]')
      .filter({ hasText: zh ? /已暂停/ : /paused/ })
      .waitFor()
    await page.keyboard.press('Escape')
    await l('.privacy-center').waitFor({ state: 'detached' })
    await page.route('**/api/network-activity', (route) =>
      route.fulfill({ status: 503, json: { error: 'Unknown' } }),
    )
    await open()
    await l('.network-pause [role=alert]')
      .filter({ hasText: zh ? /无法核对/ : /Cannot verify/ })
      .waitFor()
    assert.equal(await l('.network-pause button').count(), 1)
    await page.unroute('**/api/network-activity')
    await l('.network-pause [role=status]')
      .filter({ hasText: zh ? /已暂停/ : /paused/ })
      .waitFor()
    assert.equal(await l('.network-pause button').count(), 0)
    assert.equal(await l('.privacy-center textarea').inputValue(), '')
    assert.equal(await l('.exit-result').count(), 0)
    await page.keyboard.press('Escape')
    await l('.privacy-center').waitFor({ state: 'detached' })
    await l('aside nav button:nth-child(4)').click()
    await l('.connect-tabs button').filter({ hasText: /^API$/ }).click()
    await l('.provider-grid article')
      .filter({ has: l('.logo.deepseek') })
      .locator('.api-advanced')
      .click()
    await l('.api-settings .exit-location > button').click()
    await l('.api-settings .exit-result strong')
      .filter({ hasText: /London/ })
      .waitFor()
    await l('.api-host input').first().fill('edited.invalid')
    assert.equal(await l('.exit-location').count(), 0)
    assert.deepEqual(calls, ['deepseek.invalid', 'moonshot.invalid', 'deepseek.invalid'])
    const locations = posts.map((body) => JSON.parse(body)).filter((body) => body?.action === 'location')
    assert.deepEqual(
      posts.map((body) => JSON.parse(body)).filter((body) => body?.action === 'settings'),
      Array(2).fill({ action: 'settings', auto: false, accounts: false, icons: false }),
    )
    assert.equal(locations.length, 3)
    for (const body of locations) assert.deepEqual(Object.keys(body).sort(), ['action', 'revision'])
    assert.doesNotMatch(JSON.stringify(posts), /fixture-|203\.0\.113|London/)
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
      /fixture-|203\.0\.113|London/,
    )
    assert.deepEqual(unexpected, [])
    console.log(
      'PASS',
      locale,
      'privacy center, local scan, saved exit, masking, stale results, throttling, no automatic lookup, redacted activity, cross-window refresh and pause recovery',
    )
  } finally {
    await context.close()
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
    clients.clear()
    library.close()
  }
}
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) {
      await permissions(browser, locale)
      await verify(browser, locale)
    }
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
