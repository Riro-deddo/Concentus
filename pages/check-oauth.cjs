// Real Chromium windows under /Concentus/, isolated from external services.
// The authorization screen, token service and model list use synthetic data.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { once } = require('node:events')
const { readFile, realpath } = require('node:fs/promises')
const { createServer } = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright-core')

const prefix = '/Concentus/'
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}
function staticServer(root) {
  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost')
      if (req.method !== 'GET' || !pathname.startsWith(prefix)) throw Error()
      const file = await realpath(
        path.resolve(root, decodeURIComponent(pathname.slice(prefix.length)) || 'index.html'),
      )
      const type = types[path.extname(file)]
      if (!file.startsWith(root + path.sep) || !type) throw Error()
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' })
      res.end(body)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
}

async function check(browser, home, locale) {
  const context = await browser.newContext({ locale, reducedMotion: 'reduce', serviceWorkers: 'block' })
  const issues = []
  const provider = 'https://openrouter.ai'
  const code = 'test-consent-once'
  const key = 'sk-or-test-only-in-tab-memory'
  const draft = 'Unsubmitted project plan'
  const calls = []
  const inputs = []
  const task = 'Summarize a short story.'
  const models = ['sample/one', 'sample/two']
  let approved = false
  let auth, verifier
  const locallyCleaned = []
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  context.on('page', (p) => p.on('pageerror', () => issues.push('Popup error')))
  context.on('console', (msg) => {
    if (msg.type() === 'error' || [key, code, verifier].some((s) => s && msg.text().includes(s)))
      issues.push('Unexpected console output')
  })
  page.on('pageerror', () => issues.push('Application error'))
  page.on('dialog', (dialog) => dialog.accept())
  await context.exposeBinding('reportCleanLocation', (_, info) => locallyCleaned.push(info))
  await context.addInitScript(() => {
    if (!location.search.includes('code=')) return
    const before = history.replaceState.bind(history)
    history.replaceState = (...args) => {
      const result = before(...args)
      void window.reportCleanLocation({
        href: location.href,
        storage: JSON.stringify([sessionStorage, localStorage]),
      })
      return result
    }
  })
  const cors = {
    'Access-Control-Allow-Origin': new URL(home).origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  }
  await context.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    try {
      // A successful callback closes immediately. Read same-origin request
      // headers synchronously so even a late favicon cannot race popup teardown.
      // For the provider, also inspect the full cookie and authorization headers.
      const headers = url.href.startsWith(home) ? req.headers() : await req.allHeaders()
      assert(!url.href.includes(key))
      assert(!headers.referer?.includes(code))
      assert(!(req.postData() || '').includes(draft))
      if (url.href.startsWith(home)) {
        assert.equal(req.method(), 'GET')
        assert(!headers.authorization)
        return route.continue()
      }
      assert.equal(url.origin, provider)
      assert(!headers.referer)
      assert(!headers.cookie)
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      calls.push(url.pathname)
      if (url.pathname === '/auth') {
        assert.equal(req.method(), 'GET')
        auth = url.searchParams
        assert.equal(auth.get('callback_url'), home)
        assert.equal(auth.get('code_challenge_method'), 'S256')
        assert.match(auth.get('state'), /^[\w-]{43}$/)
        assert.match(auth.get('code_challenge'), /^[\w-]{43}$/)
        assert(!auth.has('code_verifier'))
        assert(!headers.authorization)
        const callback = new URL(home)
        callback.searchParams.set('code', code)
        callback.searchParams.set('state', auth.get('state'))
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><script>if (!window.opener) location.replace(' +
            JSON.stringify(callback.href) +
            '); else console.error("opener");</script>',
        })
      }
      assert(!url.search)
      if (url.pathname === '/api/v1/auth/keys') {
        assert.equal(req.method(), 'POST')
        assert(!headers.authorization)
        const data = req.postDataJSON()
        verifier = data.code_verifier
        assert.match(verifier, /^[\w-]{43}$/)
        assert.equal(auth.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'))
        assert.equal(data.code, code)
        assert.equal(data.code_challenge_method, 'S256')
        return route.fulfill({ headers: cors, json: { key } })
      }
      if (url.pathname === '/api/v1/chat/completions') {
        assert(approved)
        assert.equal(req.method(), 'POST')
        assert.equal(headers.authorization, 'Bearer ' + key)
        const body = req.postDataJSON()
        assert(models.includes(body.model))
        assert.deepEqual(body, {
          model: body.model,
          stream: true,
          messages: [{ role: 'user', content: task }],
          max_tokens: 4096,
        })
        inputs.push(body.model)
        const answer = 'Result for ' + body.model
        const content = [
          { choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] },
          {
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 17, completion_tokens: 8, cost: 0.001 },
          },
        ]
        return route.fulfill({
          headers: cors,
          contentType: 'text/event-stream',
          body: content.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n',
        })
      }
      assert.equal(url.pathname, '/api/v1/models/user')
      assert.equal(req.method(), 'GET')
      assert.equal(headers.authorization, 'Bearer ' + key)
      return route.fulfill({
        headers: cors,
        json: { data: [{ id: 'sample/one', name: key }, { id: models[1], name: 'Sample 2' }, { id: key }] },
      })
    } catch {
      issues.push('Unexpected authorization request or credentials')
      return route.abort()
    }
  })
  const snapshot = () =>
    page.evaluate(() =>
      JSON.stringify([
        location.href,
        history.state,
        sessionStorage,
        localStorage,
        document.body.innerText,
        ...Array.from(document.querySelectorAll('input,textarea'), (el) => el.value),
      ]),
    )
  try {
    await page.goto(home + '?code=unmatched')
    await page.locator('#prompt').waitFor()
    assert.equal(page.url(), home)
    assert.deepEqual(calls, [])
    await page.fill('#prompt', draft)
    await page.locator('.connect-nav').click()
    const popup = context.waitForEvent('page', { timeout: 8000 })
    await page.locator('dialog.picker .oauth').click()
    const child = await popup
    const choice = page.locator('.choices [data-model="sample/one"]')
    await choice.waitFor()
    if (!child.isClosed()) await child.waitForEvent('close', { timeout: 5000 })
    assert.equal(await page.locator('.choices [data-model]').count(), 2)
    assert.deepEqual(calls, ['/auth', '/api/v1/auth/keys', '/api/v1/models/user'])
    assert.equal(locallyCleaned.length, 2)
    assert(locallyCleaned.every(({ href }) => href === home))
    const records = (await snapshot()) + JSON.stringify(locallyCleaned)
    for (const privateValue of [key, code, auth.get('state'), verifier])
      assert(!records.includes(privateValue))
    assert.equal(await page.inputValue('#prompt'), draft)
    await choice.click()
    await page.locator('.choices [data-model="sample/two"]').click()
    await page.locator('.apply-models').click()
    await page.locator('#prompt').fill(task)
    await page.locator('#start').click()
    await page.locator('dialog.approval .confirm-run').waitFor()
    assert.equal(await page.locator('.approval .recipients b').count(), 2)
    assert.equal(calls.length, 3)
    approved = true
    await page.locator('.confirm-run').click()
    await page.locator('.finished').waitFor()
    assert.deepEqual(inputs.sort(), models)
    const usage = await page.locator('.usage').innerText()
    assert.match(usage, /API 2\s*\/\s*2/)
    assert.match(usage, /34.*16 tokens/)
    assert.match(usage, /0\.00200/)
    for (const [index, model] of models.entries()) {
      assert((await page.locator('[data-step="' + index + '"]').innerText()).includes('Result for ' + model))
    }
    const complete = await snapshot()
    for (const privateValue of [key, code, auth.get('state'), verifier])
      assert(!complete.includes(privateValue))
    await page.locator('.connect-nav').click()
    await page.locator('.endpoint .disconnect').click()
    await page.locator('dialog.picker .oauth').waitFor()
    await page.reload({ waitUntil: 'networkidle' })
    assert.equal(page.url(), home)
    assert.equal(await page.inputValue('#prompt'), '')
    assert.equal(calls.length, 5)
    assert.deepEqual(issues, [])
    console.log(
      'PASS',
      locale,
      'isolated OAuth popup, S256, single callback, private URL cleanup, draft retained, approved two-model streaming comparison, usage, disconnected on reload',
    )
  } catch (error) {
    console.error(locale, issues, calls)
    throw error
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}

async function main() {
  const root = await realpath(path.resolve(process.argv[2] || 'dist/pages'))
  const server = staticServer(root)
  let browser
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const home = 'http://127.0.0.1:' + server.address().port + prefix
    browser = await chromium.launch({ channel: 'chrome' })
    for (const locale of ['zh-CN', 'en-US']) await check(browser, home, locale)
  } finally {
    server.close()
    server.closeAllConnections()
    await browser?.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
