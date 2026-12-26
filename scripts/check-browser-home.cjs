// Run the actual bundled page in Chrome with the two native message transports.
// Native recovery checks exercise the real WebView2 and WKWebView bridges.
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright-core')

async function check(browser, mac) {
  const ctx = await browser.newContext({ viewport: { width: 525, height: 620 } })
  const page = await ctx.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', e => { if (e.type() === 'error') errors.push(e.text()) })
  await ctx.route(/^https?:/, route => {
    errors.push('Unexpected network access')
    return route.abort()
  })
  await page.addInitScript(mac => {
    window.sent = []
    const channel = { postMessage(message) { window.sent.push(JSON.parse(message)) } }
    if (mac) window.webkit = { messageHandlers: { home: channel } }
    else window.chrome.webview = channel
  }, mac)
  await page.goto(pathToFileURL(resolve('dist/browser-home.html')).href)
  const messages = () => page.evaluate(() => sent.filter(item => item.action !== 'files'))
  const commands = () => page.evaluate(() => sent.map(m => m.action).filter(a => a !== 'files'))
  const setup = key => page.evaluate(({ key, en }) => {
    window.homeSetup({ key, en, dark: !en, focus: true })
  }, { key, en: mac })
  await setup('a')
  const input = page.locator('#query')
  assert.deepEqual(await commands(), ['ready'])
  const requests = () => page.evaluate(() => sent.filter(m => m.action === 'files'))
  assert.equal((await requests()).length, 1)
  assert.equal(await input.getAttribute('placeholder'), mac ? 'Search files or enter URL' : '搜索文件或输入 URL')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'query')
  for (const width of [240, 320, 352, 390, 525, 742, 1053]) {
    await page.setViewportSize({ width, height: 438 })
    assert(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth &&
      Array.from(document.querySelectorAll('#cards button, #lookup')).every(node =>
        node.clientWidth >= node.scrollWidth && node.getBoundingClientRect().bottom <= innerHeight)
    ), 'New tab clipped at ' + width)
  }
  await page.locator('[data-action=chat]').click()
  await page.locator('[data-action=workspace]').click()
  await page.locator('#more').click()
  await page.locator('[data-action=search]').click()
  assert.deepEqual(await commands(), ['ready', 'chat', 'workspace', 'search'])
  const list = (revision, paths, truncated = false, tab = 'a') =>
    page.evaluate(({ revision, paths, truncated, tab }) => homeFiles({revision, paths, truncated}, tab),
      { revision, paths, truncated, tab })
  const small = ['src/lib.js', 'src/Lib.test.js', 'readme.md', '../unlisted', 'C:\\secret']
  await list('project:1', small)
  await input.fill('lib')
  assert.equal(await page.locator('#results button').count(), 3)
  await input.press('ArrowDown')
  await list('project:2', [...small, 'unrelated.md'])
  await input.press('Enter')
  assert.deepEqual((await messages()).at(-1), {key:'a', action:'file', value:'src/Lib.test.js', revision:'project:2'})
  const chosen = await messages()
  await list('project:3', ['src/lib.js'])
  await input.press('Enter')
  assert.deepEqual(await messages(), chosen, 'a missing selection must not fall through to the first result')
  await input.focus()
  assert.equal((await requests()).at(-1).revision, 'project:3')
  await list('different:1', ['src/lib.js'])
  assert.match(await page.locator('#error').textContent(), /项目已切换|Project changed/)
  await input.press('Enter')
  assert.deepEqual(await messages(), chosen)
  await list('different:2', Array.from({length:500}, (_, i) => 'src/lib-' + i + '.md'), true)
  assert.match(await page.locator('#status').textContent(), /500.*500.*(部分|partial)/)
  const more = page.locator('#results button').filter({hasText:/查看全部|View all/})
  await more.click()
  assert.deepEqual((await messages()).at(-1), {key:'a', action:'matches', value:'lib', revision:'different:2'})
  await input.fill('not-indexed.md')
  assert.match(await page.locator('#status').textContent(), /0.*500.*(部分|partial)/)
  await input.fill('lib')
  await setup('b')
  await list('different:3', ['another/project.md'], false, 'a')
  assert.equal(await input.inputValue(), '')
  await input.fill('project.md')
  assert.equal(await page.locator('#results').getByText('project.md').count(), 0)
  await setup('a')
  assert.equal(await input.inputValue(), 'lib')
  await page.evaluate(() => homeDrop('b'))

  // Neither typing nor submitting a local file path triggers a web search.
  const prior = await messages()
  for (const value of ['C:\\private\\notes.txt', '/Users/hidden', '.env', 'file:///test', 'private.json',
    'javascript:alert(1)', 'https://user:pass@example.org', 'README', 'src/components/data.ts']) {
    await input.fill(value)
    await input.press('Enter')
  }
  assert.deepEqual(await messages(), prior)
  for (const value of ['logo.ai', 'config.dev', 'release.app', 'name.me']) {
    await input.fill(value)
    assert.equal(await input.getAttribute('aria-activedescendant'), null)
    await input.press('Enter')
  }
  assert.deepEqual(await messages(), prior)
  for (const value of ['example.org/guide.pdf', 'example.org/start.html', 'example.org/index.md?x=1']) {
    await input.fill(value)
    await input.press('Enter')
    assert.equal((await messages()).at(-1).value, 'https://' + value)
  }
  const beforeTyping = (await requests()).length
  for (const value of ['https://', 'https://example.org', 'https://example.org/guide.pdf']) {
    await input.fill(value)
    await page.waitForTimeout(220)
  }
  assert.equal((await requests()).length, beforeTyping)
  await page.locator('#project').click()
  assert.equal(await page.locator('#project').getAttribute('aria-pressed'), 'true')
  const localOnly = await messages()
  await input.press('Enter')
  await input.fill('term')
  assert.equal(await page.locator('#results button', {hasText:'Google'}).count(), 0)
  assert.deepEqual(await messages(), localOnly)
  await page.locator('#project').click()
  await input.fill('localhost:5173/preview?test=1')
  await input.press('Enter')
  assert.deepEqual((await messages()).at(-1), {action:'navigate', value:'localhost:5173/preview?test=1', key:'a'})
  await input.fill('example.org')
  await input.press('Enter')
  assert.equal((await messages()).at(-1).value, 'https://example.org/')
  await input.fill('a local search')
  await page.locator('#results button', {hasText:'Google'}).click()
  assert.equal((await messages()).at(-1).value, 'https://www.google.com/search?q=a+local+search')
  const navigated = await messages()
  await input.fill('和声'.repeat(256))
  await page.locator('#results button', {hasText:'Google'}).click()
  assert.match(await page.locator('#error').textContent(), /过长|too long/)
  assert.deepEqual(await messages(), navigated)

  await input.press('Escape')
  const before = await messages()
  const choose = async (name, mimeType, buffer) => {
    const opening = page.waitForEvent('filechooser')
    await page.locator('[data-action=open]').click()
    await (await opening).setFiles({name, mimeType, buffer})
  }
  const literal = '<script>window.bad = true</script> <img src="https://example.org/pixel">'
  await choose('note.html', 'text/html', Buffer.from(literal))
  await page.locator('#preview pre').waitFor()
  assert.equal(await page.locator('pre').textContent(), literal)
  assert.equal(await page.evaluate(() => window.bad), undefined)
  await setup('c')
  assert.equal(await page.locator('pre').textContent(), '')
  await setup('a')
  assert.equal(await page.locator('pre').textContent(), literal)
  await page.keyboard.press('Escape')
  await choose('a.exe', 'application/octet-stream', Buffer.from([0, 1, 2]))
  await page.locator('#error').waitFor()
  assert.match(await page.locator('#error').textContent(), /UTF-8/)
  await choose('large.md', 'text/plain', Buffer.alloc(2097153))
  assert.match(await page.locator('#error').textContent(), /2 MB/)
  const png = await page.locator('#lookup').screenshot()
  await choose('preview.png', 'image/png', png)
  await page.waitForFunction(() => document.querySelector('#preview img').naturalWidth > 0)
  await page.evaluate(() => window.homeFocus())
  assert.equal(await page.evaluate(() => document.activeElement.id), 'query')
  assert.equal(await page.locator('#preview img').getAttribute('src'), null)
  assert.deepEqual(await messages(), before)
  assert.deepEqual(errors, [])
  await ctx.close()
}
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const mac of [false, true]) await check(browser, mac)
    console.log('New tab layout, local search, keyboard, tab isolation and file previews passed.')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
