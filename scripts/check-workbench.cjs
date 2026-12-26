// Run against the built workbench in an isolated profile. No provider or update traffic.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { chromium } = require('playwright-core')

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const ids = ['codex', 'agy', 'gemini', 'claude']
  const clients = ids.map((id) => ({ id, status: 'ready', models: [], verifiedModels: [], detail: '' }))
  const app = createApp({
    discover: async () => clients,
    invoke: async () => assert.fail('Unexpected provider request'),
  })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const url = 'http://127.0.0.1:' + app.address().port + '/'
    const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type())) errors.push(m.text())
    })
    await page.route('**/*', (route) => {
      if (route.request().url().startsWith(url)) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    await page.addInitScript((ids) => {
      if (localStorage.getItem('concentus:flows:v1')) return
      const history = ['first', 'second'].map((id, i) => ({
        id,
        prompt: id,
        time: Date.now() - i,
        mode: 'parallel',
        demo: true,
        steps: ids.map((provider) => ({ provider, model: '', instruction: '' })),
        results: ids.map((_, n) => ({ status: 'done', output: String.fromCharCode(65 + n).repeat(9000) })),
      }))
      localStorage.setItem('concentus:history:v1', JSON.stringify(history))
      localStorage.setItem(
        'concentus:flows:v1',
        JSON.stringify(
          ['', 'preset text'].map((prompt, i) => ({
            id: 'preset' + i,
            name: 'Fixture' + i,
            mode: 'single',
            demo: true,
            prompt,
            updatedAt: Date.now(),
            steps: [{ provider: 'codex', model: '' }],
          })),
        ),
      )
    }, ids)
    const l = (s) => page.locator(s)
    const reload = async () => {
      // Use the same close barrier as the desktop app. A draft may enter
      // storage only after the loopback service has cleared it.
      assert.equal(await page.evaluate(() => window.concentusFlushHistory()), true)
      await page.reload()
      await l('.service .on').waitFor({ state: 'attached' })
      assert.equal(page.url(), url)
      assert.match(await page.title(), /Concentus/)
      assert.equal(await l('vite-error-overlay, nextjs-portal').count(), 0)
    }
    const select = async (i) => {
      await l('.history-entry > button:first-child').nth(i).click()
      await l('.follow-up textarea').waitFor()
    }
    const openSettings = async () => {
      await l('.bottom button').click()
      await l('.draft-setting button[role=switch]').click()
    }
    await page.goto(url)
    await l('.service .on').waitFor({ state: 'attached' })
    // The favicon stays static. Only the visible sidebar plays Chorus.
    const icon = await l('link[rel="icon"]').getAttribute('href')
    assert.match(icon, /^\/assets\/mark-small-[\w-]+\.svg$/)
    const favicon = await page.request.get(new URL(icon, url).href)
    assert.equal(favicon.status(), 200)
    assert.doesNotMatch(await favicon.text(), /@keyframes|<animate/)
    const mark = l('.wordmark .chorus')
    assert.equal(await mark.isVisible(), true)
    const voices = mark.locator('path')
    assert.equal(await voices.count(), 3)
    const motion = () =>
      voices.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).animationName))
    assert.deepEqual(await motion(), ['none', 'none', 'none'])
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.waitForFunction(
      () => document.querySelector('.wordmark .chorus').getAnimations({ subtree: true }).length === 3,
    )
    const timings = await voices.evaluateAll((nodes) =>
      nodes.map((node) => {
        const animation = node.getAnimations()[0]
        const { delay, duration } = animation.effect.getTiming()
        animation.pause()
        animation.currentTime = delay + 0.18 * duration
        return [delay, duration, Math.round(new DOMMatrix(getComputedStyle(node).transform).m42 * 10)]
      }),
    )
    assert.deepEqual(timings, [
      [0, 3000, -34],
      [160, 3000, -41],
      [320, 3000, 34],
    ])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(
      () => !document.querySelector('.wordmark .chorus').getAnimations({ subtree: true }).length,
    )
    const firstColor = () =>
      mark
        .locator('stop')
        .first()
        .evaluate((node) => getComputedStyle(node).stopColor)
    assert.equal(await firstColor(), 'rgb(44, 180, 253)')
    await l('.bottom button').click()
    const theme = l('.settings-list > button[role=switch]')
    await theme.click()
    assert.equal(await firstColor(), 'rgb(87, 230, 255)')
    await theme.click()
    await page.keyboard.press('Escape')
    await reload()
    const composer = l('.task-home textarea')
    await composer.fill('unfinished task')
    const input = l('.follow-up textarea')
    await select(0)
    await input.fill('first draft')
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    assert.equal(await composer.inputValue(), 'unfinished task')
    await select(1)
    await input.fill('second draft')
    for (let i = 0; i < 10; i++) {
      await select(i % 2)
      assert.equal(await input.inputValue(), i % 2 ? 'second draft' : 'first draft')
    }
    await select(0)
    assert.equal(
      await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('concentus:draft:'))),
      false,
    )
    await openSettings()
    await page.keyboard.press('Escape')
    await l('.follow-context > details > summary').click()
    assert.equal(await l('.context-item').count(), 4)
    await l('.context-item').nth(1).locator('button').click()
    assert.equal(await l('.context-item input:checked').count(), 1)
    const expiry = () =>
      page.evaluate(() => JSON.parse(localStorage.getItem('concentus:draft:v1:compose')).expires)
    await page.waitForFunction(() =>
      localStorage.getItem('concentus:draft:v1:compose')?.includes('unfinished task'),
    )
    const expiryBefore = await expiry()
    await reload()
    assert.equal(await composer.inputValue(), 'unfinished task')
    assert.equal(await expiry(), expiryBefore)
    await page.getByRole('button', { name: '我的模型', exact: true }).click()
    await page.getByTitle('Fixture0', { exact: true }).click()
    assert.equal(await composer.inputValue(), 'unfinished task')
    await reload()
    assert.equal(await composer.inputValue(), 'unfinished task')
    await l('button[title="Fixture1"]').click()
    await page.getByRole('button', { name: '保留当前内容' }).click()
    assert.equal(await composer.inputValue(), 'unfinished task')
    await l('button[title="Fixture1"]').click()
    await page.getByRole('button', { name: '使用组合内容' }).click()
    assert.equal(await composer.inputValue(), 'preset text')
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    assert.equal(await composer.inputValue(), 'unfinished task')
    await select(1)
    assert.equal(await input.inputValue(), 'second draft')
    await select(0)
    assert.equal(await input.inputValue(), 'first draft')
    await l('.follow-context > details > summary').click()
    assert.equal(await l('.context-item input:checked').count(), 1)
    assert.ok(await l('.context-item').nth(1).locator('input').isChecked())
    const preview = await l('.context-item pre').textContent()
    assert.equal(preview, 'B'.repeat(9000))
    await openSettings()
    await l('.draft-setting .danger').click()
    await page.keyboard.press('Escape')
    await openSettings()
    await page.keyboard.press('Escape')
    assert.equal(
      await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('concentus:draft:v1:'))),
      false,
    )
    await reload()
    await select(0)
    assert.equal(await input.inputValue(), '')
    assert.equal(await l('.history-entry').count(), 2)
    const { workflow } = await import('../shared/workflow.mjs')
    const task = {
      id: 'trace',
      prompt: '分享草稿前要做什么？',
      time: Date.now(),
      mode: 'parallel',
      demo: false,
      language: 'zh',
      steps: ids.slice(0, 2).map((provider) => ({ provider, model: '' })),
      team: { lead: 0, reviewer: 1, live: true, rounds: 1, callBudget: 4 },
      results: [],
    }
    const quote = '先在本机预览差异'
    const answer = '预览后再分享。'
    await workflow(task, {
      signal: new AbortController().signal,
      emit: (event) => {
        task.results[event.index] = event
      },
      call: ({ index }) =>
        [
          '{"tasks":[{"id":1,"task":"核对差异"},{"id":2,"task":"检查范围"}]}',
          '建议' + quote + '，然后逐条确认。',
          '检查共享内容的范围。',
          '',
          '',
          answer +
            '\n<concentus-review>' +
            JSON.stringify([
              { kind: 'adopt', reason: '让用户先核对内容。', quote },
              { kind: 'open', reason: '实际权限还要复核。', quote: '检查共享内容的范围' },
            ]) +
            '</concentus-review>',
        ][index],
    })
    // Once migrated, localStorage is only a mirror. Add the real review via
    // the public import flow without disturbing the two original records.
    await l('.bottom button').click()
    await l('.storage-setting').click()
    await l('.local-store input[type=file]').setInputFiles({
      name: 'trace.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'concentus-history-v1', runs: [task] })),
    })
    await page.getByRole('button', { name: '确认导入', exact: true }).click()
    await l('.local-store [role=status]').filter({ hasText: '新增 1' }).waitFor()
    await reload()
    await select(0)
    assert.equal(
      await l('.final-answer .turn-response')
        .textContent()
        .then((s) => s.includes('<concentus-review>')),
      false,
    )
    await l('.review-trace > summary').click()
    assert.equal(await l('.trace-entry').count(), 2)
    await l('.trace-entry summary').first().click()
    assert.equal(await l('.trace-entry mark').first().textContent(), quote)
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出', exact: true }).click()
    const md = await require('node:fs/promises').readFile(await (await download).path(), 'utf8')
    assert.match(md, /协作依据/)
    assert.match(md, /href|#source-1/)
    assert.match(md, /id="source-1"/)
    assert.doesNotMatch(md, /<concentus-review>/)
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    await l('.language-switch').click()
    await l('.review-trace').filter({ hasText: 'Review evidence' }).waitFor()
    assert.match(await l('.review-trace').textContent(), /Review evidence/)
    assert.deepEqual(errors, [])
    console.log(
      'PASS drafts, presets, context preview, clearing, saved review evidence, export and mobile layout',
    )
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
}
check().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
