const assert = require('node:assert/strict')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const { resolve, join } = require('node:path')
const { chromium } = require('playwright-core')
const repo = resolve(process.argv[2] || '.')
const load = (name) => import(pathToFileURL(join(repo, 'server', name + '.mjs')))
async function check(browser, locale, width, proxy, scenario) {
  const { createConnections } = await load('connections')
  const { createApp } = await load('http')
  const zh = locale === 'zh-CN'
  const errors = [],
    sent = []
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: async () => assert.fail('unexpected traffic'),
    transport: async (url, init, route) => {
      sent.push({ route: route?.host ?? 'direct', body: init.body })
      const content =
        scenario === 'compare'
          ? JSON.parse(init.body).model === 'deepseek-chat'
            ? 'Alpha excerpt ' + Math.ceil(sent.length / 2)
            : 'Beta excerpt ' + Math.ceil(sent.length / 2)
          : 'clean reply'
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    },
  })
  const provider = 'deepseek'
  await clients.connect({ provider, apiKey: 'synthetic-user-01357', model: 'deepseek-chat' })
  if (proxy)
    await clients.configureApi(provider, {
      action: 'save',
      revision: clients.apiSettings(provider).settings.revision,
      settings: {
        enabled: true,
        type: 'http',
        host: 'local-test.invalid',
        port: 8118,
        auth: false,
        autoRefresh: false,
      },
    })
  if (scenario === 'compare') {
    await clients.connect({ provider: 'moonshot', model: 'moonshot-v1-8k', apiKey: 'synthetic-test-other' })
    for (const [provider, model] of [
      ['deepseek', 'deepseek-chat'],
      ['moonshot', 'moonshot-v1-8k'],
    ])
      await clients.invoke({ provider, model, prompt: 'Fixture', signal: AbortSignal.timeout(5000) })
    sent.length = 0
  }
  const desktopSecret = 'b'.repeat(64)
  const app = createApp(clients, undefined, { desktopSecret })
  const context = await browser.newContext({
    locale,
    viewport: { width, height: 785 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (msg) => {
    if (/synthetic-user|local-test\.invalid|local-marker-35/.test(msg.text()))
      errors.push('marker in console')
  })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port + '/'
    await page.route('**/*', (r) =>
      r.request().url().startsWith(origin)
        ? r.continue({ headers: { ...r.request().headers(), 'x-concentus-desktop': desktopSecret } })
        : r.abort(),
    )
    await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))

    const checks = [],
      probes = [],
      external = []
    page.on('request', (r) => {
      if (!r.url().startsWith(origin)) external.push(r.url())
      if (!r.url().endsWith('/api/privacy-check')) return
      const body = r.postDataJSON()
      if (body.probe) probes.push(1)
      if (body.fields) checks.push(body.fields)
    })
    await page.goto(origin)
    const l = (s) => page.locator(s)
    await l('.service .on').waitFor({ state: 'attached' })
    await l('.mode-switch button')
      .filter({ hasText: scenario === 'compare' ? (zh ? '并行对比' : 'Compare') : zh ? '单模型' : 'Single' })
      .click()
    const input = l('.composer textarea')

    const confirm = l('dialog[open] .confirm-actions button.primary')

    async function stored(value) {
      return page.evaluate(async (marker) => {
        let inHistory = false
        if ((await indexedDB.databases()).some((x) => x.name === 'concentus-history')) {
          const db = await new Promise((resolve, reject) => {
            let r = indexedDB.open('concentus-history')
            r.onsuccess = () => resolve(r.result)
            r.onerror = () => reject(r.error)
          })
          const entries = await Promise.all(
            [...db.objectStoreNames].map(
              (name) =>
                new Promise((resolve, reject) => {
                  const q = db.transaction(name).objectStore(name).getAll()
                  q.onsuccess = () => resolve(q.result)
                  q.onerror = () => reject(q.error)
                }),
            ),
          )
          db.close()
          inHistory = JSON.stringify(entries).includes(marker)
        }

        return (
          inHistory ||
          JSON.stringify(localStorage).includes(marker) ||
          JSON.stringify(sessionStorage).includes(marker)
        )
      }, value)
    }
    const flush = () => page.evaluate(() => window.concentusFlushHistory())
    async function show(text) {
      await input.fill(text)
      await l('.send-task').click()
      await l('dialog .confirm-actions button.primary:enabled').waitFor()
    }
    if (scenario === 'compare') {
      assert.match(await page.title(), /Concentus/)
      assert.equal(await l('vite-error-overlay').count(), 0)
      await show('Compare the two meeting plans')
      await confirm.click()
      const follow = l('.follow-up textarea')
      await follow.waitFor()
      const more = async (prompt, shared) => {
        await follow.fill(prompt)
        await l('.follow-context > details > summary').click()
        const scope = l('.context-scope select')
        assert.equal(await scope.inputValue(), 'own')
        if (shared) await scope.selectOption('shared')
        await l('.follow-up .send-task').click()
        await l('dialog .recipient-summary summary').click()
        await l('dialog .privacy-preview summary').click()
        await l('dialog .privacy-preview pre').first().waitFor()
        const scopeCount = shared
          ? zh
            ? /3 轮 · 6 段/
            : /3 turns · 6 excerpts/
          : prompt === 'third'
            ? zh
              ? /2 轮 · 2 段/
              : /2 turns · 2 excerpts/
            : zh
              ? /1 轮 · 1 段/
              : /1 turn · 1 excerpt/
        const scoped = await l('dialog .recipient-summary > div').allInnerTexts()
        assert.equal(scoped.length, 2)
        for (const row of scoped) assert.match(row, scopeCount)
        if (shared) {
          assert.ok(await confirm.isDisabled())
          const delta = await l('dialog .recipient-delta').allInnerTexts()
          assert.equal(delta.length, 2)
          assert.match(delta[0], zh ? /第 1 轮 #2 .*第 3 轮 #1, #2/ : /Turn 1 #2 .*Turn 3 #1, #2/)
          assert.match(delta[1], zh ? /第 1 轮 #1 .*第 3 轮 #1, #2/ : /Turn 1 #1 .*Turn 3 #1, #2/)
          await l('dialog .material-consent input').check()
        } else {
          assert.equal(await l('dialog .material-consent').count(), 0)
          assert.match(await l('dialog .privacy-preview').innerText(), /deepseek-chat/)
          assert.match(await l('dialog .privacy-preview').innerText(), /moonshot-v1-8k/)
        }
        if (!zh) await page.setViewportSize({ width: 375, height: 785 })
        assert.ok(await l('dialog[open]').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
        if (shared) assert.ok(await l('dialog .material-consent input').evaluate((el) => el.clientWidth < 36))
        if (process.env.CONCENTUS_REVIEW_SHOTS) {
          await l('dialog .privacy-preview pre').last().scrollIntoViewIfNeeded()
          await page.screenshot({
            path: join(process.env.CONCENTUS_REVIEW_SHOTS, locale + '-' + prompt + '.png'),
          })
        }
        await confirm.click()
        await page.waitForFunction(
          () =>
            !document.querySelector('dialog[open]') &&
            document.querySelector('.follow-up textarea')?.value === '',
        )
        await flush()
        const receipt = l('.send-receipt')
        await receipt.locator('summary').click()
        const items = await receipt.locator('li').allInnerTexts()
        assert.equal(items.length, 2)
        for (const row of items) {
          assert.match(row, scopeCount)
          assert.match(row, /已发起调用|Call attempted/)
          assert.doesNotMatch(row, /Alpha excerpt|Beta excerpt/)
          if (shared) assert.match(row, /#1, #2/)
          else {
            assert.match(row, row.includes('deepseek-chat') ? /#1/ : /#2/)
            assert.doesNotMatch(row, row.includes('deepseek-chat') ? /#2/ : /#1/)
          }
        }
      }
      await more('separate', false)
      await more('third', false)
      await more('shared', true)
      assert.equal(sent.length, 8)
      for (const { body } of sent.slice(2, 6)) {
        const first = JSON.parse(body).model === 'deepseek-chat'
        assert.match(body, first ? /Alpha excerpt/ : /Beta excerpt/)
        assert.doesNotMatch(body, first ? /Beta excerpt/ : /Alpha excerpt/)
      }
      for (const { body } of sent.slice(-2)) {
        assert.match(body, /Alpha excerpt/)
        assert.match(body, /Beta excerpt/)
      }
      // A previously joined turn must still be separable after storage and reload.
      await page.setViewportSize({ width: 1280, height: 785 })
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      await l('.history-entry > button:first-child').first().click()
      await follow.fill('Only quote Alpha')
      await l('.follow-context > details > summary').click()
      await l('.context-scope select').selectOption('shared')
      await l('.context-item .only-quote').first().click()
      await l('.include-round').first().uncheck()
      await l('.context-filter input').check()
      assert.match(await l('.context-extra').innerText(), zh ? /其他作者的 2 段/ : /2 excerpt.*other authors/)
      await l('.follow-up .send-task').click()
      await l('dialog .material-consent input').waitFor()
      assert.match(await l('dialog[open]').innerText(), zh ? /其他作者的 2 段/ : /2 excerpt.*other authors/)
      assert.ok(await confirm.isDisabled())
      await l('dialog .confirm-actions button.outline').click()
      assert.equal(sent.length, 8)
      await l('.context-extra button').click()
      assert.equal(await l('.context-extra').count(), 0)
      await l('.follow-up .send-task').click()
      await l('dialog .recipient-summary summary').click()
      await l('dialog .recipient-summary > div').first().waitFor()
      const rows = await l('dialog .recipient-summary > div').allInnerTexts()
      for (const text of rows)
        assert.match(
          text,
          zh ? /第 2 轮 #1 \/ 第 3 轮 #1 \/ 第 4 轮 #1/ : /Turn 2 #1 \/ Turn 3 #1 \/ Turn 4 #1/,
        )
      await l('dialog .material-consent input').check()
      await l('dialog .confirm-actions button.primary:enabled').click()
      const completed = async () => {
        await page.waitForFunction(
          () =>
            !document.querySelector('dialog[open]') &&
            document.querySelector('.follow-up textarea')?.value === '',
        )
        await flush()
      }
      await completed()
      assert.equal(sent.length, 10)
      for (const { body } of sent.slice(-2)) {
        assert.match(body, /Alpha excerpt 2.*Alpha excerpt 3.*Alpha excerpt 4/)
        assert.doesNotMatch(
          body,
          /Beta excerpt|Alpha excerpt 1|baseline|origins|excludedRounds|sharedAnswers/,
        )
      }
      await follow.fill('Reply to one')
      await l('.follow-context > details > summary').click()
      await l('.context-item .only-quote').first().click({ timeout: 3000 })
      assert.match(await l('.context-scope-count').innerText(), /2/)
      await l('.context-item .only-ask').first().click()
      await l('.follow-up .send-task').click()
      await l('dialog .recipient-summary summary').click()
      await l('dialog .recipient-summary > div').first().waitFor()
      assert.equal(await l('dialog .recipient-summary > div').count(), 1)
      assert.match(await l('dialog .recipient-summary').innerText(), /deepseek-chat/)
      assert.equal(await l('dialog .material-consent').count(), 0)
      await l('dialog .confirm-actions button.primary:enabled').waitFor()
      await confirm.click()
      await page.waitForFunction(
        () =>
          !document.querySelector('dialog[open]') &&
          document.querySelector('.follow-up textarea')?.value === '',
      )
      await flush()
      assert.equal(sent.length, 11)
      assert.equal(JSON.parse(sent.at(-1).body).model, 'deepseek-chat')
      await l('.send-receipt summary').click()
      const only = await l('.send-receipt li').allInnerTexts()
      assert.equal(only.length, 1)
      assert.match(only[0], /deepseek-chat[\s\S]*#1/)
      assert.doesNotMatch(only[0], /#2|moonshot|Alpha excerpt|Beta excerpt/)
      assert.match(
        only[0],
        zh ? /4 轮 · 4 段.*第 2 轮 #1.*第 5 轮 #1/ : /4 turns · 4 excerpts.*Turn 2 #1.*Turn 5 #1/,
      )
      assert.doesNotMatch(sent.at(-1).body, /Beta excerpt/)
      await follow.fill('Continue with Alpha')
      await l('.follow-up .send-task').click()
      await l('dialog .confirm-actions button.primary:enabled').click()
      await completed()
      assert.equal(sent.length, 12)
      assert.match(
        sent.at(-1).body,
        /Alpha excerpt 2.*Alpha excerpt 3.*Alpha excerpt 4.*Alpha excerpt 5.*Alpha excerpt 6/,
      )
      assert.doesNotMatch(sent.at(-1).body, /Beta excerpt|Alpha excerpt 1|origins|baseline/)
    } else if (scenario === 'undo') {
      const toggle = l('button.temporary-toggle')
      await toggle.click()
      const secret = 'unsaved-local-marker-35'
      await input.fill(secret)
      await page
        .getByRole('button', { name: zh ? '新建任务' : 'New task', exact: true })
        .first()
        .click()
      await toggle.click()
      await l('.toast button').click()
      await flush()
      assert.equal(await input.inputValue(), secret)
      assert.equal(await toggle.getAttribute('aria-checked'), 'true')
      assert.equal(await stored(secret), false)
      await toggle.click()
      await l('dialog[open] button.outline').click()
      assert.equal(await toggle.getAttribute('aria-checked'), 'true')
      await flush()
      assert.equal(await stored(secret), false)
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      assert.equal(await stored(secret), false)
      assert.equal(await input.inputValue(), '')
    } else if (scenario === 'typing') {
      const text = 'Review my draft for next quarter.'
      await input.pressSequentially(text, { delay: 23 })
      await flush()
      assert.equal(await stored(text), true)
      assert.ok(checks.length >= 1 && checks.length <= 2 && probes.length <= 2)
      assert.ok(checks.at(-1).some((v) => v.includes(text)))
      console.log(
        locale,
        'draft characters',
        text.length,
        'probes',
        probes.length,
        'field checks',
        checks.length,
      )
    } else if (scenario === 'follow') {
      const original = 'mock-project-title-944'
      await show('Review ' + original)
      await confirm.click()
      const follow = l('.follow-up textarea')
      await follow.fill('try a different title\nUTC+08:00')
      await follow.press('Enter')
      await l('.redact-copy').click()
      const copy = await l('.privacy-decision textarea').inputValue()
      assert.ok(
        copy.includes('try a different title') && !copy.includes(original) && !copy.includes('UTC+08'),
      )
      await l('.use-redacted').click()
      await confirm.click()
      await page.waitForFunction(
        () =>
          document.querySelector('.chat-latest')?.innerText.includes('clean reply') &&
          document.querySelector('.chat-latest')?.innerText.includes('try a different title'),
      )
      assert.equal(sent.length, 2)
      assert.ok(
        sent[1].body.includes('try a different title') &&
          !sent[1].body.includes(original) &&
          !sent[1].body.includes('UTC+08'),
      )
    } else if (scenario === 'copy') {
      await show('A draft with a proxy label local-test.invalid')
      await l('.redact-copy').click()
      const copy = l('.privacy-decision textarea')
      assert.ok(!(await copy.inputValue()).includes('local-test.invalid'))
      await copy.fill('A'.repeat(12001))
      assert.ok(await l('.use-redacted').isDisabled())
      await copy.fill('try synthetic-user-01357')
      await l('.use-redacted').click()
      await l('.privacy-decision .redact-copy').waitFor()
      assert.ok(await confirm.isDisabled())
      await page.waitForFunction(() => Number(localStorage.getItem('concentus:privacy-count:v1:blocked')) > 0)
      assert.equal(
        await page.evaluate(() => Number(localStorage.getItem('concentus:privacy-count:v1:redacted'))),
        0,
      )
      await l('.redact-copy').click()
      await copy.fill('short safe copy')
      await l('.use-redacted').click()
      await page.waitForFunction(
        () => Number(localStorage.getItem('concentus:privacy-count:v1:redacted')) === 1,
      )
      assert.ok(await confirm.isEnabled())
    } else if (scenario === 'key') {
      const later = 'fixture-inert-window-credential-789'
      await show('Review ' + later)
      await l('dialog .privacy-preview summary').click()
      const preview = l('dialog .privacy-fields')
      assert.ok((await preview.innerText()).includes(later))
      await clients.connect({ provider: 'moonshot', apiKey: later })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await l('.review-route-again').waitFor()
      assert.ok(!(await preview.innerText()).includes(later))
      assert.ok(await confirm.isDisabled())
      await l('.review-route-again').click()
      await l('.redact-copy').waitFor()
      assert.ok(await confirm.isDisabled())
    } else {
      const other = await page.context().newPage()
      other.setDefaultTimeout(15000)
      const describe = async () =>
        ((await l('dialog[open] .api-summary').count())
          ? await l('dialog[open] .api-summary').innerText()
          : 'none'
        ).replace(/\s+/g, ' ')
      try {
        await input.fill('等我确认后再发送一段离线样稿')
        await l('.send-task').click()
        await l('dialog .confirm-actions button.primary:enabled').waitFor()
        const before = await describe()
        await other.route('**/*', (r) =>
          r.request().url().startsWith(origin)
            ? r.continue({ headers: { ...r.request().headers(), 'x-concentus-desktop': desktopSecret } })
            : r.abort(),
        )
        await other.goto(origin)
        await other.locator('.service .on').waitFor({ state: 'attached' })
        await other.locator('aside nav button:nth-child(4)').click()
        await other.locator('.connect-tabs button').filter({ hasText: /^API$/ }).click()
        await other
          .locator('.provider-grid article')
          .filter({ has: other.locator('.logo.deepseek') })
          .locator('.api-advanced')
          .click()
        const panel = other.locator('.api-settings')
        const toggle = panel.getByRole('switch', { name: zh ? '使用自定义代理' : 'Use custom proxy' })
        await toggle.waitFor()
        if (scenario === 'off') await toggle.click()
        if (scenario === 'change')
          await panel
            .getByLabel(zh ? '主机名或 IP 地址' : 'Hostname or IP', { exact: true })
            .fill('secondary-test.invalid')
        if (scenario !== 'keep') {
          await panel.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click()

          await panel.getByText(zh ? '设置已保存在本机。' : 'Settings saved locally.').waitFor()
        }
        const actual = clients.apiSettings(provider).settings
        await page.bringToFront()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        assert.ok(before.includes(zh ? '自定义代理' : 'Custom proxy'))
        assert.ok(!before.includes('local-test.invalid'))
        assert.match(before, /#\w{6}/)
        if (scenario !== 'keep') {
          await l('.review-route-again').waitFor()
          assert.equal(sent.length, 0)
          assert.ok(await confirm.isDisabled())
          assert.equal(actual.enabled, scenario !== 'off')
          const after = await describe()
          assert.ok(
            after.includes(
              scenario === 'off'
                ? zh
                  ? '沿用当前网络'
                  : 'Current network'
                : zh
                  ? '自定义代理'
                  : 'Custom proxy',
            ),
          )
          await l('.review-route-again').click()
        }
        await confirm.click()
        await l('.follow-up textarea').waitFor()
        assert.deepEqual(
          sent.map((x) => x.route),
          [
            scenario === 'off'
              ? 'direct'
              : scenario === 'change'
                ? 'secondary-test.invalid'
                : 'local-test.invalid',
          ],
        )
      } finally {
        await other.close()
      }
    }
    if (['undo', 'typing', 'key', 'copy'].includes(scenario)) assert.equal(sent.length, 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(external, [])
    console.log('PASS', locale, scenario)
  } finally {
    await context.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const cases = ['compare', 'off', 'change', 'keep', 'undo', 'typing', 'key', 'copy', 'follow']
    for (const scenario of cases)
      for (const locale of ['zh-CN', 'en-US']) {
        try {
          await check(browser, locale, 1280, true, scenario)
        } catch (e) {
          console.log('incomplete', scenario, locale, e.stack?.slice(0, 380))
          process.exitCode = 1
        }
      }
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
