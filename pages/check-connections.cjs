// Browser regression for optional gateway persistence. All API calls terminate
// in this process, even when loading static assets from the published site.
const assert = require('node:assert/strict')
const path = require('node:path')
const { realpath } = require('node:fs/promises')
const { chromium } = require('playwright-core')

const published = 'https://riro-deddo.github.io/Concentus/'
const live = process.argv[2] === published
const home = live ? published : 'http://127.0.0.1:43135/Concentus/'
const endpoint = 'https://gateway.example/v1'
const token = 'SyntheticGatewayTokenOnlyForBrowserTests1234'
const models = ['deepseek/first', 'deepseek/second', 'doubao/ep-example', 'kimi/third']
const chosen = [models[3], models[0], models[2]]
const catalogURL = endpoint + '/models'
const chatURL = endpoint + '/chat/completions'
const task = 'Write a short invitation for our neighborhood event.'
const draft = 'Our book club meets in the garden.'
const progress = 'Venue selected'
const next = 'Mention the start time'
const handoff = '<concentus-handoff>' + JSON.stringify({ progress, next }) + '</concentus-handoff>'
const ending = 'Join us at noon.'
const consoles = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  doubao: 'https://ark.volcengine.com/region:cn-beijing/apiKey',
  kimi: 'https://platform.kimi.com/console/api-keys',
}
const headers = {
  'Access-Control-Allow-Origin': new URL(home).origin,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
}

function streamedAnswer(text, outputTokens) {
  const cut = Math.floor(text.length / 2)
  const frames = [
    { choices: [{ delta: { content: text.slice(0, cut) }, finish_reason: null }] },
    { choices: [{ delta: { content: text.slice(cut) }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: outputTokens } },
  ]
  return {
    headers,
    contentType: 'text/event-stream',
    body: frames.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n',
  }
}

// Read only our test profile's own records, without opening or decrypting the payload.
async function storageMatches({ count, secret }) {
  const name = 'concentus:pages:gateways:v1:' + location.origin + location.pathname
  const text = [
    location.href,
    document.body.innerHTML,
    JSON.stringify(localStorage),
    JSON.stringify(sessionStorage),
  ]
  if (text.some((s) => s.includes(secret))) throw Error('Plaintext token in page or web storage')
  if (!(await indexedDB.databases()).some((db) => db.name === name)) return count === 0
  const rows = await new Promise((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const read = db.transaction('gateways').objectStore('gateways').getAll()
      read.onsuccess = () => resolve(read.result)
      read.onerror = () => reject(read.error)
      db.close()
    }
  })
  for (const row of rows) {
    if (
      row.deviceKey?.extractable !== false ||
      !(row.data instanceof ArrayBuffer) ||
      !row.data.byteLength ||
      JSON.stringify(row).includes(secret) ||
      new TextDecoder().decode(row.data).includes(secret)
    )
      throw Error('Invalid saved gateway record')
  }
  return rows.length === count
}

