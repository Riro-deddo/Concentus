// Exercise the actual composer, service, storage, scoped prompts and browser inputs.
// All model endpoints are local test doubles. No accounts or external files.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

async function check(english) {
  const { createApp } = await import('../server/http.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus Auto '))
  const clients = ['codex', 'agy'].map((id) => ({
    id,
    status: 'ready',
    models: [],
    verifiedModels: [],
    detail: '',
  }))
  const calls = [],
    payloads = [],
    errors = []
  const app = createApp(
    {
      discover: async () => clients,
      invoke: async ({ provider, prompt }) => {
        calls.push({ provider, prompt })
        assert.fail('A preview must never call a model')
      },
    },
    undefined,
    { dataDir },
  )
  let browser
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    browser = await chromium.launch({ channel: 'chrome' })
    const page = await browser.newPage({
      locale: english ? 'en-US' : 'zh-CN',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      viewport: { width: 1366, height: 882 },
    })
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (r) => {
      const req = r.request()
      if (req.url().startsWith(url)) {
        if (req.method() === 'POST') payloads.push(req.postData())
        return r.continue()
      }
      errors.push('Unexpected external request')
      return r.abort()
    })
    const l = (s) => page.locator(s)
    const click = (s) => l(s).click()
    const btn = (name) => page.getByRole('button', { name, exact: true })

    const mode = async (name) => l('.mode-switch button').filter({ hasText: name }).click()
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    assert.match(await page.title(), /Concentus/)
    await mode(english ? 'Auto' : '自动')
    const ask = (text) => l('.composer textarea').fill(text)
    const confirm = btn(english ? 'Confirm run' : '确认执行')

    const easy = english ? 'Write a two-line invitation' : '写一条简短邀请'
    const hard = english
      ? 'Assess the production migration and rollback plan'
      : '评估生产环境数据迁移与回滚方案'
    async function plan(text, next) {
      await ask(text)
      await click('.send-task')
      const desc = l('dialog .auto-plan')
      await desc.waitFor()
      const result = [await desc.textContent()]
      if (next) {
        await click('.redact-copy')
        await l('.privacy-decision textarea').fill(next)
        await click('.use-redacted')
        await desc.filter({ hasNotText: result[0] }).waitFor()
        await l('dialog .material-consent input:enabled').last().check()
        await l('.confirm-actions .primary:enabled').waitFor()
        result.push(await desc.textContent())
        await l('dialog .privacy-preview summary').click()
        assert.ok((await l('dialog .privacy-fields').innerText()).includes(next))
      }
      await btn(english ? 'Cancel' : '取消').click()
      return result
    }
    const p = await plan(easy)
    const h = await plan(hard)
    const redact = await plan(hard + '\nUTC+8', easy)
    const vice = await plan(easy + '\nUTC+8', hard)
    assert.notEqual(p[0], h[0])
    assert.equal(redact[1], p[0])
    assert.equal(vice[1], h[0])
    assert.equal(calls.length, 0)
    assert.deepEqual(errors, [])
    console.log('PASS independent copy replanning in both directions', english ? 'en' : 'zh')
  } finally {
    await browser?.close()
    app.closeAllConnections()
    await new Promise((resolve) => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
}
check(false)
  .then(() => check(true))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
