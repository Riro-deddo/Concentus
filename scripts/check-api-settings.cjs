// Real service and browser. Only API and CONNECT traffic are replaced with local fixtures.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { readFile } = require('node:fs/promises')
const { chromium } = require('playwright-core')
const cloud = require('../shared/cloud.json')

async function check(browser, locale) {
  const { createApp } = await import('../server/http.mjs')
  const { createConnections } = await import('../server/connections.mjs')
  const { createCatalog } = await import('../server/catalog.mjs')
  const t = (zh, en) => (locale === 'zh-CN' ? zh : en)
  const errors = [],
    calls = [],
    probes = [],
    networkPosts = []
  const secret = 'private-test-key',
    user = 'private-user',
    pass = 'private-pass',
    host = 'private-proxy.example'
  const marker = /private-(?:user|pass|test-key|proxy|response)/
  const noExternal = async () => {
    errors.push('Unexpected external request')
    throw Error('No external calls')
  }
  const release = Promise.withResolvers()
  const querying = Promise.withResolvers()
  let scenario = 'models'
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: noExternal,
    testTransport: async (proxy, _signal, id) => {
      probes.push({ proxy, id })
      if (proxy?.host === 'invalid-proxy.example')
        throw Object.assign(Error('private-response'), { code: 'PROXY_AUTH' })
    },
    transport: async (url, init, proxy, _fetchImpl, id) => {
      calls.push({ url, init, proxy, id })
      if (scenario === 'pause') {
        querying.resolve()
        await release.promise
      }
      if (scenario === 'limited')
        return new Response('private-response', { status: 429, headers: { 'retry-after': '90' } })
      return Response.json({ data: [{ id: 'text-a' }, { id: 'text-b' }] })
    },
  })
  const app = createApp(clients, createCatalog({ file: null, fetchImpl: noExternal }))
  const page = await browser.newPage({
    locale,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    viewport: { width: 1270, height: 900 },
  })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (marker.test(m.text())) errors.push('Private marker in console')
  })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (route) => {
      const r = route.request()
      if (!r.url().startsWith(origin)) {
        errors.push('Unexpected browser destination')
        return route.abort()
      }
      if (r.method() === 'POST' && r.url().includes('/api/network/')) networkPosts.push(r.postData())
      return route.continue()
    })
    if (locale === 'en-US') await page.addInitScript(() => localStorage.setItem('concentus:theme', 'dark'))
    await page.goto(origin)
    await page.locator('.service .on').waitFor({ state: 'attached' })
    await page.locator('aside nav button:nth-child(4)').click()
    await page.locator('.connect-tabs button').filter({ hasText: /^API$/ }).click()
    const row = (id) => page.locator('.provider-grid article').filter({ has: page.locator('.logo.' + id) })
    const panel = page.locator('.api-settings')
    const proxy = panel.getByRole('switch', { name: t('使用自定义代理', 'Use custom proxy') })
    const auth = panel.getByRole('switch', { name: t('代理身份验证', 'Proxy authentication') })
    const field = (zh, en) => panel.getByLabel(t(zh, en), { exact: true })
    const action = (zh, en) => panel.getByRole('button', { name: t(zh, en), exact: true })
    const hostInput = field('主机名或 IP 地址', 'Hostname or IP')
    const port = field('端口', 'Port')
    const username = field('代理用户名', 'Proxy username')
    const password = field('代理密码', 'Proxy password')
    const query = action('查询模型', 'List models')
    const test = action('测试连接', 'Test connection')
    const save = action('保存', 'Save')
    const pause = action('暂停连接', 'Pause')
    const resume = action('恢复连接', 'Resume')
    const close = async () => {
      await action('关闭', 'Close').click()
      await panel.waitFor({ state: 'detached' })
    }
    const open = async (id) => {
      await row(id).locator('.api-advanced').click()
      await proxy.waitFor()
      assert.ok(
        (await panel.locator('.api-current').innerText()).includes(new URL(cloud[id].endpoint).hostname),
      )
    }
    const fits = async (width, height, step) => {
      await page.setViewportSize({ width, height })
      assert.ok(
        await panel.evaluate((form) =>
          [form, form.closest('dialog'), document.documentElement].every(
            (n) => n.scrollWidth <= n.clientWidth + 1,
          ),
        ),
        step + ' horizontal overflow',
      )
    }
    await row('anthropic').waitFor()
    assert.equal(await page.locator('.provider-grid .api-advanced').count(), Object.keys(cloud).length)
    // Key entry is never serialized in a test or a settings request, even with the nested dialog open.
    await row('anthropic')
      .getByRole('button', { name: t('配置密钥', 'Set up key') })
      .click()
    const key = page.locator('input[name=apiKey]')
    await key.fill(secret)
    await page.locator('dialog[open] .api-advanced').click()
    await proxy.waitFor()
    assert.equal(await panel.locator('[role=switch][aria-checked=true]').count(), 0)
    assert.equal(await hostInput.count(), 0)
    assert.ok(await query.isDisabled())
    await test.click()
    await panel.getByRole('status').waitFor()
    assert.deepEqual(probes, [{ id: 'anthropic', proxy: null }])
    await close()
    assert.equal(await key.inputValue(), secret)
    await page.getByRole('button', { name: t('保存密钥', 'Save key'), exact: true }).click()
    await key.waitFor({ state: 'detached' })
    // Sharing a credential requires a visible, named recipient and a fresh entry.
    await row('deepseek')
      .getByRole('button', { name: t('配置密钥', 'Set up key') })
      .click()
    const saveKey = page.getByRole('button', { name: t('保存密钥', 'Save key'), exact: true })
    await key.fill(secret)
    await saveKey.click()
    const consent = page.locator('.key-confirm')
    await consent.waitFor()
    assert.match(await consent.innerText(), /DeepSeek/i)
    assert.equal(await key.inputValue(), '')
    assert.doesNotMatch(await page.locator('dialog[open]').innerText(), marker)
    await key.fill(secret)
    await saveKey.click()
    assert.equal(await consent.isVisible(), true)
    await consent.getByRole('checkbox').check()
    await saveKey.click()
    await key.waitFor({ state: 'detached' })
    await open('anthropic')
    assert.ok(await query.isEnabled())
    assert.equal(calls.length, 0)
    await fits(360, 640, 'collapsed')
    await proxy.click()
    assert.equal(await auth.count(), 0)
    await hostInput.fill('https://bad.example/path')
    await save.click()
    await panel.getByRole('alert').filter({ hasText: /IP/ }).waitFor()
    await hostInput.fill('invalid-proxy.example')
    await port.fill('120000')
    await save.click()
    await panel.getByRole('alert').filter({ hasText: /65535/ }).waitFor()
    await port.fill('9443')
    await field('类型', 'Type').selectOption('https')
    await auth.click()
    await save.click()
    await panel
      .getByRole('alert')
      .filter({ hasText: t(/用户名/, /username/) })
      .waitFor()
    await username.fill(user)
    await password.fill(pass)
    await test.click()
    await panel.getByRole('alert').filter({ hasText: /407/ }).waitFor()
    assert.equal(clients.apiSettings('anthropic').settings.enabled, false)
    assert.ok(await query.isDisabled())
    await hostInput.fill(host)
    assert.equal(await username.inputValue(), '')
    assert.equal(await password.inputValue(), '')
    await panel.getByRole('switch', { name: t('自动刷新模型列表', 'Auto-refresh model list') }).click()
    await panel.getByRole('switch', { name: t('额外调用次数限制', 'Limit calls per task') }).click()
    await panel.getByRole('switch', { name: t('限制单次输出', 'Limit output per call') }).click()
    await field('每个任务最多调用次数', 'Calls per task').fill('4')
    await field('每次最多输出 Token', 'Output tokens per call').fill('768')
    await fits(360, 640, 'expanded')
    await fits(1270, 900, 'desktop')
    await username.fill(user)
    await password.fill(pass)
    await test.click()
    await panel.getByRole('status').waitFor()
    assert.equal(clients.apiSettings('anthropic').settings.enabled, false)
    await save.click()
    await panel
      .getByRole('status')
      .filter({ hasText: t('保存在本机', 'saved locally') })
      .waitFor()
    const saved = clients.apiSettings('anthropic').settings
    assert.ok(saved.enabled && saved.auth && saved.hasCredentials && saved.autoRefresh)
    assert.equal(saved.maxCalls, 4)
    assert.equal(saved.maxOutput, 768)
    assert.equal(await password.inputValue(), '')
    assert.equal(calls.length, 0)
    assert.equal(probes.length, 3)
    await query.click()
    await panel.getByRole('status').filter({ hasText: /2/ }).waitFor()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].id, 'anthropic')
    assert.deepEqual(calls[0].proxy, {
      host,
      type: 'https',
      port: 9443,
      auth: true,
      username: user,
      password: pass,
    })
    assert.equal(calls[0].init.headers['x-api-key'], secret)
    assert.doesNotMatch(JSON.stringify(calls[0].init.headers), /private-user|private-pass/)
    assert.ok(networkPosts.every((body) => !body.includes(secret)))
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, window.concentusScanTrace()])),
      marker,
    )
    await close()
    await open('qwen')
    assert.equal(await query.count(), 0)
    assert.equal(await proxy.getAttribute('aria-checked'), 'false')
    await close()
    await open('openrouter')
    assert.equal(await query.count(), 1)
    assert.equal(await proxy.getAttribute('aria-checked'), 'false')
    await close()
    await open('anthropic')
    assert.equal(await hostInput.inputValue(), host)
    assert.equal(await username.inputValue(), '')
    await pause.click()
    await resume.waitFor()
    assert.ok(await query.isDisabled())
    await resume.click()
    await pause.waitFor()
    scenario = 'pause'
    await query.click()
    await panel.getByRole('button', { name: t('查询中…', 'Loading…') }).waitFor()
    await Promise.race([
      querying.promise,
      new Promise((_, reject) => setTimeout(() => reject(Error('No model list request')), 5000).unref()),
    ])
    await pause.click()
    await resume.waitFor()
    release.resolve()
    assert.ok(clients.apiSettings('anthropic').settings.paused)
    assert.equal(calls.length, 2)
    assert.ok(calls[1].init.signal.aborted)
    await resume.click()
    await pause.waitFor()
    scenario = 'limited'
    await query.click()
    await panel.getByRole('timer').waitFor()
    assert.ok(await query.isDisabled())
    assert.doesNotMatch(await panel.innerText(), /private-response/)
    const retryAt = clients.apiSettings('anthropic').settings.retryAt
    await port.fill('0')
    await proxy.click()
    assert.ok(await test.isDisabled())
    assert.ok(
      await panel
        .getByRole('switch', { name: t('自动刷新模型列表', 'Auto-refresh model list') })
        .isDisabled(),
    )
    await save.click()
    await panel
      .getByRole('status')
      .filter({ hasText: t('保存在本机', 'saved locally') })
      .waitFor()
    const disabled = clients.apiSettings('anthropic').settings
    assert.ok(!disabled.enabled && !disabled.hasCredentials && !disabled.autoRefresh)
    assert.ok(await test.isEnabled())
    assert.equal(disabled.host, host)
    assert.equal(disabled.retryAt, retryAt)
    await action('清除代理', 'Clear proxy').click()
    await action('确认清除', 'Confirm clear').click()
    await panel
      .getByRole('status')
      .filter({ hasText: t('已清除', 'Proxy cleared') })
      .waitFor()
    const cleared = clients.apiSettings('anthropic')
    assert.equal(cleared.settings.host, '')
    assert.equal(cleared.settings.maxCalls, 4)
    assert.equal(cleared.settings.maxOutput, 768)
    assert.equal(cleared.settings.retryAt, retryAt)
    assert.equal(cleared.client.status, 'configured')
    await close()
    assert.equal(
      await row('anthropic')
        .getByRole('button', { name: t('选用', 'Use'), exact: true })
        .count(),
      0,
    )
    await page.locator('aside .bottom > button').click()
    await page.locator('button.health-setting').click()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.health-export').click(),
    ])
    assert.doesNotMatch(await readFile(await download.path(), 'utf8'), marker)
    assert.equal(calls.length, 3)
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      locale,
      'API settings, draft isolation, scoped queries, pause, cooldown, limits and private diagnostics',
    )
  } finally {
    release.resolve()
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
    await clients.clear()
  }
}