async function check(browser, root, locale, viewport) {
  const context = await browser.newContext({
    locale,
    viewport,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(live ? 20000 : 8000)
  const l = (selector) => page.locator(selector)
  const stored = (count) => page.waitForFunction(storageMatches, { count, secret: token })
  const issues = []
  const calls = []
  let phase = 'load'
  let catalog = 0
  let reply = 'ok'
  async function connect(guide, remember = true) {
    await l('.pick-model').click()
    await l('[data-domestic]').click()
    if (guide) {
      for (const [id, url] of Object.entries(consoles)) {
        const button = l('.provider-guide [data-provider="' + id + '"]')
        await button.click()
        assert.equal(await button.getAttribute('aria-pressed'), 'true')
        const link = l('.provider-guide a[data-console]')
        assert.equal(await link.getAttribute('href'), url)
        assert.equal(await link.getAttribute('target'), '_blank')
        assert.match(await link.getAttribute('rel'), /noreferrer/)
        assert((await l('.provider-guide code').allTextContents()).includes(id.toUpperCase() + '_API_KEY'))
        assert(await l('.picker').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      }
    }
    assert.equal(await l('[name=remember]').isChecked(), false)
    await l('[name=url]').fill(endpoint)
    await l('[name=key]').fill(token)
    if (remember) await l('[name=remember]').check()
    const before = catalog
    await l('.picker button[type=submit]').click()
    await l('[data-model]').first().waitFor()
    assert.equal(catalog, before + 1)
    await stored(remember ? 1 : 0)
  }
  async function selected() {
    await l('[data-mode=team][aria-pressed=true]').waitFor()
    await l('[data-site$=":' + chosen.at(-1) + '"][aria-pressed=true]').waitFor()
    const ids = await l('[data-site][aria-pressed=true]').evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.site.split(':').at(-1)),
    )
    assert.deepEqual(ids, chosen)
    assert.equal(await l('.lead').inputValue(), '1')
    assert.equal(await l('.reviewer').inputValue(), '2')
    assert.equal(await l('[name=maxCalls]').inputValue(), '12')
    assert.equal(await l('[name=maxTokens]').inputValue(), '8192')
    assert.equal(await l('.limits .budget-row select').inputValue(), '1024')
    assert.equal(await l('#prompt').inputValue(), '')
    assert.equal(await l('.initial-note').inputValue(), '')
    assert.equal(await l('.entry').count(), 0)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.waitForFunction(() => {
      const setup = JSON.parse(localStorage.getItem('concentus.setup.v1:' + location.pathname))
      return setup?.maxTokens === 8192 && setup.keys?.length === 3
    })
    assert(
      await page.evaluate(
        (values) => {
          const text = JSON.stringify([localStorage, sessionStorage])
          return values.every((value) => !text.includes(value))
        },
        [endpoint, ...models],
      ),
    )
    await stored(1)
  }
  async function verifyRemoved() {
    await stored(0)
    const before = catalog
    await page.reload()
    await l('.pick-model').click()
    await l('[data-domestic]').waitFor()
    assert.equal(await l('.disconnect, .retry-saved').count(), 0)
    assert.equal(await l('[data-site^="api:"][aria-pressed=true]').count(), 0)
    await stored(0)
    assert.equal(catalog, before)
    await page.keyboard.press('Escape')
    await l('.picker').waitFor({ state: 'hidden' })
  }
  async function approveRelay(expected, action) {
    await l('[data-mode=relay][aria-pressed=true]').waitFor()
    await l('#prompt').fill(task)
    await l('#start:enabled').click()
    await l('.approval[open]').waitFor()
    assert.deepEqual(
      await l('.recipients small').allTextContents(),
      chosen.map(() => endpoint),
    )
    assert.equal(calls.length, expected)
    reply = action
    await l('.confirm-run').click()
  }
  try {
    context.on('page', () => issues.push('Unexpected tab'))
    page.on('pageerror', () => issues.push('Page error'))
    page.on('console', (m) => {
      if (m.text().includes(token)) issues.push('Token in console')
      if (
        m.type() === 'error' &&
        !([catalogURL, chatURL].includes(m.location().url) && m.text().startsWith('Failed to load resource'))
      )
        issues.push('Unexpected console error')
    })
    await context.routeWebSocket('**/*', (socket) => {
      issues.push('Unexpected socket')
      return socket.close()
    })
    await context.route('**/*', async (route) => {
      const req = route.request()
      if (
        req.url().startsWith(home) &&
        req.method() === 'GET' &&
        ['document', 'script', 'stylesheet', 'image', 'font', 'other'].includes(req.resourceType()) &&
        !req.url().includes(token) &&
        !req.headers().authorization
      ) {
        if (live) return route.continue()
        const name = new URL(req.url()).pathname.slice('/Concentus/'.length) || 'index.html'
        const file = await realpath(path.resolve(root, name)).catch(() => null)
        if (file?.startsWith(root + path.sep)) return route.fulfill({ path: file })
      }
      if ([catalogURL, chatURL].includes(req.url())) {
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
        const h = await req.allHeaders()
        if (h.authorization !== 'Bearer ' + token || h.cookie || h.referer)
          issues.push('Unexpected gateway headers')
        if (req.url() === catalogURL && req.method() === 'GET') {
          catalog++
          if (reply === 'network') return route.abort('connectionreset')
          if (reply === 'expired') return route.fulfill({ status: 401, headers, json: { error: 'expired' } })
          return route.fulfill({ headers, json: { data: models.map((id) => ({ id })) } })
        }
        if (req.url() === chatURL && req.method() === 'POST') {
          const body = req.postDataJSON()
          if (
            body.stream !== true ||
            body.stream_options?.include_usage !== true ||
            body.messages?.length !== 1 ||
            body.messages[0].role !== 'user' ||
            req.postData().includes(token)
          )
            issues.push('Unexpected relay request')
          calls.push({ model: body.model, prompt: body.messages[0].content })
          // Measured handoffs are only accepted near the per-step token limit.
          if (body.max_tokens !== 256) issues.push('Unexpected relay budget')
          if (reply === 'relay' && calls.length <= 2)
            return route.fulfill(
              calls.length === 1 ? streamedAnswer(draft + '\n' + handoff, 230) : streamedAnswer(ending, 12),
            )
          if (reply === 'chat-unauthorized' && calls.length === 3)
            return route.fulfill({ status: 401, headers, json: { error: 'expired' } })
        }
      }
      issues.push('Unexpected ' + req.method() + ' ' + req.resourceType())
      return route.abort()
    })
    await page.goto(home)
    phase = 'guides and selection'
    await connect(true)
    await l('.suggest-models').click()
    const suggested = await l('[data-model][aria-pressed=true]').evaluateAll((nodes) =>
      nodes.map((n) => n.dataset.model),
    )
    assert(new Set(suggested.map((id) => id.split('/')[0])).size >= 2)
    const model = (id) => l('[data-model="' + id + '"]')
    for (const id of suggested) await model(id).click()
    for (const id of chosen) await model(id).click()
    await l('.apply-models').click()
    await l('[data-mode=team]').click()
    await l('.roles .lead').selectOption('1')
    await l('.roles .reviewer').selectOption('2')
    await l('.limits summary').click()
    await l('.limits .budget-row select').selectOption('1024')
    await l('[name=maxCalls]').fill('12')
    await l('[name=maxTokens]').fill('8192')
    await selected()
    phase = 'automatic reconnect'
    await page.reload()
    await selected()
    assert.equal(catalog, 2)

    phase = 'temporary failure and retry'
    reply = 'network'
    await page.reload()
    await l('.pick-model').click()
    await l('.picker .retry-saved:enabled').waitFor()
    assert.equal(catalog, 3)
    await stored(1)
    reply = 'ok'
    await l('.picker .retry-saved').click()
    await l('.disconnect:enabled').waitFor()
    assert.equal(catalog, 4)
    await page.keyboard.press('Escape')
    await l('.picker').waitFor({ state: 'hidden' })
    await selected()

    phase = 'disconnect and forget'
    await l('.pick-model').click()
    await l('.disconnect').click()
    await verifyRemoved()
    phase = 'expired authorization'
    await connect(false)
    reply = 'expired'
    const rejected = page.waitForResponse((r) => r.url() === catalogURL && r.status() === 401)
    await page.reload()
    await rejected
    assert.equal(catalog, 6)
    reply = 'ok'
    await verifyRemoved()
    phase = 'session only'
    await connect(false, false)
    await verifyRemoved()

    phase = 'remembered relay'
    await connect(false)
    for (const id of chosen) await model(id).click()
    await l('.apply-models').click()
    await l('[data-mode=relay]').click()
    await l('.limits summary').click()
    await l('.limits .budget-row select').selectOption('256')
    await page.waitForFunction(() => {
      const setup = JSON.parse(localStorage.getItem('concentus.setup.v1:' + location.pathname))
      return setup?.mode === 'relay' && setup.limit === 256 && setup.keys?.length === 3
    })
    await page.reload()
    await approveRelay(0, 'relay')
    await l('.finished').waitFor()
    assert.deepEqual(
      calls.map((row) => row.model),
      chosen.slice(0, 2),
    )
    assert(calls[0].prompt.includes(task))
    for (const part of [task, draft, progress, next]) assert(calls[1].prompt.includes(part))
    const result = await l('.output pre').innerText()
    assert(result.includes(draft) && result.includes(ending))
    assert(!result.includes('concentus-handoff'))
    assert.equal((await l('.usage b').innerText()).trim(), 'API 2 / 3')
    await stored(1)

    phase = 'authorization lost during relay'
    await l('#new-task').click()
    await approveRelay(2, 'chat-unauthorized')
    await l('.conversation .warning[role=alert]').waitFor()
    assert.equal(await l('.finished').count(), 0)
    assert.equal(calls[2].model, chosen[0])
    reply = 'ok'
    await verifyRemoved()
    assert.equal(calls.length, 3)
    assert.deepEqual(issues, [])
    console.log(
      locale,
      viewport.width,
      'passed provider guides, saved selection, retry, disconnect, approval, automatic relay and revocation on refresh or chat',
    )
  } catch (error) {
    console.error(locale, viewport.width, phase, catalog, issues)
    throw error
  } finally {
    await context.close()
  }
}

async function main() {
  const root = live ? undefined : await realpath(path.resolve(process.argv[2] || 'dist/pages'))
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) {
      for (const viewport of [
        { width: 1250, height: 900 },
        { width: 390, height: 844 },
      ])
        await check(browser, root, locale, viewport)
    }
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
