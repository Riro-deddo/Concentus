// Run against the Pages artifact, with no local API, remote sites or real clipboard.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { readFile, realpath } = require('node:fs/promises')
const { createServer } = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright-core')

const prefix = '/Concentus/'
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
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
      const mime = types[path.extname(file)]
      if (!file.startsWith(root + path.sep) || !mime) throw Error()
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff' })
      res.end(body)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
}

async function check(browser, home, locale) {
  const context = await browser.newContext({
    locale,
    viewport: { width: 1366, height: 870 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const issues = []
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  const l = (selector) => page.locator(selector)
  const step = (n) => l('[data-step="' + n + '"]')
  const reply = (n) => step(n).locator('textarea.reply')
  const site = (id) => l('[data-site="' + id + '"]')
  const selected = async (id, value) =>
    assert.equal(await site(id).getAttribute('aria-pressed'), String(value))
  const prompt = l('#prompt')
  const start = l('#start')
  const first = 'Compare travel notes for a weekend outdoors'
  const second = 'Write an invitation to our local book club'
  const draft = 'Unsent book club note'
  const sensitive = 'sk-' + 'synthetic-test-42'.repeat(3)
  const left = 'Start with the weather forecast.'
  const right = 'Pack a light jacket.'
  const body = 'Our next meeting is about local history.'
  const finish = 'Please bring a photo of the town.'
  const single = 'Suggest a title for a poster at the library'
  const title = 'Read Around the World'
  const team = 'Plan two neighborhood reading activities'
  const notes = ['OPINION-1', 'OPINION-2', 'OPINION-3', 'OPINION-4']
  const summary = 'Host a story circle and a book swap.'
  const lang = () => l('html').getAttribute('lang')
  async function layout() {
    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(width <= 1, 'Page overflows viewport by ' + width + 'px')
    assert.equal(await l('vite-error-overlay').count(), 0)
  }
  async function task(n, provider, text) {
    await reply(n).waitFor()
    assert.equal(await step(n).getAttribute('data-provider'), provider)
    const request = step(n).locator('textarea.task-text[readonly], pre').first()
    await request.waitFor({ state: 'attached' })
    const value = await request.evaluate((el) => el.value ?? el.textContent)
    assert.ok(value.includes(text), 'Wrong task at step ' + n)
    return value
  }
  async function submit(n, value) {
    await reply(n).fill(value)
    await step(n).locator('.submit:enabled').click()
  }
  async function markdown(...expected) {
    await l('.finished').first().waitFor()
    const [file] = await Promise.all([page.waitForEvent('download'), l('#export').click()])
    assert.match(file.suggestedFilename(), /\.md$/i)
    const text = await readFile(await file.path(), 'utf8')
    for (const value of expected) assert.ok(text.includes(value), 'Missing response in Markdown')
    assert.ok(!text.includes(sensitive))
    await file.delete()
  }
  try {
    context.on('page', () => issues.push('Unexpected new tab'))
    page.on('pageerror', (e) => issues.push(e.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') issues.push(msg.text())
    })
    page.on('response', (res) => {
      if (!res.ok()) issues.push('HTTP ' + res.status() + ' ' + new URL(res.url()).pathname)
    })
    page.on('dialog', (dialog) => {
      if (!['confirm', 'beforeunload'].includes(dialog.type())) issues.push('Unexpected ' + dialog.type())
      return dialog.accept()
    })
    await context.addInitScript(() => {
      const deny = async () => {
        throw new DOMException('Test clipboard disabled', 'NotAllowedError')
      }
      Object.defineProperty(navigator, 'clipboard', { value: { readText: deny, writeText: deny } })
      document.execCommand = () => false
    })
    await context.route('**/*', (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (
        req.method() !== 'GET' ||
        !req.url().startsWith(home) ||
        ['fetch', 'xhr', 'eventsource', 'ping'].includes(req.resourceType())
      ) {
        issues.push('Unexpected ' + req.resourceType() + ' to ' + url.origin)
        return route.abort()
      }
      return route.continue()
    })
    await context.routeWebSocket('**/*', (socket) => {
      issues.push('Unexpected socket')
      return socket.close()
    })
    assert.equal((await page.goto(home)).status(), 200)
    await prompt.waitFor()
    assert.equal(page.url(), home)
    assert.match(await page.title(), /Concentus/i)
    assert.equal((await lang()).split('-')[0], locale.split('-')[0])
    await l('.quick-login:enabled').waitFor()
    assert.equal(await l('[data-site]').count(), 0)
    assert.equal(await l('[data-mode=auto]').getAttribute('aria-pressed'), 'true')
    await l('.manual-toggle').click()
    const before = await start.innerText()
    await l('#language').click()
    assert.notEqual((await lang()).split('-')[0], locale.split('-')[0])
    assert.notEqual(await start.innerText(), before)
    await l('#language').click()
    assert.equal(await start.innerText(), before)
    for (const mode of ['single', 'compare', 'relay', 'team']) await l('[data-mode="' + mode + '"]').waitFor()
    await selected('deepseekWeb', true)
    await selected('moonshotWeb', true)
    await selected('doubaoWeb', false)
    await site('doubaoWeb').click()
    await selected('doubaoWeb', true)
    await site('doubaoWeb').click()
    assert(await start.isDisabled())
    await layout()
    await page.setViewportSize({ width: 360, height: 800 })
    await layout()
    await prompt.fill('x'.repeat(12001))
    assert.equal((await prompt.inputValue()).length, 12001)
    assert(await start.isDisabled())
    await prompt.fill(sensitive)
    await l('#start:disabled').waitFor()
    await prompt.fill(first)
    await l('#start:enabled').click()
    await task(0, 'deepseekWeb', first)
    await task(1, 'moonshotWeb', first)
    await layout()
    await reply(0).fill(sensitive)
    await step(0).locator('.submit:disabled').waitFor()
    // Switch jobs without accidentally handing unfinished text to another site.
    await l('#new-task').click()
    await l('input[type=file]').setInputFiles({
      name: 'offline.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('This file stays local'),
    })
    await page.waitForFunction(() => document.getElementById('prompt').value === 'This file stays local')
    await start.click()
    await task(0, 'deepseekWeb', 'This file stays local')
    assert.equal(await reply(0).inputValue(), '')
    await l('[aria-controls=sidebar]').click()
    await l('.entry button').filter({ hasText: first }).click()
    assert.equal(await reply(0).inputValue(), sensitive)
    await submit(1, right)
    assert.equal(await reply(0).inputValue(), sensitive)
    assert.equal(await l('.finished:visible').count(), 0)
    await submit(0, left)
    await markdown(left, right)
    await step(1).locator('.copy-answer').click()
    await step(1).locator('.copy-feedback').waitFor()
    assert.equal(await page.evaluate(() => window.getSelection().toString()), right)
    await step(1).locator('.follow-answer').click()
    await selected('moonshotWeb', true)
    await selected('deepseekWeb', false)
    assert.equal(await l('.quote textarea').inputValue(), right)
    await layout()
    await l('.cancel-follow').click()
    assert.equal(await l('.quote').count(), 0)
    await l('[aria-controls=sidebar]').click()
    await l('.entry button').filter({ hasText: first }).click()
    await l('.finished').waitFor()
    await layout()
    await l('#new-task').click()
    await l('[data-mode="relay"]').click()
    await l('[data-earlier="moonshotWeb"]').click()
    await prompt.fill(second)
    await l('#start:enabled').click()
    await task(0, 'moonshotWeb', second)
    assert.equal(await l('textarea.reply:visible:enabled').count(), 1)
    await submit(
      0,
      body + '\n<concentus-handoff>{"progress":"Theme chosen","next":"Invite a photo"}</concentus-handoff>',
    )
    const forwarded = await task(1, 'deepseekWeb', second)
    for (const part of [body, 'Theme chosen', 'Invite a photo']) assert.ok(forwarded.includes(part))
    await submit(1, finish)
    await markdown(body, finish)
    await layout()

    // Exercise the third site independently, including denied clipboard access.
    await l('#new-task').click()
    await l('[data-mode="single"]').click()
    await site('doubaoWeb').click()
    await selected('doubaoWeb', true)
    await selected('deepseekWeb', false)
    await selected('moonshotWeb', false)
    await prompt.fill(single)
    await l('#start:enabled').click()
    await task(0, 'doubaoWeb', single)
    assert.equal(await l('textarea.reply:visible:enabled').count(), 1)
    await step(0).locator('.copy').click()
    await l('.copy-notice:visible').first().waitFor()
    assert.ok((await l('.copy-notice:visible').first().innerText()).trim())
    await submit(0, title)
    await markdown(title)
    await layout()

    // The lead assigns review angles. Both first drafts must stay independent,
    // and both reviewers must receive the same completed first-round snapshot.
    await l('#new-task').click()
    await selected('doubaoWeb', true)
    assert.equal(await prompt.inputValue(), '')
    assert.equal(await l('[data-mode=single]').getAttribute('aria-pressed'), 'true')
    await l('.reset-setup').click()
    await l('.manual-toggle').click()
    await l('[data-mode="team"]').click()
    await selected('deepseekWeb', true)
    await selected('moonshotWeb', true)
    await selected('doubaoWeb', false)
    await prompt.fill(team)
    await l('#start:enabled').click()
    await task(0, 'deepseekWeb', team)
    await submit(
      0,
      JSON.stringify({
        tasks: [
          { id: 1, task: 'ANGLE-0' },
          { id: 2, task: 'ANGLE-1' },
        ],
      }),
    )
    const members = ['deepseekWeb', 'moonshotWeb']
    for (const [i, id] of members.entries())
      assert.doesNotMatch(await task(i + 1, id, team), /ANGLE-|OPINION-/)
    await submit(2, notes[1])
    assert.doesNotMatch(await task(1, members[0], team), /ANGLE-|OPINION-/)
    assert.equal(await reply(3).isVisible(), false)
    await submit(1, notes[0])
    for (const [i, id] of members.entries()) {
      const snapshot = await task(i + 3, id, team)
      for (const note of notes.slice(0, 2)) assert.ok(snapshot.includes(note))
      assert.match(snapshot, /ANGLE-1/)
      assert.doesNotMatch(snapshot, /OPINION-[34]/)
    }
    await submit(3, notes[2])
    assert.equal(await reply(5).isVisible(), false)
    assert.doesNotMatch(await task(4, members[1], team), /OPINION-3/)
    await submit(4, notes[3])
    const synthesis = await task(5, 'deepseekWeb', team)
    for (const note of notes) assert.ok(synthesis.includes(note))
    await submit(5, summary + '\n<concentus-review>[]</concentus-review>')
    await markdown(summary)
    assert.equal(await l('[data-step]').count(), 6)
    await layout()

    await l('#new-task').click()
    await l('[data-mode="single"]').click()
    await prompt.fill(draft)
    await page.reload({ waitUntil: 'networkidle' })
    await prompt.waitFor()
    assert.equal(await prompt.inputValue(), '')
    assert.equal(await l('[data-step]').count(), 0)
    const retained = await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, document.body.textContent, location.href, history.state]),
    )
    for (const value of [
      first,
      second,
      draft,
      left,
      right,
      body,
      finish,
      sensitive,
      single,
      title,
      team,
      ...notes,
      summary,
    ])
      assert.ok(!retained.includes(value))
    assert.deepEqual(issues, [])
    console.log(
      'PASS',
      locale,
      'Pages subpath, layouts, single, clipboard fallback, comparison, ordered relay, independent drafts, cross-review, synthesis, export, guards and reload',
    )
  } catch (error) {
    console.error(locale, issues)
    throw error
  } finally {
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