async function verifyRun(browser) {
  const { createConnections } = await import('../server/connections.mjs')
  const { createApp } = await import('../server/http.mjs')
  const sent = []
  const clients = createConnections({
    native: { discover: async () => [] },
    transport: async (url, init, proxy, _direct, provider) => {
      const body = JSON.parse(init.body)
      assert.equal(proxy.host, provider + '.example')
      assert.equal(body.max_tokens, 512)
      assert.equal(init.method, 'POST')
      assert.doesNotMatch(init.body, /proxy-password|private-key-marker|apiApproval|\.example/)
      sent.push({ provider, body })
      if (sent.length === 2) {
        return new Response(
          'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Partial review' } }] }) + '\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        )
      }
      return Response.json({
        choices: [
          {
            message: { content: sent.length === 1 ? 'First reply marker' : '{"status":"recovered"}' },
            finish_reason: 'stop',
          },
        ],
      })
    },
    fetchImpl: async () => assert.fail('Unexpected direct traffic'),
  })
  for (const id of ['deepseek', 'moonshot']) {
    await clients.connect({ provider: id, apiKey: 'private-key-marker-' + id, model: 'test-' + id })
    await clients.configureApi(id, {
      action: 'save',
      revision: clients.apiSettings(id).settings.revision,
      settings: {
        enabled: true,
        type: 'http',
        host: id + '.example',
        port: 8080,
        auth: false,
        autoRefresh: false,
        maxCalls: 2,
        maxOutput: 512,
      },
    })
  }
  const app = createApp(clients)
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(6500)
  const l = (s) => page.locator(s)
  const b = (name) => page.getByRole('button', { name, exact: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await page.goto(origin)
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.mode-switch button').filter({ hasText: '自动' }).click()
    await l('.composer textarea').fill('请返回合法 JSON，字段为 status。')
    await l('.send-task').click()
    const consent = page.getByRole('checkbox', { name: /允许以下模型复核一次/ })
    await consent.check()
    assert.equal(await l('dialog .api-summary > div').count(), 2)
    assert.match(await l('dialog .api-summary').innerText(), /自定义代理/)
    assert.equal(sent.length, 0)
    await b('确认执行').click()
    await b('仅重试复核').waitFor()
    assert.equal(sent.length, 2)
    assert.notEqual(sent[0].provider, sent[1].provider)
    assert.match(await l('.chat-latest').innerText(), /Partial review/)
    await page.reload()
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.history-entry > button:first-child').first().click()
    await b('仅重试复核').click()
    assert.equal(sent.length, 2)
    assert.match(await l('dialog .api-summary').innerText(), /剩余 1 次/)
    await b('确认重试').click()
    await l('.turn-response').filter({ hasText: 'recovered' }).first().waitFor()
    assert.equal(sent.length, 3)
    assert.equal(sent[1].provider, sent[2].provider)
    assert.deepEqual(sent[1].body, sent[2].body)
    assert.doesNotMatch(JSON.stringify(sent[2].body), /First reply marker|Partial review/)
    assert.deepEqual(errors, [])
    console.log(
      'PASS cross-provider review, separate proxies, partial stream, saved counters and retry of the reviewer alone',
    )
  } finally {
    await page.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    await verifyRun(browser)
    for (const locale of ['zh-CN', 'en-US']) await check(browser, locale)
  } finally {
    await browser.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
