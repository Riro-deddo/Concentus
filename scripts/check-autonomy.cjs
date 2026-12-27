// Exercise the actual composer, service, storage, scoped prompts and browser inputs.
// All model endpoints are local test doubles. No accounts or external files.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

async function check(english, traceMarker = '') {
  const messages = english
    ? {
        solo: 'Our doors open Saturday.',
        before: 'Meet at the hall on Saturday.',
        counter: 'The hall is closed on Saturdays.',
        after: 'Check availability for Sunday first.',
        reason: 'The venue is closed on Saturday.',
      }
    : {
        solo: '周六读书会见。',
        before: '建议周六去图书馆集合。',
        counter: '图书馆周六闭馆不对外开放。',
        after: '先确认周日是否开馆再报名。',
        reason: '周六图书馆不开放。',
      }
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
        if (calls.length === 1) return messages.solo
        if (calls.length <= 3) return provider === 'codex' ? messages.before : messages.counter
        const quote = messages.counter
        return (
          messages.after +
          '\n<concentus-review>' +
          JSON.stringify([
            {
              kind: 'dispute',
              quote,
              counter: messages.before,
              before: messages.before,
              after: messages.after,
              reason: traceMarker ? 'Authorization: Bearer ' + traceMarker : messages.reason,
            },
          ]) +
          '</concentus-review>'
        )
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
    await ask(english ? 'Write an invitation' : '写一条邀请')
    for (const width of [320, 375, 590, 740, 1000, 1366]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('.mode-switch button')].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
        ),
        'mode overflow ' + width,
      )
    }
    await click('.send-task')
    await l('dialog .auto-plan').waitFor()
    assert.match(
      await l('dialog .auto-plan').textContent(),
      english ? /1 model.*1 call/ : /1 个模型.*1 次调用/,
    )
    assert.equal(calls.length, 0)
    await confirm.click()
    await page.getByText(messages.solo, { exact: true }).first().waitFor()
    assert.equal(calls.length, 1)
    await l('.follow-up textarea').waitFor()
    assert.match(await l('.follow-up .select-models').textContent(), /2/)
    await ask(english ? 'Compare the options' : '对比这两种方案')
    await click('.send-task')
    await l('dialog .auto-plan').waitFor()
    assert.match(await l('dialog .auto-plan').textContent(), /3–5/)
    assert.match(await l('dialog .run-plan').textContent(), english ? /Independent drafts/ : /独立首答/)
    // The first run used one recipient. Auto now proposes sharing that answer
    // with a second model. Require consent even without an attached file.
    const consent = l('dialog .material-consent input')
    assert.equal(await consent.isChecked(), false)
    assert.ok(await confirm.isDisabled())
    await click('dialog .recipient-summary summary')
    await l('dialog .recipient-delta').first().waitFor()
    const recipients = await l('dialog .recipient-summary > div').allInnerTexts()
    assert.equal(recipients.length, 2)
    const additions = recipients.filter((s) => /新增接收者|New recipient/.test(s))
    assert.equal(additions.length, 1)
    assert.match(additions[0], calls[0].provider === 'codex' ? /Antigravity/ : /Codex/)
    for (const row of recipients) assert.match(row, english ? /Turn 1/ : /第 1 轮/)
    await consent.check()
    await l('dialog .confirm-actions button.primary:enabled').waitFor()
    await click('dialog .budget-control summary')
    const input = page.getByLabel(english ? 'Max calls' : '最多调用次数', { exact: true })
    await input.fill('2')
    await l('dialog [role=alert]')
      .filter({ hasText: /至少需要 3|at least 3/ })
      .waitFor()
    assert.equal(await confirm.isDisabled(), true)
    await input.fill('3')
    await l('dialog .auto-plan')
      .filter({ hasText: english ? /3 calls/ : /3 次调用/ })
      .waitFor()
    // A revised plan needs a fresh confirmation. No request runs in preview.
    assert.equal(await consent.isChecked(), false)
    assert.ok(await confirm.isDisabled())
    assert.equal(calls.length, 1)
    await consent.check()
    await confirm.click()
    if (traceMarker) {
      await page
        .getByText(/未保存原文/)
        .first()
        .waitFor()
      await page.waitForFunction(() =>
        localStorage.getItem('concentus:history:v1')?.includes('"privacyRemoved":true'),
      )
      await page.evaluate(() => window.concentusFlushHistory())
      const persisted = await page.evaluate(async () => {
        const rows = await new Promise((resolve, reject) => {
          const request = indexedDB.open('concentus-history')
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const query = db.transaction('history').objectStore('history').getAll()
            query.onsuccess = () => resolve(query.result)
            query.onerror = () => reject(query.error)
            db.close()
          }
        })
        return JSON.stringify([rows, localStorage])
      })
      assert.ok(!persisted.includes(traceMarker))
      await page.reload()
      await l('.history-entry > button:first-child').first().click()
      await page
        .getByText(/未保存原文/)
        .first()
        .waitFor()
      assert.ok(!(await page.locator('body').textContent()).includes(traceMarker))
      const download = page.waitForEvent('download')
      await btn('导出').click()
      const text = await require('node:fs/promises').readFile(await (await download).path(), 'utf8')
      assert.ok(!text.includes(traceMarker))
      assert.deepEqual(errors, [])
      console.log('PASS structured review trace omitted from task storage, mirror, reload and Markdown')
      return
    }
    await l('.chat-latest .final-answer .turn-response').filter({ hasText: messages.after }).waitFor()
    assert.equal(calls.length, 4)
    assert.deepEqual(new Set(calls.slice(1, 3).map((c) => c.provider)), new Set(['codex', 'agy']))
    for (const c of calls.slice(1, 3)) {
      assert.ok(!c.prompt.includes(messages.counter) && !c.prompt.includes(messages.before))
      assert.ok(c.prompt.includes(messages.solo))
    }
    assert.ok(calls[3].prompt.includes(messages.before) && calls[3].prompt.includes(messages.counter))
    assert.equal(
      payloads.some((p) => p.includes('autoPool')),
      false,
    )
    await click('.chat-latest .review-trace > summary')
    assert.equal(await l('.chat-latest .trace-entry').count(), 1)
    assert.ok((await l('.chat-latest .trace-timeline li').count()) >= 2)
    assert.match(await l('.chat-latest .conversation-state').textContent(), /3 \/ 3/)
    assert.ok(!(await l('.chat-latest .turn-response').last().textContent()).includes('<concentus-review>'))
    const download = page.waitForEvent('download')
    await btn(english ? 'Export' : '导出').click()
    const md = await require('node:fs/promises').readFile(await (await download).path(), 'utf8')
    assert.match(md, english ? /Call budget · 3 calls/ : /总调用预算 3 次/)
    assert.match(md, english ? /Changes by round/ : /逐轮变化/)
    assert.doesNotMatch(md, /<concentus-review>/)
    assert.deepEqual(errors, [])
    console.log('PASS Auto planning, follow-up, caps, evidence and export', english ? 'en' : 'zh')
  } finally {
    await browser?.close()
    app.closeAllConnections()
    await new Promise((resolve) => app.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
}
check(false)
  .then(() => check(true))
  .then(() => check(false, 'synthetic-trace-review-3310'))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
