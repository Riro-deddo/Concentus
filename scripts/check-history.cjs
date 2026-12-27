const { chromium } = require('playwright-core')
const { once } = require('node:events')
const assert = require('node:assert/strict')
;(async () => {
  const { createApp } = await import('../server/http.mjs')
  let calls = 0,
    answer = '离线回答',
    hold,
    stream
  const errors = []
  const clients = ['codex', 'agy'].map((id) => ({
    id,
    status: 'ready',
    models: [],
    verifiedModels: [],
    detail: '',
  }))
  const app = createApp({
    discover: async () => clients,
    invoke: async ({ onDelta }) => {
      calls++
      if (stream) return stream(onDelta)
      if (hold) await hold
      return answer
    },
  })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port + '/'

    const seeded = {
      id: 'qa',
      time: Date.now(),
      mode: 'single',
      steps: [{ provider: 'codex', model: '' }],
      prompt: '旧任务仅作本机测试',
      results: [{ status: 'done', output: '原有记录仅供测试，此处不含用户信息。' }],
    }
    const stored = () => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')
    async function open(test, entries = [], viewport = { width: 1200, height: 820 }, locale = 'zh-CN') {
      const context = await browser.newContext({
        locale,
        viewport,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      })
      context.setDefaultTimeout(12000)
      context.on('weberror', (e) => errors.push([test, e.error().message]))
      context.on('console', (m) => {
        if (['error', 'warning'].includes(m.type())) errors.push([test, m.type(), m.text().slice(0, 180)])
      })
      await context.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
      const page = await context.newPage()
      // Keep the origin alive between writing the legacy store and loading the
      // app. A throwaway storageState page closes without verifying the write.
      // Never reseed on reload, which would mask a failed migration.
      if (entries.length) {
        const fixture = base + 'legacy-fixture'
        await page.route(
          fixture,
          (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
          {
            times: 1,
          },
        )
        await page.goto(fixture)
        const written = await page.evaluate((raw) => {
          const key = 'concentus:history:v1'
          localStorage.setItem(key, raw)
          return localStorage.getItem(key) === raw
        }, JSON.stringify(entries))
        assert.ok(written, test + ': legacy fixture must be readable before navigation')
      }
      return { context, page }
    }
    async function load(p) {
      await p.goto(base)
      await p.locator('.service .on').waitFor({ state: 'attached' })
      assert.equal(p.url(), base)
      assert.match(await p.title(), /Concentus/)
      assert.equal(await p.locator('vite-error-overlay,nextjs-portal').count(), 0)
    }
    async function submit(p) {
      await p.evaluate(() => {
        const key = 'concentus:flows:v1'
        localStorage.setItem(
          key,
          JSON.stringify([
            {
              id: 'test',
              updatedAt: Date.now(),
              name: '断点验收',
              steps: [{ provider: 'codex', model: '' }],
              mode: 'single',
              prompt: '验证这条任务能否正确保存',
              demo: false,
            },
          ]),
        )
        window.dispatchEvent(new StorageEvent('storage', { key }))
      })
      await p.getByTitle('断点验收', { exact: true }).click()
      await p.locator('button.send-task').click()
      await p.locator('dialog[open] .primary').click()
    }
    const button = (page, name) => page.getByRole('button', { name, exact: true })
    async function settings(page) {
      await page.locator('aside .bottom > button').click()
      await button(page, '本地存储').click()
      await page.locator('.local-store').waitFor()
    }
    for (const withDraft of [false, true]) {
      const results = [
        {
          ...seeded,
          id: 'qa2',
          thread: { parentId: 'qa', question: 'Issue UTC+08:00', turns: [] },
          prompt: 'Issue UTC+08:00',
        },
        seeded,
        { ...seeded, id: 'other', time: Date.now() - 6000 },
      ]
      const { context, page } = await open('linked', results)
      await page.evaluate(() => {
        localStorage.setItem('concentus:keep-drafts:v1', 'yes')
        for (const id of ['qa', 'qa2', 'other']) {
          const value = { mode: 'single', prompt: 'Draft ' + id, slots: [], selected: [], demo: false }
          localStorage.setItem(
            'concentus:draft:v1:follow:' + id,
            JSON.stringify({ value, expires: Date.now() + 86400000 }),
          )
        }
      })
      await load(page)
      await settings(page)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      await review.locator('.review-scope input').nth(0).check()
      if (withDraft) await review.locator('.review-scope input').nth(2).check()
      await button(review, '开始体检').click()
      await review
        .locator('.review-findings label')
        .filter({ hasText: '时区' })
        .first()
        .locator('input')
        .check()
      await review.getByLabel(/包括整段关联/).check()
      await button(review, '预览清理').click()
      const targets = await review.locator('.review-targets li').allTextContents()
      assert.ok(targets.every((label) => !label.includes('Draft ') && !label.includes('Issue UTC')))
      const drafts = targets.filter((label) => label.includes('追问草稿'))
      assert.equal(drafts.length, 2)
      assert.equal(
        new Set(drafts.map((label) => label.match(/追问草稿 #(\d+)/)?.[1]).filter(Boolean)).size,
        2,
      )
      assert.equal(
        new Set(drafts.map((label) => label.match(/来源 历史 #(\d+)/)?.[1]).filter(Boolean)).size,
        2,
      )
      assert.equal(
        drafts.every((label) => label.includes('体检范围外')),
        !withDraft,
      )
      await button(review, '永久删除所选内容').click()
      await review.getByText(/已核验本次操作/).waitFor()
      const remaining = await page.evaluate(() =>
        Object.keys(localStorage).filter((k) => k.startsWith('concentus:draft:v1:follow:')),
      )
      const kept = (await page.evaluate(stored)).map((x) => x.id)
      assert.deepEqual(kept, ['other'])
      assert.deepEqual(remaining, ['concentus:draft:v1:follow:other'])
      assert.equal(calls, 0)
      await review.locator('.cleanup-receipt summary').click()
      assert.deepEqual(
        await review.locator('.cleanup-receipt li').allTextContents(),
        targets.map((label) => '已删除 · ' + label),
      )
      await context.close()
    }
    {
      const before = calls
      const marker = 'synthetic-review-3310'
      const follow = {
        ...seeded,
        id: 'follow',
        prompt: 'Issue UTC+08:00',
        thread: { parentId: 'qa', question: 'turn', turns: [] },
        results: [{ status: 'done', output: 'Authorization: Bearer ' + marker }],
      }
      const { context, page } = await open('privacy-review', [follow, seeded, { ...seeded, id: 'keep' }])
      await load(page)
      let downloads = 0
      page.on('download', () => downloads++)
      await page.locator('.history-entry > button:first-child').first().click()
      await button(page, '导出').click()
      await page.getByText(/未导出。检测到凭据/).waitFor()
      await settings(page)
      await button(page, '导出全部历史').click()
      await page.getByText(/未导出。请先做本地隐私体检/).waitFor()
      assert.equal(downloads, 0)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      const chooser = page.waitForEvent('filechooser')
      await button(review, '选择导出文件').click()
      await (
        await chooser
      ).setFiles([
        {
          name: 'private-' + marker + '.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('<!-- concentus-task:v1 -->\nUTC+08:00'),
        },
        { name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from('ordinary file') },
      ])
      await button(review, '开始体检').click()
      await review
        .locator('.review-count')
        .filter({ hasText: /发现风险 1.*跳过文件 1/ })
        .waitFor()
      assert.ok(!(await review.innerText()).includes(marker))
      await button(review, '移除文件选择').click()
      await review.locator('.review-scope input').first().check()
      await button(review, '开始体检').click()
      await review
        .locator('.review-count')
        .filter({ hasText: /发现风险 1.*已检查 3/ })
        .waitFor()
      assert.ok(!(await review.innerText()).includes(marker))
      await review.locator('.review-findings label').filter({ hasText: '疑似凭据' }).locator('input').check()
      assert.equal(await review.locator('.review-count').getAttribute('role'), 'status')
      const chosen = await review.locator('.review-findings label:has(:checked)').innerText()
      await button(review, '预览清理').click()
      await review
        .locator('.review-confirm')
        .filter({ hasText: /永久删除任务 1/ })
        .waitFor()
      assert.equal((await page.evaluate(stored)).length, 3)
      const targets = review.locator('.review-targets li')
      assert.equal(await targets.count(), 1)
      assert.ok((await targets.innerText()).includes(chosen.match(/历史 #\d+/)[0]))
      await button(review, '返回').click()
      await review.getByLabel(/包括整段关联/).check()
      await button(review, '预览清理').click()
      await review
        .locator('.review-confirm')
        .filter({ hasText: /永久删除任务 2/ })
        .waitFor()
      assert.equal(await targets.count(), 2)
      assert.match(await review.locator('.review-targets').innerText(), /关联/)
      assert.ok(!(await review.innerText()).includes(marker))
      await button(review, '永久删除所选内容').click()
      await review.getByText(/已核验本次操作/).waitFor()
      assert.deepEqual(
        (await page.evaluate(stored)).map((r) => r.id),
        ['keep'],
      )
      assert.equal(calls, before)
      await context.close()
      console.log(
        'PASS file opt-in, counts-only review, single vs linked cleanup preview and unrelated records',
      )
    }
    {
      const record = { ...seeded, demo: false }
      const { context, page } = await open('unlinked-follow', [record])
      await page.evaluate(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await load(page)
      await page.locator('.history-entry > button:first-child').first().click()
      const key = 'concentus:draft:v1:follow:qa'
      const marker = 'private unlinked rehearsal'
      await page.locator('.follow-up textarea').fill(marker)
      await page.waitForFunction(
        ([key, marker]) => localStorage.getItem(key)?.includes(marker),
        [key, marker],
      )
      await settings(page)
      await page.evaluate((blocked) => {
        const original = Storage.prototype.removeItem
        Storage.prototype.removeItem = function (key, ...values) {
          if (key === blocked) throw new DOMException('Denied', 'SecurityError')
          return original.call(this, key, ...values)
        }
      }, key)
      await button(page, '清理已完成任务').click()
      await button(page, '确认清理').click()
      await page.locator('.local-store [role=status]').filter({ hasText: '未能核实 1 处' }).waitFor()
      await load(page)
      await settings(page)
      await page.locator('.review-pending').waitFor()
      const restore = async () => {
        await page.locator('.local-store input[type=file]').setInputFiles({
          name: 'archive.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({ format: 'concentus-history-v1', runs: [record] })),
        })
        await button(page, '确认导入').click()
      }
      await restore()
      await page.getByText(/已暂停合并/).waitFor()
      assert.deepEqual(await page.evaluate(stored), [])
      assert.ok((await page.evaluate((key) => localStorage.getItem(key), key)).includes(marker))
      await button(page, '复查未清理副本').click()
      await page.locator('.review-confirm .danger').click()
      await page.locator('.review-pending').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), null)
      await restore()
      await page.locator('.local-store [role=status]').filter({ hasText: '新增 1' }).waitFor()
      await load(page)
      await page.locator('.history-entry > button:first-child').first().click()
      assert.equal(await page.locator('.follow-up textarea').inputValue(), '')
      await context.close()
      console.log(
        'PASS unconfirmed draft cleanup survives restart, blocks accidental reattachment and retries',
      )
    }
    {
      const { context, page } = await open('file-order')
      await load(page)
      await settings(page)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      const chooser = page.waitForEvent('filechooser')
      await button(review, '选择导出文件').click()
      const span = 768 * 1024
      const marker = '<!-- concentus-task:v1 -->\n'
      await (
        await chooser
      ).setFiles([
        { name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from('other') },
        {
          name: 'private-qa-review.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(
            marker + ' '.repeat(span - marker.length - 4) + 'UTC+08:00\n' + 'z'.repeat(span * 2),
          ),
        },
        { name: 'broken.md', mimeType: 'text/markdown', buffer: Buffer.from([255]) },
      ])
      let unblock
      const waiting = new Promise((resolve) => {
        unblock = resolve
      })
      await page.route(
        '**/api/privacy-check',
        async (route) => {
          await waiting
          return route.abort().catch(() => {})
        },
        { times: 1 },
      )
      const first = page.waitForRequest('**/api/privacy-check')
      await button(review, '开始体检').click()
      await first
      await button(review, '取消体检').click()
      unblock()
      await review.getByText('已取消体检。').waitFor()
      assert.equal(await review.locator('.review-findings').count(), 0)
      let probes = 0
      page.on('request', (req) => {
        if (req.url().endsWith('/api/privacy-check') && req.postDataJSON().probe) probes++
      })
      await button(review, '开始体检').click()
      await review
        .locator('.review-count')
        .filter({ hasText: /发现风险 1.*已检查 1.*跳过文件 2/ })
        .waitFor()
      const items = review.locator('.review-item')
      assert.match(await items.nth(0).textContent(), /#1.*未识别/)
      assert.match(await items.nth(1).textContent(), /#2.*时区/)
      assert.match(await items.nth(2).textContent(), /#3.*UTF-8/)
      assert.doesNotMatch(await review.textContent(), /private-qa-review/)
      await button(items.nth(1), '查看文件名').click()
      assert.match(await items.nth(1).innerText(), /private-qa-review/)
      assert.equal(probes, 2)
      await context.close()
      console.log('PASS file order, skip reasons, local name reveal, cancellation and cross-slice markers')
    }
    {
      const { context, page } = await open('pending-categories', [seeded])
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await load(page)
      await settings(page)
      const keys = ['compose', 'follow:qa', 'workspace:private-qa'].map((id) => 'concentus:draft:v1:' + id)
      await page.evaluate((keys) => {
        const raw = JSON.stringify({
          expires: Date.now() + 86400000,
          value: { prompt: 'draft text UTC+08:00' },
        })
        for (const key of keys) localStorage.setItem(key, raw)
        const remove = Storage.prototype.removeItem
        Storage.prototype.removeItem = function (key) {
          if (keys.includes(key)) throw new DOMException('Denied', 'SecurityError')
          return remove.call(this, key)
        }
      }, keys)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      await review.locator('.review-scope').getByLabel('草稿').check()
      await button(review, '开始体检').click()
      const choices = review.locator('.review-findings input')
      for (let i = 0; i < 3; i++) await choices.nth(i).check()
      await button(review, '预览清理').click()
      await button(review, '永久删除所选内容').click()
      await page.locator('.review-pending').waitFor()
      const receipt = await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const db = indexedDB.open('concentus-history')
            db.onsuccess = () => {
              const q = db.result.transaction('history').objectStore('history').get('cleanup-pending:v1')
              q.onsuccess = () => {
                resolve(q.result)
                db.result.close()
              }
              q.onerror = () => reject(q.error)
            }
          }),
      )
      assert.deepEqual(receipt.kinds.sort(), ['compose', 'follow', 'workspace'])
      assert.deepEqual(Object.keys(receipt).sort(), ['counts', 'kinds', 'nonce'])
      assert.deepEqual(receipt.counts, { compose: 1, follow: 1, workspace: 1 })
      assert.doesNotMatch(JSON.stringify(receipt), /draft text|private-qa/)
      await load(page)
      await settings(page)
      await button(page, '复查未清理副本').click()
      await choices.nth(2).waitFor()
      assert.equal(await review.locator('.review-findings input:checked').count(), 0)
      await button(review, '预览清理').click()
      assert.ok(await button(review, '重新核验副本').isDisabled())
      await button(review, '返回').click()
      for (let i = 0; i < 3; i++) await choices.nth(i).check()
      await button(review, '预览清理').click()
      await page.evaluate(
        (key) =>
          localStorage.setItem(
            key,
            JSON.stringify({ expires: Date.now() + 86400000, value: { prompt: 'newer' } }),
          ),
        keys[0],
      )
      await button(review, '永久删除所选内容').click()
      await review.getByText(/数据或连接已变化/).waitFor()
      await button(page, '复查未清理副本').click()
      const rows = review.locator('.review-findings label')
      await rows
        .filter({ hasText: /工作区草稿/ })
        .locator('input')
        .check()
      await rows
        .filter({ hasText: /追问草稿/ })
        .locator('input')
        .check()
      await button(review, '预览清理').click()
      assert.ok(await button(review, '永久删除所选内容').isDisabled())
      await review.getByLabel(/保留未选中的 1 份/).check()
      await button(review, '永久删除所选内容').click()
      await review.getByText(/已保留未选草稿/).waitFor()
      await page.locator('.review-pending').waitFor({ state: 'detached' })
      const current = await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), keys)
      assert.match(current[0], /newer/)
      assert.deepEqual(current.slice(1), [null, null])
      await context.close()
      console.log(
        'PASS failed draft cleanup persists only categories and cannot acknowledge a stale or empty selection',
      )
    }
    for (const remove of [false, true]) {
      const row = {
        ...seeded,
        id: 'thread-01',
        demo: false,
        thread: { question: 'second', turns: [{ question: 'Earlier', answer: 'Old context' }] },
      }
      const { context, page } = await open('edit-and-clean-' + remove, [row])
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await load(page)
      await page.locator('.history-entry > button:first-child').first().click()
      await button(page, '重新编辑').click()
      await page.locator('.composer textarea').fill('Saved follow-up')
      await page.waitForFunction(() =>
        localStorage.getItem('concentus:draft:v1:compose')?.includes('Saved follow-up'),
      )
      await settings(page)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      await review.locator('.review-scope input').first().check()
      await review.locator('.review-scope').getByLabel('草稿').check()
      await button(review, '开始体检').click()
      await review
        .locator('.review-findings label')
        .filter({ hasText: /对话 1.*新建任务草稿/ })
        .waitFor()
      await review.locator('.review-findings input').first().check()
      await review.getByLabel(/包括整段/).check()
      await button(review, '预览清理').click()
      if (remove) await review.getByLabel(/同时删除关联的新建任务草稿/).check()
      await button(review, '永久删除所选内容').click()
      await review.getByText(/已核验本次操作/).waitFor()
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('concentus:draft:v1:compose')))
      if (remove) assert.equal(stored, null)
      else {
        assert.equal(stored.value.context, 'independent')
        assert.equal(stored.value.source, undefined)
        assert.equal(stored.value.draft.answerSelection, undefined)
      }
      await page.locator('.local-store input[type=file]').setInputFiles({
        name: 'archive.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'concentus-history-v1', runs: [row] })),
      })
      await button(page, '确认导入').click()
      await page.locator('.local-store [role=status]').filter({ hasText: '新增 1' }).waitFor()
      await load(page)
      assert.equal(await page.getByRole('button', { name: /改为独立任务/ }).count(), 0)
      assert.equal(await page.locator('.composer textarea').inputValue(), remove ? '' : 'Saved follow-up')
      await context.close()
      console.log('PASS edited follow-up is never relinked after import', remove ? 'deleted' : 'detached')
    }
    {
      const { context, page } = await open('storage-unavailable-at-send')
      await page.addInitScript(() => {
        const open = indexedDB.open.bind(indexedDB)
        indexedDB.open = (name, ...args) => {
          if (name === 'concentus-history' && !window.storageReady)
            throw new DOMException('History unavailable', 'UnknownError')
          return open(name, ...args)
        }
      })
      const before = calls
      await load(page)
      await page.evaluate(() => {
        new MutationObserver(() => {
          if (document.querySelector('.page-results')) window.leftEditor = true
        }).observe(document.body, { childList: true, subtree: true })
      })
      await submit(page)
      await page.getByText(/无法打开本地任务记录/).waitFor()
      assert.equal(await page.evaluate(() => !!window.leftEditor), false)
      assert.equal(await page.locator('.composer textarea').inputValue(), '验证这条任务能否正确保存')
      assert.equal(calls, before)
      await page.evaluate(() => {
        window.storageReady = true
      })
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await page.locator('.follow-up').waitFor()
      assert.equal(calls, before + 1)
      await context.close()
      console.log('PASS unavailable storage keeps the editor in place until an explicit retry')
    }
    {
      const { context, page } = await open('reading-a-stream')
      const gate = Promise.withResolvers()
      const before = calls
      const body = '测试逐段显示的长回答。\n'.repeat(60)
      const extra = '阅读时收到新的段落。\n'.repeat(10)
      const feed = page.locator('.chat-scroll')
      const next = page.locator('.follow-up textarea')
      try {
        await load(page)
        await submit(page)
        await next.fill('请继续解释')
        stream = async (write) => {
          write(body)
          await gate.promise
          write(extra)
          return body + extra
        }
        await next.press('Enter')
        await page.locator('dialog[open] .primary').click()
        await page.locator('.chat-latest [data-streaming]').filter({ hasText: '测试逐段' }).waitFor()
        assert.equal(await page.locator('.chat-flow .user-message').count(), 2)
        await page.waitForFunction(() => {
          const el = document.querySelector('.chat-scroll')
          return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop < 32
        })
        await feed.evaluate((el) => {
          el.scrollTop = 64
        })
        const jump = page.locator('.chat-jump')
        await jump.waitFor()
        gate.resolve()
        await next.waitFor()
        assert.equal(await feed.evaluate((el) => el.scrollTop), 64)
        await jump.click()
        assert.ok(await feed.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2))
        await page.locator('.expand-turns').click()
        assert.equal(await page.locator('.history-turns .history-entry').count(), 2)
        assert.equal(calls, before + 2)
      } finally {
        gate.resolve()
        stream = undefined
        await context.close()
      }
      console.log('PASS follow-up grouping and reading position during streamed replies')
    }
    {
      const before = calls
      const shared = 'A shared line of text.\n'.repeat(100)
      const texts = ['20', '30', '40'].map(
        (fee, i) =>
          shared +
          `每人活动费用为 ${fee} 元。\n请提前报名。\n本次活动的集合地点是${i ? '图书馆' : '体育馆'}。\n`,
      )
      const comparison = {
        ...seeded,
        mode: 'parallel',
        steps: ['codex', 'agy', 'gemini'].map((provider) => ({ provider, model: '' })),
        results: texts.map((output) => ({ status: 'done', output })),
      }
      const { context, page } = await open('show-long-difference', [comparison])
      await load(page)
      await page.locator('.history-entry > button:first-child').click()
      const trigger = button(page, '查看差异')
      await trigger.scrollIntoViewIfNeeded()
      const scrollBefore = await page.locator('.chat-scroll').evaluate((el) => el.scrollTop)
      await trigger.click()
      const diff = page.locator('dialog[open] .answer-diff')
      const picker = diff.locator('.diff-pair')
      await picker.waitFor()
      assert.ok(
        await picker.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return box.top >= 0 && box.bottom <= innerHeight
        }),
      )
      assert.equal(await button(diff, '只看差异').getAttribute('aria-pressed'), 'true')
      assert.equal(await diff.locator('.diff-row[data-kind=same]:visible').count(), 0)
      const current = diff.locator('.diff-row[aria-current=true]')
      const fee = current.locator('.diff-cell mark')
      await current.waitFor()
      assert.deepEqual(await fee.allTextContents(), ['20', '30'])
      await button(diff, '下一处差异').click()
      assert.match(await current.textContent(), /图书馆/)
      await button(diff, '全部内容').click()
      assert.match(await current.textContent(), /图书馆/)
      assert.ok(
        await current.evaluate((el) => {
          const item = el.getBoundingClientRect(),
            area = el.closest('.diff-feed').getBoundingClientRect()
          return item.top >= area.top - 1 && item.bottom <= area.bottom + 1
        }),
      )
      assert.equal(await page.locator('.chat-scroll').evaluate((el) => el.scrollTop), scrollBefore)
      await button(diff, '只看差异').click()
      await button(diff, '上一处差异').click()
      assert.deepEqual(await fee.allTextContents(), ['20', '30'])
      const numbers = button(diff, '只看数字变化')
      await numbers.click()
      assert.equal(await numbers.getAttribute('aria-pressed'), 'true')
      assert.equal(await diff.locator('.diff-row[data-kind=changed]:visible').count(), 1)
      assert.deepEqual(await fee.allTextContents(), ['20 元', '30 元'])
      await numbers.click()
      await button(diff, '全部内容').click()
      assert.match(await diff.locator('.diff-row[data-kind=same]').first().textContent(), /A shared line/)
      await picker.getByLabel('对比回答').selectOption('2')
      await button(picker, '交换回答').click()
      assert.equal(await picker.getByLabel('基准回答').inputValue(), '2')
      await button(diff, '原文').click()
      const originals = diff.locator('.diff-source pre')
      await originals.first().waitFor()
      assert.deepEqual(await originals.allTextContents(), [texts[2], texts[0]])
      await page.setViewportSize({ width: 390, height: 844 })
      await button(diff, '只看差异').click()
      await current.waitFor()
      assert.deepEqual(await fee.allTextContents(), ['40', '20'])
      assert.ok(await diff.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await page.keyboard.press('Escape')
      await diff.waitFor({ state: 'detached' })
      assert.ok(await trigger.evaluate((el) => el === document.activeElement))
      assert.equal(calls, before)
      await context.close()
      console.log('PASS local answer comparison, filters, navigation, originals, narrow layout and focus')
    }
    {
      const { context, page } = await open('stale-clear', [seeded])
      await load(page)
      const other = await context.newPage()
      await load(other)
      await page.locator('aside nav button').nth(2).click()
      await button(page, '清空历史').click()
      await submit(other)
      await other.locator('.follow-up').waitFor()
      assert.equal((await page.evaluate(stored)).length, 2)
      await page.locator('dialog[open] .danger').click()
      await page.getByText(/历史已更新/).waitFor()
      assert.equal((await page.evaluate(stored)).length, 2)
      await context.close()
      console.log('PASS stale window cannot clear a newly saved task')
    }
    {
      const { context, page } = await open('draft-race')
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await load(page)
      await page.locator('.composer textarea').fill('first draft')
      await page.waitForFunction(() =>
        localStorage.getItem('concentus:draft:v1:compose')?.includes('first draft'),
      )
      const other = await context.newPage()
      await load(other)
      await other.locator('.composer textarea').fill('other draft')
      await other.waitForFunction(() =>
        localStorage.getItem('concentus:draft:v1:compose')?.includes('other draft'),
      )
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await page.locator('.follow-up').waitFor()
      await load(other)
      assert.equal(await other.locator('.composer textarea').inputValue(), 'other draft')
      await context.close()
      console.log('PASS submitting in one window keeps another draft')
    }
    for (const follow of [false, true]) {
      const { context, page } = await open('conflicting-drafts', [seeded], undefined, 'en-US')
      if (follow)
        await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
      const key = 'concentus:draft:v1:' + (follow ? 'follow:qa' : 'compose')
      const prefix = 'concentus:draft:v1:compose:conflict:'
      const input = (p) => p.locator(follow ? '.follow-up textarea' : '.composer textarea')
      async function ready(p) {
        await load(p)
        if (follow) await p.locator('.history-entry > button:first-child').first().click()
        await input(p).waitFor()
      }
      async function type(p, text) {
        await input(p).fill(text)
        await p.waitForFunction(([k, v]) => localStorage.getItem(k)?.includes(v), [key, text])
      }
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await ready(page)
      await type(page, 'shared baseline')
      const other = await context.newPage()
      await ready(other)
      assert.equal(await input(other).inputValue(), 'shared baseline')
      await type(page, 'version from first page')
      const expiry = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).expires, key)
      await type(other, 'version from second page')
      await type(other, 'second page updated')
      await ready(page)
      assert.equal(await input(page).inputValue(), 'second page updated')
      await page.locator('.pending-work-link').click()
      const copy = page.locator('.pending-item').filter({ hasText: 'Conflict copy' })
      await copy.waitFor()
      assert.doesNotMatch(await copy.innerText(), /version from first page/)
      await copy.locator('.draft-conflict button').click()
      assert.deepEqual(await copy.locator('textarea').evaluateAll((els) => els.map((el) => el.value)), [
        'version from first page',
        'second page updated',
      ])
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        copy.locator('.pending-export').click(),
      ])
      const exported = await require('node:fs/promises').readFile(await download.path(), 'utf8')
      assert.match(exported, /version from first page/)
      assert.doesNotMatch(exported, /second page updated|原有记录仅供测试/)
      const copies = await page.evaluate(
        (prefix) =>
          Object.keys(localStorage)
            .filter((k) => k.startsWith(prefix))
            .map((k) => JSON.parse(localStorage.getItem(k))),
        prefix,
      )
      assert.equal(copies.length, 1)
      assert.equal(copies[0].expires, expiry)
      if (follow) {
        assert.equal(copies[0].value.source, 'qa')
        assert.doesNotMatch(JSON.stringify(copies), /原有记录仅供测试/)
      }
      await copy.locator('.pending-return').click()
      await page.locator('.composer textarea').first().waitFor()
      assert.equal(await page.locator('.composer textarea').first().inputValue(), 'version from first page')
      // Clearing on one page invalidates writers in the other. A later opt-in
      // and navigation must not materialize either previously cleared copy.
      const drafts = () => Object.keys(localStorage).filter((k) => k.startsWith('concentus:draft:v1:'))
      await other.evaluate(() => {
        window.addEventListener('concentus:drafts-cleared', () => (window.cleared = true), { once: true })
      })
      await page.locator('aside .bottom > button').click()
      const toggle = page.locator('.draft-setting [role=switch]')
      await toggle.click()
      await page.getByRole('button', { name: 'Turn off and clear', exact: true }).click()
      await other.waitForFunction(() => window.cleared)
      assert.deepEqual(await other.evaluate(drafts), [])
      await toggle.click()
      await other.waitForFunction(() => localStorage.getItem('concentus:keep-drafts:v1') === 'yes')
      await other.getByRole('button', { name: 'New task', exact: true }).first().click()
      await other.evaluate(() => window.concentusFlushHistory())
      assert.deepEqual(await other.evaluate(drafts), [])
      await context.close()
      console.log(
        'PASS concurrent edits preserve two checked versions, expiry and recovery, follow-up =',
        follow,
      )
    }
    for (const follow of [false, true]) {
      const { context, page } = await open('draft-materials', [seeded], undefined, 'en-US')
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      const l = (s) => page.locator(s)
      const input = l(follow ? '.follow-up textarea' : '.composer textarea')
      async function reopen() {
        await load(page)
        if (follow) await l('.history-entry > button:first-child').first().click()
        await input.waitFor()
      }
      await reopen()
      await l('.add-material').first().click()
      await page.getByRole('button', { name: 'Quote web text', exact: true }).click()
      await l('.material-entry textarea').fill('private card only')
      await l('.material-panel .primary').click()
      await l('.material-card select').first().selectOption({ index: 1 })
      await input.fill('keep this input')
      await page.waitForFunction(() => JSON.stringify(localStorage).includes('missingCards'))
      assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /private card only/)
      await l('.pending-work-link').click()
      await l('.draft-recovery').filter({ hasText: 'Re-add' }).waitFor()
      await page.keyboard.press('Escape')
      await reopen()
      await l('.draft-readd').waitFor()
      assert.equal(await input.inputValue(), 'keep this input')
      assert.equal(await l('.material-card').count(), 0)
      await l('.draft-readd button').click()
      await l('.draft-readd').waitFor({ state: 'hidden' })
      await context.close()
      console.log('PASS assigned web card omitted and reattachment explained, follow-up =', follow)
    }
    calls = 0
    async function simulateFinalWriteFailure(page) {
      await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (v, ...args) {
          if (typeof v === 'string' && JSON.parse(v)[0]?.results[0].status === 'done')
            throw new DOMException('Quota', 'QuotaExceededError')
          return put.call(this, v, ...args)
        }
        window.restoreStorage = () => {
          IDBObjectStore.prototype.put = put
        }
      })
      await submit(page)
      await page.locator('[data-result-unsaved] .save-warning').waitFor()
    }
    {
      const { context, page } = await open('mid-write')
      await load(page)
      await simulateFinalWriteFailure(page)
      assert.equal(await page.evaluate(() => window.concentusFlushHistory()), false)
      assert.equal(await page.locator('[data-task-active]').count(), 0)
      await page.locator('aside nav button').first().click()
      await page.evaluate(() => window.restoreStorage())
      await button(page, '重试保存').click()
      await page.locator('[data-result-unsaved]').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.concentusFlushHistory()), true)
      assert.equal(calls, 1)
      await load(page)
      assert.equal((await page.evaluate(stored))[0].results[0].output, answer)
      console.log('PASS final-write failure, protected navigation, retry without another call')
      await context.close()
    }
    {
      const { context, page } = await open('concurrent-delete', [seeded])
      await load(page)
      await page.locator('.history-entry > button:first-child').first().click()
      await page.locator('.follow-up textarea').waitFor()
      const second = await context.newPage()
      await load(second)
      await second.locator('.history-entry').first().hover()
      await second.locator('.history-entry .side-remove').first().click()
      await second.locator('dialog[open] .danger').click()
      await page.locator('.follow-up textarea').waitFor({ state: 'detached' })
      assert.equal(await page.getByText(seeded.results[0].output, { exact: true }).count(), 0)
      assert.deepEqual(await page.evaluate(stored), [])
      await context.close()
      console.log('PASS removal closes the other window’s stale detail view')
    }
    {
      const { context, page } = await open('incompatible', [seeded])
      await load(page)
      await page.evaluate(async (row) => {
        const req = indexedDB.open('concentus-history', 1)
        const db = await new Promise((y, n) => {
          req.onsuccess = () => y(req.result)
          req.onerror = n
        })
        const tx = db.transaction('history', 'readwrite')
        tx.objectStore('history').put(JSON.stringify([row, { id: 'incompatible' }]), 'current')
        await new Promise((y, n) => {
          tx.oncomplete = y
          tx.onabort = n
        })
        db.close()
      }, seeded)
      await load(page)
      await submit(page)
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem('concentus:history:v1'))[0]?.results[0]?.status === 'done' &&
          !document.querySelector('[data-task-active]') &&
          document.querySelector('.follow-up'),
      )
      const rows = await page.evaluate(stored)
      assert.equal(rows.length, 2)
      assert.deepEqual(rows[1], seeded)
      await load(page)
      await settings(page)
      await button(page, '导出隔离记录').waitFor()
      const download = page.waitForEvent('download')
      await button(page, '导出全部历史').click()
      const file = await download
      const raw = await require('node:fs/promises').readFile(await file.path())
      assert.deepEqual(JSON.parse(raw).runs, rows)
      await button(page, '清理已完成任务').click()
      await button(page, '确认清理').click()
      await page.locator('.local-store [role=status]').filter({ hasText: '清理完成' }).waitFor()
      assert.deepEqual(await page.evaluate(stored), [])
      const restore = async (buffer) => {
        await page
          .locator('.local-store input[type=file]')
          .setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer })
      }
      await restore(
        Buffer.from(
          JSON.stringify({
            format: 'concentus-history-v1',
            runs: [seeded, { ...seeded, id: 'bad', results: [{ status: 'done', final: {} }] }],
          }),
        ),
      )
      await page.locator('.local-store [role=status]').filter({ hasText: '未导入' }).waitFor()
      assert.deepEqual(await page.evaluate(stored), [])
      await restore(raw)
      assert.deepEqual(await page.evaluate(stored), [])
      await button(page, '确认导入').click()
      await page.locator('.local-store [role=status]').filter({ hasText: '新增 2' }).waitFor()
      assert.deepEqual(await page.evaluate(stored), rows)
      assert.equal(calls, 2)
      await context.close()
      console.log(
        'PASS corrupt row isolation, backup, cleanup, invalid import rejection and restore without dispatch',
      )
    }
    {
      const pending = Array.from({ length: 19 }, (_, i) => ({
        ...seeded,
        id: 'task-' + i,
        mode: 'parallel',
        demo: false,
        prompt: 'pending ' + i,
        interrupted: true,
        hiddenFromRecent: true,
        steps: [
          { provider: 'codex', model: '' },
          { provider: 'agy', model: '' },
        ],
        results: [
          { status: 'done', output: 'saved '.repeat(15650) },
          { status: 'stopped', attempted: true },
        ],
      }))
      answer = 'sample output '.repeat(2300)
      const { context, page } = await open('large', pending)
      await load(page)
      const migrated = await page.evaluate(database)
      assert.deepEqual(
        migrated.rows.map((row) => row.id),
        pending.map((row) => row.id),
      )
      assert.deepEqual(migrated.rows, pending)
      const mirrorSize = () => localStorage.getItem('concentus:history:v1')?.length ?? null
      assert.equal(await page.evaluate(mirrorSize), null, 'large mirror removed after initial migration')
      await submit(page)
      await page.locator('.follow-up').waitFor()
      await load(page)
      assert.equal(await page.evaluate(mirrorSize), null, 'large mirror absent after reload')
      await settings(page)
      const dl = page.waitForEvent('download')
      await button(page, '导出全部历史').click()
      const all = JSON.parse(await require('node:fs/promises').readFile(await (await dl).path(), 'utf8')).runs
      assert.equal(all[0].results[0].output, answer)
      assert.deepEqual(all.slice(1), pending)
      await context.close()
      console.log('PASS 19 open checkpoints plus a result beyond the legacy size limit')
    }
    {
      const { context, page } = await open('blocked')
      await page.addInitScript(() =>
        Object.defineProperty(window, 'localStorage', {
          get() {
            throw new DOMException('Site storage unavailable', 'SecurityError')
          },
        }),
      )
      await load(page)
      await page.locator('.composer textarea').waitFor()
      await context.close()
      console.log('PASS storage blocked without blank screen')
    }
    {
      const { context, page } = await open('narrow', [seeded], { width: 360, height: 720 })
      await load(page)
      await page.locator('.composer textarea').fill('确认按钮应在首屏可见')
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').waitFor()
      assert.equal(
        await page.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            document.querySelector('dialog[open] .primary').getBoundingClientRect().bottom <= innerHeight,
        ),
        true,
      )
      await context.close()
      console.log('PASS narrow confirmation footer')
    }
    {
      const fs = require('node:fs/promises')
      const { join } = require('node:path')
      const dir = await fs.mkdtemp(join(require('node:os').tmpdir(), 'concentus-history-check-'))
      const { context, page } = await open('split-archive')
      context.setDefaultTimeout(90000)
      const before = calls
      try {
        await load(page)
        await settings(page)
        const field = page.locator('.local-store input[type=file]')
        // Exercise real file import, not fabricated database keys. Each legacy
        // file is under 64 MiB, while the combined backup is over 100 MiB.
        for (let part = 0; part < 4; part++) {
          const steps = Array.from({ length: 6 }, (_, n) => ({ provider: 'codex', model: 'fixture' + n }))
          const runs = Array.from({ length: 5 }, (_, index) => ({
            ...seeded,
            id: 'long-' + part + '-' + index,
            mode: 'parallel',
            steps,
            time: Date.now() - part * 10000 - index,
            prompt: '长任务 ' + part + '-' + index,
            results: steps.map((_, n) => ({
              status: 'done',
              output: 'A'.repeat(890000) + '市场调研' + part + '-' + index + '-' + n,
            })),
          }))
          const path = join(dir, 'history-' + part + '.json')
          await fs.writeFile(path, JSON.stringify({ format: 'concentus-history-v1', runs }))
          await field.setInputFiles(path)
          await button(page, '确认导入').click()
          await page.waitForFunction(
            (n) => document.querySelector('.local-store dd')?.textContent === String(n),
            (part + 1) * 5,
          )
        }
        const exportFile = async () => {
          const pending = page.waitForEvent('download')
          await button(page, '导出全部历史').click()
          const file = await pending
          await page.locator('.local-store [role=status]').filter({ hasText: '已校验 20' }).waitFor()
          return file.path()
        }
        const first = await exportFile()
        assert.ok((await fs.stat(first)).size > 100 * 1024 * 1024)
        await button(page, '清理已完成任务').click()
        await button(page, '确认清理').click()
        await page.locator('.local-store [role=status]').filter({ hasText: '清理完成' }).waitFor()
        await field.setInputFiles(first)
        await button(page, '确认导入').click()
        await page.locator('.local-store [role=status]').filter({ hasText: '新增 20' }).waitFor()
        await load(page)
        await settings(page)
        const second = await exportFile()
        const sum = async (path) => {
          const hash = require('node:crypto').createHash('sha256')
          for await (const bytes of require('node:fs').createReadStream(path)) hash.update(bytes)
          return hash.digest('hex')
        }
        assert.equal(await sum(second), await sum(first))
        assert.equal(calls, before)
        await load(page)
        await page.locator('aside nav button').nth(2).click()
        await page.locator('.history-search input').fill('市场调研2-1-4')
        await page.locator('.history-excerpt mark').waitFor()
        assert.equal(await page.locator('.history-item').count(), 1)
        await load(page)
        await page.evaluate(() => {
          window.bodyWrites = []
          const put = IDBObjectStore.prototype.put
          IDBObjectStore.prototype.put = function (v, k, ...args) {
            if (typeof v === 'string') window.bodyWrites.push(v.length)
            return put.call(this, v, k, ...args)
          }
        })
        answer = '新的回答'
        await submit(page)
        await page.locator('.follow-up').waitFor()
        assert.equal(calls, before + 1)
        const writes = await page.evaluate(() => window.bodyWrites)
        assert.ok(writes.length > 0 && Math.max(...writes) < 10000)
        await load(page)
        await page.locator('.history-entry > button:first-child').first().click()
        await page.getByText(answer, { exact: true }).first().waitFor()
        console.log(
          'PASS 100+ MiB legacy import, verified volumes, byte-identical restore, lazy search and incremental saves',
        )
      } finally {
        await context.close()
        await fs.rm(dir, { recursive: true, force: true })
      }
    }
    {
      const { context, page } = await open('migration-failure')
      await load(page)
      const inspect = async (row) => {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('concentus-history', 1)
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        })
        const tx = db.transaction('history', row ? 'readwrite' : 'readonly')
        const table = tx.objectStore('history')
        if (row) table.put(JSON.stringify([row]), 'current')
        const legacy = table.get('current')
        const keys = table.getAllKeys()
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve
          tx.onabort = () => reject(tx.error)
        })
        db.close()
        return [JSON.parse(legacy.result ?? 'null'), keys.result]
      }
      await page.evaluate(inspect, seeded)
      await page.addInitScript(() => {
        if (sessionStorage.getItem('retry')) return
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (v, k) {
          if (k === 'index:v2') throw new DOMException('quota', 'QuotaExceededError')
          return put.call(this, v, k)
        }
      })
      await load(page)
      assert.deepEqual(await page.evaluate(inspect), [[seeded], ['current']])
      await settings(page)
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        button(page, '导出全部历史').click({ timeout: 4000 }),
      ])
      const bytes = await require('node:fs/promises').readFile(await file.path())
      assert.deepEqual(JSON.parse(bytes).runs, [seeded])
      assert.deepEqual(await page.evaluate(inspect), [[seeded], ['current']])
      await page.evaluate(() => sessionStorage.setItem('retry', '1'))
      await load(page)
      const [old, keys] = await page.evaluate(inspect)
      assert.equal(old, null)
      assert.equal(keys.length, 2)
      assert.ok(keys.includes('index:v2') && keys.some((k) => k.startsWith('task:')))
      assert.deepEqual(await page.evaluate(stored), [seeded])
      await context.close()
      console.log('PASS migration quota rollback, read-only export and clean retry')
    }
    const readDownload = async (page, launch) => {
      const [file] = await Promise.all([page.waitForEvent('download'), launch()])
      return require('node:fs/promises').readFile(await file.path(), 'utf8')
    }
    const backupRows = async (page) => {
      const raw = await readDownload(page, () => button(page, '导出全部历史').click())
      return JSON.parse(raw).runs
    }
    {
      const { context, page } = await open('localstorage-migration', [seeded])
      await page.addInitScript(() => {
        const put = IDBObjectStore.prototype.put
        window.rejectedMigrations = 0
        IDBObjectStore.prototype.put = function (v, k) {
          if (k === 'index:v2') {
            window.rejectedMigrations++
            throw new DOMException('quota', 'QuotaExceededError')
          }
          return put.call(this, v, k)
        }
      })
      await load(page)
      await settings(page)
      const attempts = await page.evaluate(() => window.rejectedMigrations)
      assert.ok(attempts > 0)
      assert.deepEqual(await backupRows(page), [seeded])
      assert.equal(await page.evaluate(() => window.rejectedMigrations), attempts)
      assert.deepEqual(await page.evaluate(stored), [seeded])
      await context.close()
      console.log('PASS localStorage-only migration failure still allows a read-only verified export')
    }
    {
      const { context, page } = await open('unavailable-database', [seeded])
      await page.addInitScript(() =>
        Object.defineProperty(window, 'indexedDB', {
          get() {
            throw new DOMException('blocked', 'SecurityError')
          },
        }),
      )
      await load(page)
      await settings(page)
      assert.deepEqual(await backupRows(page), [seeded])
      await page.locator('.local-store [role=status]').filter({ hasText: '可能不完整' }).waitFor()
      assert.deepEqual(await page.evaluate(stored), [seeded])
      await context.close()
      console.log('PASS unavailable IndexedDB exports only the visible legacy copy with a warning')
    }
    const parent = {
      ...seeded,
      id: 'parent',
      mode: 'parallel',
      prompt: 'parent-task',
      steps: clients.map((c) => ({ provider: c.id, model: '' })),
      results: [{ status: 'done', output: 'first result retained' }, { status: 'stopped' }],
      interrupted: true,
      resumedBy: 'child',
    }
    const child = {
      ...parent,
      id: 'child',
      prompt: 'child-task',
      interrupted: false,
      resumedBy: undefined,
      time: Date.now() + 1000,
      results: [
        { ...parent.results[0], carried: true },
        { status: 'done', output: 'child output' },
      ],
    }
    const large = { ...seeded, id: 'large', results: [{ status: 'done', output: 'z'.repeat(350000) }] }
    const entry = (page, prompt) => page.locator('.history-entry').filter({ hasText: prompt })
    {
      const { context, page } = await open('parent-details', [child, parent, large])
      await load(page)
      await entry(page, parent.prompt).locator('button').first().click()
      const answerText = page.getByText(parent.results[0].output, { exact: true }).first()
      await answerText.waitFor()
      await entry(page, child.prompt).hover()
      await entry(page, child.prompt).locator('.side-remove').click()
      await page.locator('dialog[open] .danger').click()
      await entry(page, child.prompt).waitFor({ state: 'detached' })
      const download = await readDownload(page, () =>
        page.locator('.conversation .tools > button').last().click(),
      )
      assert.ok(download.includes(parent.results[0].output))
      assert.ok(await answerText.isVisible())
      await load(page)
      await entry(page, parent.prompt).locator('button').first().click()
      await answerText.waitFor()
      await context.close()
      console.log('PASS removing a continuation keeps parent details and Markdown export intact')
    }
    {
      const pending = Array.from({ length: 20 }, (_, i) => ({
        ...parent,
        id: 'pending' + i,
        prompt: 'open' + i,
        resumedBy: undefined,
        time: Date.now() - 10000 - i,
      }))
      const { context, page } = await open('checkpoint-full', [child, parent, ...pending])
      await load(page)
      await settings(page)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      await review.locator('.review-scope input').first().check()
      await button(review, '开始体检').click()
      await review.locator('.review-findings input').first().check()
      await button(review, '预览清理').click()
      await review.getByText(/重新开放断点 1.*清理后断点 21/).waitFor()
      assert.ok(await button(review, '永久删除所选内容').isDisabled())
      await button(review, '返回').click()
      await review.getByLabel(/包括整段/).check()
      await button(review, '预览清理').click()
      assert.ok(await button(review, '永久删除所选内容').isEnabled())
      assert.equal((await page.evaluate(stored)).length, 22)
      await context.close()
      console.log('PASS preview prevents reopening the 21st checkpoint without deleting anything')
    }
    {
      const { context, page } = await open('privacy-review-parent', [child, parent, large])
      await load(page)
      await settings(page)
      const review = page.locator('.local-review')
      await review.locator('summary').click()
      await review.locator('.review-scope input').first().check()
      await button(review, '开始体检').click()
      await review.locator('.review-findings input').first().check()
      await button(review, '预览清理').click()
      await button(review, '永久删除所选内容').click()
      await review.getByText(/已核验本次操作/).waitFor()
      await load(page)
      await entry(page, parent.prompt).locator('button').first().click()
      await page.getByText(parent.results[0].output, { exact: true }).first().waitFor()
      assert.equal(await entry(page, child.prompt).count(), 0)
      await context.close()
      console.log('PASS selective review cleanup hydrates the retained continuation parent')
    }
    async function database(options = {}) {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('concentus-history', 1)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const tx = db.transaction('history', options.damage || options.old ? 'readwrite' : 'readonly')
      const table = tx.objectStore('history')
      const index = table.get('index:v2')
      const rows = []
      const versions = []
      index.onsuccess = () => {
        if (options.old) {
          const raw = JSON.stringify([options.old])
          const version = 'v303'
          table.clear()
          table.put(raw, 'task:' + version + ':0')
          table.put(
            {
              revision: version,
              rows: [
                {
                  head: { ...options.old, results: [{ status: 'done' }] },
                  version,
                  parts: 1,
                  bytes: new Blob([raw]).size - 2,
                },
              ],
            },
            'index:v2',
          )
          return
        }
        for (const row of index.result.rows) {
          versions.push(row.version)
          if (row.head.id === options.damage) {
            table.delete('task:' + row.version + ':0')
            continue
          }
          const pieces = []
          for (let i = 0; i < row.parts; i++) {
            const req = table.get('task:' + row.version + ':' + i)
            req.onsuccess = () => {
              pieces.push(req.result)
              if (i + 1 === row.parts) rows.push(JSON.parse(pieces.join(''))[0])
            }
          }
        }
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      db.close()
      return { rows, versions }
    }
    {
      const { context, page } = await open('v303-index')
      await load(page)
      await page.evaluate(database, { old: large })
      await load(page)
      await settings(page)
      assert.deepEqual(await backupRows(page), [large])
      assert.deepEqual((await page.evaluate(database)).versions, ['v303'])
      await context.close()
      console.log('PASS reading a v0.30.3 task index without rewriting the body')
    }
    {
      const { context, page } = await open('missing-child', [child, parent, seeded])
      await load(page)
      await page.evaluate(database, { damage: child.id })
      await load(page)
      await settings(page)
      const rows = await backupRows(page)
      assert.deepEqual(
        rows.map((r) => r.id),
        [parent.id, seeded.id],
      )
      assert.equal(rows[0].resumedBy, undefined)
      assert.deepEqual(rows[0].results, parent.results)
      assert.equal(await page.locator('.local-store dd').nth(1).textContent(), '1 / 20')
      const restore = async (runs) =>
        page.locator('.local-store input[type=file]').setInputFiles({
          name: 'test.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({ format: 'concentus-history-v1', runs })),
        })
      await restore([parent])
      await page.locator('.local-store [role=status]').filter({ hasText: '未导入' }).waitFor()
      await restore([{ ...seeded, id: 'unrelated' }])
      await button(page, '确认导入').click()
      await page.locator('.local-store [role=status]').filter({ hasText: '新增 1' }).waitFor()
      await context.close()
      console.log('PASS a damaged child does not block healthy exports or unrelated imports')
    }
    {
      // The broken reference is discovered lazily during this very export.
      // Keep the intact parent body and never export its lightweight summary.
      const { context, page } = await open('lazy-repair', [child, parent, large])
      await load(page)
      await page.evaluate(database, { damage: child.id })
      await settings(page)
      const rows = await backupRows(page)
      assert.equal(rows.length, 2)
      assert.deepEqual(rows[0].results, parent.results)
      assert.equal(rows[0].resumedBy, undefined)
      assert.deepEqual(rows[1], large)
      assert.equal(await page.locator('.local-store dd').nth(1).textContent(), '1 / 20')
      await context.close()
      console.log('PASS first backup can repair a lazily discovered broken continuation')
    }
    {
      // With all 20 slots occupied an orphan cannot quietly push an open
      // checkpoint out of the store. Its intact source belongs in isolation.
      const pending = Array.from({ length: 20 }, (_, i) => ({
        ...seeded,
        id: 'pending-' + i,
        interrupted: true,
        results: [{ status: 'stopped' }],
      }))
      const { context, page } = await open('repair-overflow', [child, parent, seeded, ...pending])
      await load(page)
      await page.evaluate(database, { damage: child.id })
      await load(page)
      await settings(page)
      assert.deepEqual(await backupRows(page), [seeded, ...pending])
      const raw = await readDownload(page, () => button(page, '导出隔离记录').click())
      assert.deepEqual(
        JSON.parse(raw).isolated.find((r) => r.id === parent.id),
        parent,
      )
      await context.close()
      console.log('PASS broken chains preserve all 20 open checkpoints and export the excess parent')
    }
    {
      const { context, page } = await open('step-writes')
      const models = Array.from({ length: 16 }, (_, i) => 'fixture' + i)
      clients[0].models = clients[0].verifiedModels = models
      const before = calls
      answer = 'x'.repeat(90000)
      await load(page)
      await page.evaluate((models) => {
        const key = 'concentus:flows:v1'
        localStorage.setItem(
          key,
          JSON.stringify([
            {
              id: 'steps',
              updatedAt: Date.now(),
              name: '分步验收',
              steps: models.map((model) => ({ provider: 'codex', model })),
              mode: 'parallel',
              compare: true,
              prompt: '验收',
              demo: false,
            },
          ]),
        )
        window.dispatchEvent(new StorageEvent('storage', { key }))
        const put = IDBObjectStore.prototype.put
        window.characters = 0
        IDBObjectStore.prototype.put = function (v, k) {
          if (typeof v === 'string' && k.startsWith('task:')) window.characters += v.length
          return put.call(this, v, k)
        }
      }, models)
      await page.getByTitle('分步验收', { exact: true }).click()
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await page.locator('.follow-up').waitFor()
      assert.equal(await page.evaluate(() => window.concentusFlushHistory()), true)
      assert.equal(calls - before, models.length)
      const chars = await page.evaluate(() => window.characters)
      assert.ok(
        chars >= models.length * answer.length && chars < 2 * models.length * answer.length,
        String(chars),
      )
      const { rows } = await page.evaluate(database)
      assert.equal(rows[0].results.length, models.length)
      assert.ok(rows[0].results.every((r) => r.output === answer))
      await load(page)
      await settings(page)
      assert.deepEqual(await backupRows(page), rows)
      await context.close()
      console.log('PASS incremental step writes and cold-start readback with v0.30.3-compatible chunks')
    }
    {
      const { context, page } = await open('step-abort')
      const attempts = calls
      await load(page)
      await page.evaluate(() => {
        const key = 'concentus:flows:v1'
        localStorage.setItem(
          key,
          JSON.stringify([
            {
              id: 'failure',
              updatedAt: Date.now(),
              name: '写入中断',
              steps: ['fixture0', 'fixture1'].map((model) => ({ provider: 'codex', model })),
              mode: 'parallel',
              compare: true,
              prompt: '模拟写入失败',
              demo: false,
            },
          ]),
        )
        window.dispatchEvent(new StorageEvent('storage', { key }))
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (v, k) {
          if (k === 'index:v2' && v.rows[0].head.results.some((row) => row.status === 'done'))
            throw new DOMException('quota', 'QuotaExceededError')
          return put.call(this, v, k)
        }
        window.restoreStorage = () => {
          IDBObjectStore.prototype.put = put
        }
      })
      await page.getByTitle('写入中断', { exact: true }).click()
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await page.locator('[data-result-unsaved] .save-warning').waitFor()
      const prior = await page.evaluate(database)
      assert.equal(prior.rows.length, 1)
      assert.ok(prior.rows[0].results.every((r) => r.status === 'stopped' && !r.output))
      await page.evaluate(() => window.restoreStorage())
      await button(page, '重试保存').click()
      await page.locator('[data-result-unsaved]').waitFor({ state: 'detached' })
      const saved = await page.evaluate(database)
      assert.ok(saved.rows[0].results.every((r) => r.status === 'done' && r.output === answer))
      assert.equal(calls - attempts, 2)
      await context.close()
      console.log('PASS aborted partial step writes roll back and retry without further model calls')
    }
    // Verify submitted bytes, including after the preset and undo restore paths.
    answer = 'fixture result'
    for (const scenario of ['detached', 'thread', 'legacy', 'detached-en']) {
      const english = scenario === 'detached-en'
      const kind = english ? 'detached' : scenario
      const threaded = {
        ...seeded,
        demo: false,
        id: 'thread-01',
        thread: {
          question: 'second question',
          turns: [{ question: 'EARLIER-QUESTION', answer: 'EARLIER-ANSWER' }],
        },
      }
      const { context, page } = await open(
        'detach-' + scenario,
        [threaded],
        undefined,
        english ? 'en-US' : 'zh-CN',
      )
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await load(page)
      await page.locator('.history-entry > button:first-child').first().click()
      await button(page, english ? 'Edit task' : '重新编辑').click()
      const chip = page.getByRole('button', { name: english ? /Start separately/ : /改为独立任务/ })
      await chip.waitFor()
      if (english) {
        await page.waitForFunction(() =>
          localStorage.getItem('concentus:draft:v1:compose')?.includes('thread-01'),
        )
        await page.evaluate(() => {
          const set = Storage.prototype.setItem
          Storage.prototype.setItem = function (key, value) {
            if (key === 'concentus:draft:v1:compose') throw new DOMException('quota', 'QuotaExceededError')
            return set.call(this, key, value)
          }
          window.restoreStorage = () => {
            Storage.prototype.setItem = set
          }
        })
      }
      if (kind === 'detached') await chip.click()
      if (english) {
        await page.getByText(/Draft is in this window only/).waitFor()
        assert.equal(await page.evaluate(() => localStorage.getItem('concentus:draft:v1:compose')), null)
        await page.evaluate(() => window.restoreStorage())
      }
      const input = page.locator('.composer textarea')
      await input.fill('new question')
      const saved = () => JSON.parse(localStorage.getItem('concentus:draft:v1:compose')).value
      await page.waitForFunction(() =>
        localStorage.getItem('concentus:draft:v1:compose')?.includes('new question'),
      )
      if (kind === 'legacy') {
        await page.evaluate(() => {
          const key = 'concentus:draft:v1:compose'
          const record = JSON.parse(localStorage.getItem(key))
          delete record.value.context
          record.value.draft.answerSelection = [1]
          localStorage.setItem(key, JSON.stringify(record))
        })
      } else {
        await page.evaluate(() => {
          const key = 'concentus:flows:v1'
          localStorage.setItem(
            key,
            JSON.stringify([
              {
                id: 'standalone',
                name: 'Empty preset',
                mode: 'single',
                demo: false,
                prompt: '',
                updatedAt: Date.now(),
                steps: [{ provider: 'codex', model: '' }],
              },
            ]),
          )
          window.dispatchEvent(new StorageEvent('storage', { key }))
        })
        await page.getByTitle('Empty preset', { exact: true }).click()
        await button(page, english ? 'Undo' : '撤销').click()
        const stored = await page.evaluate(saved)
        assert.equal(stored.source, kind === 'thread' ? threaded.id : undefined)
        assert.equal(stored.context, kind === 'thread' ? 'thread' : 'independent')
      }
      await load(page)
      await input.waitFor()
      assert.equal(await chip.isVisible(), kind === 'thread')
      assert.equal(await input.inputValue(), 'new question')
      await page.locator('button.send-task').click()
      const req = page.waitForRequest((r) => r.url() === base + 'api/run' && r.method() === 'POST')
      await page.locator('dialog[open] .primary').click()
      const payload = (await req).postData()
      assert.equal(payload.includes('EARLIER-QUESTION'), kind === 'thread')
      assert.equal(payload.includes('EARLIER-ANSWER'), kind === 'thread')
      await page.locator('.follow-up').waitFor()
      await context.close()
      console.log('PASS composer context survives reload safely', scenario)
    }
    {
      const { context, page } = await open('read-only-orphan', [parent, seeded])
      await page.addInitScript(() =>
        Object.defineProperty(window, 'indexedDB', {
          get() {
            throw new DOMException('blocked', 'SecurityError')
          },
        }),
      )
      await load(page)
      await settings(page)
      const rows = await backupRows(page)
      assert.equal(rows[0].resumedBy, undefined)
      assert.deepEqual(rows[0].results, parent.results)
      assert.deepEqual(rows[1], seeded)
      assert.equal(await page.locator('.local-store dd').nth(1).textContent(), '1 / 20')
      const isolated = JSON.parse(await readDownload(page, () => button(page, '导出隔离记录').click()))
      assert.deepEqual(isolated.isolated, [parent])
      assert.deepEqual(await page.evaluate(stored), [parent, seeded])
      await context.close()
      console.log('PASS read-only orphan recovery exports readable steps and original without mutation')
    }
    {
      const { context, page } = await open('database-only', [seeded])
      await page.addInitScript(() =>
        Object.defineProperty(window, 'localStorage', {
          get() {
            throw new DOMException('blocked', 'SecurityError')
          },
        }),
      )
      await load(page)
      await page.locator('.composer textarea').fill('independent-db')
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await page.locator('.follow-up').waitFor()
      await load(page)
      await entry(page, 'independent-db').waitFor()
      const full = await context.newPage()
      await full.addInitScript(() => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (v, k) {
          if (k === 'index:v2') throw new DOMException('quota', 'QuotaExceededError')
          return put.call(this, v, k)
        }
      })
      await load(full)
      await entry(full, 'independent-db').waitFor()
      await settings(full)
      await button(full, '核对旧版历史').click()
      await button(full, '确认合并').click()
      await full.locator('.local-store [role=status]').filter({ hasText: '尚未合并' }).waitFor()
      assert.deepEqual(await full.evaluate(stored), [seeded])
      await full.close()
      const other = await context.newPage()
      await load(other)
      await entry(other, 'independent-db').waitFor()
      assert.equal(await entry(other, seeded.prompt).count(), 0)
      await other.locator('aside nav button').nth(2).click()
      await button(other, '清空历史').click()
      await other.locator('dialog[open] .danger').click()
      await other
        .locator('.toast')
        .filter({ hasText: /旧版|旧记录/ })
        .waitFor()
      assert.deepEqual(await other.evaluate(stored), [seeded])
      await other.evaluate(() => window.dispatchEvent(new Event('focus')))
      await other.locator('aside .bottom > button').click()
      await other.locator('button.health-setting').click()
      await other.locator('[data-storage=attention]').waitFor()
      const report = JSON.parse(await readDownload(other, () => other.locator('.health-export').click()))
      assert.equal(report.storage.pendingLegacy, true)
      assert.equal(report.storage.status, 'attention')
      assert.equal(report.storage.records, 1)
      assert.ok(!JSON.stringify(report).includes(seeded.prompt))
      await other.keyboard.press('Escape')
      await settings(other)
      assert.equal(await button(other, '清理已完成任务').isDisabled(), true)
      await other.evaluate(() => {
        localStorage.setItem('concentus:keep-drafts:v1', 'yes')
        localStorage.setItem(
          'concentus:draft:v1:follow:qa',
          JSON.stringify({ expires: Date.now() + 86400000, value: { prompt: 'orphan' } }),
        )
      })
      await button(other, '核对旧版历史').click()
      await button(other, '确认合并').click()
      await other.getByText(/已暂停合并/).waitFor()
      await button(other, '复查未清理副本').click()
      await other.getByText(/本次只处理所选草稿/).waitFor()
      await other.locator('.review-confirm .danger').click()
      await other.locator('.review-pending').waitFor({ state: 'detached' })
      assert.deepEqual(await other.evaluate(stored), [seeded])
      await button(other, '核对旧版历史').click()
      await button(other, '确认合并').click()
      await other.locator('.local-store [role=status]').filter({ hasText: '已核对' }).waitFor()
      await other.keyboard.press('Escape')
      await entry(other, seeded.prompt).waitFor()
      assert.equal((await other.evaluate(stored)).length, 2)
      await context.close()
      console.log(
        'PASS independent IndexedDB writes preserve inaccessible prior history for later reconciliation',
      )
    }
    {
      const old = Date.now() - 40 * 86400000
      const expired = { ...seeded, id: 'expired', time: old }
      const pending = { ...parent, id: 'pending', resumedBy: undefined, time: old }
      const older = { ...parent, time: old }
      const { context, page } = await open('opt-in-expiry', [child, older, pending, expired])
      await load(page)
      assert.equal((await page.evaluate(stored)).length, 4)
      await settings(page)
      await page.locator('.data-expiry summary').click()
      await page.locator('.data-expiry select').selectOption('30')
      await page.locator('.data-expiry p').filter({ hasText: '永久删除 1 条' }).waitFor()
      assert.equal((await page.evaluate(stored)).length, 4)
      await button(page, '确认开启并清理').click()
      await page.locator('.data-expiry p').filter({ hasText: '已核验' }).waitFor()
      assert.deepEqual((await page.evaluate(stored)).map((r) => r.id).sort(), ['child', 'parent', 'pending'])
      await page.locator('.data-expiry select').selectOption('0')
      await button(page, '关闭自动清理').click()
      await page.locator('.data-expiry [role=status]').filter({ hasText: '已关闭' }).waitFor()
      await page.evaluate(() => {
        localStorage.setItem('concentus:privacy-count:v1:blocked', '3')
        localStorage.setItem('concentus:privacy-count:v1:redacted', 'do-not-render')
        window.dispatchEvent(new Event('concentus:privacy-count'))
      })
      await page.locator('.privacy-totals summary').click()
      assert.deepEqual(await page.locator('.privacy-totals dd').allTextContents(), ['3', '0', '0', '0'])
      await button(page, '清空计数').click()
      await button(page, '确认清空计数').click()
      assert.deepEqual(await page.locator('.privacy-totals dd').allTextContents(), ['0', '0', '0', '0'])
      assert.equal(
        await page.evaluate(() =>
          Object.keys(localStorage).some((k) => k.startsWith('concentus:privacy-count:')),
        ),
        false,
      )
      assert.equal((await page.evaluate(stored)).length, 3)
      await context.close()
      console.log(
        'PASS opt-in expiration, preserved continuation chains, verified removal and counts-only reset',
      )
    }
    {
      const { context, page } = await open('unverified-cleanup', [seeded])
      await load(page)
      await settings(page)
      await page.evaluate(() => {
        const blockedDraft = 'concentus:draft:v1:follow:qa'
        localStorage.setItem(
          blockedDraft,
          JSON.stringify({ expires: Date.now() + 86400000, value: { prompt: 'test draft' } }),
        )
        for (const name of ['setItem', 'removeItem']) {
          const original = Storage.prototype[name]
          Storage.prototype[name] = function (key, ...values) {
            if (key === 'concentus:history:v1' || key === blockedDraft)
              throw new DOMException('denied', 'SecurityError')
            return original.call(this, key, ...values)
          }
        }
      })
      await button(page, '清理已完成任务').click()
      await button(page, '确认清理').click()
      await page.locator('.local-store [role=status]').filter({ hasText: '未能核实 2 处' }).waitFor()
      assert.equal(await page.locator('.local-store dd').first().textContent(), '0')
      assert.deepEqual(await page.evaluate(stored), [seeded])
      await load(page)
      assert.equal(await entry(page, seeded.prompt).count(), 0)
      assert.deepEqual(await page.evaluate(stored), [])
      await context.close()
      console.log('PASS stale compatibility mirror never yields a successful cleanup receipt')
    }
    {
      const old = Date.now() - 40 * 86400000
      const linked = { ...seeded, time: old, id: 'linked' }
      const follow = { ...seeded, time: old, id: 'follow' }
      const { context, page } = await open('automatic-expiry', [
        { ...child, time: old },
        { ...parent, time: old },
        seeded,
        linked,
        follow,
      ])
      await page.evaluate(() => {
        localStorage.setItem('concentus:history:retention:v1', '7')
        localStorage.setItem('concentus:keep-drafts:v1', 'yes')
        const expires = Date.now() + 86400000
        const draft = { prompt: 'unsent', selected: [], slots: [], mode: 'single', demo: false }
        localStorage.setItem(
          'concentus:draft:v1:compose',
          JSON.stringify({ expires, value: { context: 'thread', source: 'linked', draft } }),
        )
        localStorage.setItem('concentus:draft:v1:follow:follow', JSON.stringify({ expires, value: draft }))
      })
      await load(page)
      await page.waitForFunction(
        () => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]').length === 3,
      )
      assert.deepEqual(await page.evaluate(stored), [seeded, linked, follow])
      await context.close()
      console.log('PASS startup cleanup prunes the entire expired chain but retains references from drafts')
    }
    {
      const otherRecord = {
        ...large,
        demo: false,
        mode: 'parallel',
        steps: [
          { provider: 'codex', model: 'gpt-5' },
          { provider: 'agy', model: 'gemini-3' },
        ],
        prompt: 'large recent',
        results: [...large.results, { status: 'done', output: 'ok' }],
      }
      const { context, page } = await open('recent-metadata', [seeded, otherRecord])
      await context.addInitScript(() =>
        Object.defineProperty(window, 'BroadcastChannel', { value: undefined }),
      )
      await load(page)
      await entry(page, otherRecord.prompt).locator('button').first().click()
      await page.locator('.follow-up textarea').fill('unsent text')
      const confirming = await context.newPage()
      await load(confirming)
      await entry(confirming, otherRecord.prompt).locator('button').first().click()
      await confirming.locator('.follow-up textarea').waitFor()
      await confirming.locator('aside nav button').first().click()
      await confirming.locator('.composer textarea').fill('unrelated draft')
      await confirming.locator('button.send-task').click()
      await confirming.locator('dialog[open] .primary').waitFor()
      const other = await context.newPage()
      await load(other)
      await other.locator('aside [aria-label="最近"] .combo-heading').hover()
      await button(other, '清空最近组合').click()
      await other.locator('dialog[open] .danger').click()
      await page.locator('aside [aria-label="最近"]').waitFor({ state: 'detached' })
      assert.equal(await page.locator('.follow-up textarea').inputValue(), 'unsent text')
      await confirming.locator('aside [aria-label="最近"]').waitFor({ state: 'detached' })
      assert.ok(await confirming.locator('dialog[open] .primary').isVisible())
      await confirming.close()
      await entry(page, seeded.prompt).locator('button').first().click()
      await page.getByText(seeded.results[0].output, { exact: true }).first().waitFor()
      // Simulate a tab suspended during the deletion and missing every notification.
      await page.evaluate(() => window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true))
      await entry(other, seeded.prompt).hover()
      await entry(other, seeded.prompt).locator('.side-remove').click()
      await other.locator('dialog[open] .danger').click()
      await entry(other, seeded.prompt).waitFor({ state: 'detached' })
      await page.bringToFront()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.locator('.follow-up').waitFor({ state: 'detached' })
      await entry(page, seeded.prompt).waitFor({ state: 'detached' })
      await context.close()
      console.log('PASS large recent metadata refresh keeps drafts and deletion sync works without broadcast')
    }
    {
      const pending = Array.from({ length: 20 }, (_, i) => ({
        ...seeded,
        id: 'pending-' + i,
        interrupted: true,
        hiddenFromRecent: true,
        results: [{ status: 'stopped' }],
      }))
      const { context, page } = await open('full-history', pending)
      await load(page)
      const before = calls
      await submit(page)
      await page.getByText(/无法保存初始断点.*20/).waitFor()
      assert.equal(await page.evaluate(() => window.concentusFlushHistory(true)), true)
      assert.equal(calls, before)
      assert.deepEqual(await page.evaluate(stored), pending)
      await context.close()
      console.log('PASS a rejected submission with no model call cannot leave the quit handshake stuck')
    }
    {
      const { context, page } = await open('discard-unsaved')
      await load(page)
      await simulateFinalWriteFailure(page)
      assert.equal(await page.evaluate(() => window.concentusFlushHistory(true)), false)
      await button(page, '放弃').click()
      await page.locator('dialog[open] .danger').click()
      await page.locator('[data-result-unsaved]').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.concentusFlushHistory(true)), true)
      await context.close()
      console.log('PASS quit remains blocked until the user confirms discarding the unsaved answer')
    }
    {
      const { context, page } = await open('clear-all-drafts')
      await load(page)
      await page.evaluate(() => {
        localStorage.setItem('concentus:keep-drafts:v1', 'yes')
        for (let i = 0; i < 40; i++)
          for (const category of ['follow', 'workspace', 'proposal'])
            localStorage.setItem(
              'concentus:draft:v1:' + category + ':' + i,
              JSON.stringify({ expires: Date.now() + 86400000, value: 'test' }),
            )
      })
      await load(page)
      await page.locator('aside .bottom > button').click()
      await page.locator('.draft-setting [role="switch"]').click()
      await button(page, '关闭并清除').click()
      const remaining = () => Object.keys(localStorage).filter((k) => k.startsWith('concentus:draft:v1:'))
      assert.deepEqual(await page.evaluate(remaining), [])
      assert.equal(await page.evaluate(() => localStorage.getItem('concentus:keep-drafts:v1')), null)
      await page.locator('.draft-setting [role="switch"]').click()
      await load(page)
      await page.locator('.composer textarea').fill('expires after a week')
      await page.waitForFunction(() => !!localStorage.getItem('concentus:draft:v1:compose'))
      await page.evaluate(() => {
        const later = Date.now() + 8 * 86400000
        Date.now = () => later
        window.dispatchEvent(new Event('focus'))
      })
      assert.deepEqual(await page.evaluate(remaining), [])
      await context.close()
      console.log('PASS local draft cleanup clears all types and sweeps expired text on return')
    }
    for (const kind of ['compose', 'follow', 'newer']) {
      const { context, page } = await open('finish-draft-' + kind, [{ ...seeded, demo: false }])
      await page.addInitScript(() => localStorage.setItem('concentus:keep-drafts:v1', 'yes'))
      await load(page)
      await page.route(
        '**/api/run',
        (route) =>
          route.fulfill({
            contentType: 'application/x-ndjson',
            body: '{"index":0,"status":"running"}\n',
          }),
        { times: 1 },
      )
      const follow = kind === 'follow'
      const field = follow ? '.follow-up textarea' : '.composer textarea'
      if (follow) await entry(page, seeded.prompt).locator('button').first().click()
      else await button(page, '单模型').click()
      await page.locator(field).fill('interrupted submission')
      await page.locator('button.send-task').click()
      await page.locator('dialog[open] .primary').click()
      await page.locator('.resume-relay button').waitFor()
      const key = 'concentus:draft:v1:' + (follow ? 'follow:' + seeded.id : 'compose')
      const marked = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
      assert.equal(marked.submitted, (await page.evaluate(stored))[0].id)
      await load(page)
      if (kind === 'newer') {
        const other = await context.newPage()
        await load(other)
        await other.locator('.composer textarea').fill('keep my new work')
        await other.waitForFunction((k) => localStorage.getItem(k)?.includes('keep my new work'), key)
        await other.close()
      }
      await page.locator('.history-entry > button:first-child').first().click()
      await page.locator('.resume-relay button').click()
      const before = calls
      await page.locator('dialog[open] .resume-confirm').click()
      await page.locator('.follow-up textarea').waitFor()
      assert.equal(calls, before + 1)
      await load(page)
      if (follow) await entry(page, seeded.prompt).locator('button').first().click()
      assert.equal(await page.locator(field).inputValue(), kind === 'newer' ? 'keep my new work' : '')
      await context.close()
      console.log('PASS successful resume retires only the submitted draft', kind)
    }
    {
      const { context, page } = await open('no-web-locks')
      await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
      await load(page)
      const gate = Promise.withResolvers()
      const before = calls
      hold = gate.promise
      try {
        await submit(page)
        await page.waitForFunction(
          () => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')[0]?.results[0].attempted,
        )
        const other = await context.newPage()
        await load(other)
        await other.locator('.history-entry > button:first-child').first().click()
        await other.locator('.resume-relay button').click()
        await other.locator('dialog[open] .resume-confirm').click()
        await other.getByText(/另一窗口正在执行任务/).waitFor()
        const prior = await page.evaluate(stored)
        assert.equal(prior.length, 1)
        assert.equal(prior[0].resumedBy, undefined)
      } finally {
        hold = undefined
        gate.resolve()
      }
      await page.locator('.follow-up textarea').waitFor()
      assert.equal(await page.evaluate(() => window.concentusFlushHistory(true)), true)
      assert.equal((await page.evaluate(stored))[0].results[0].output, answer)
      assert.equal(calls, before + 1)
      await context.close()
      console.log('PASS a second window cannot advance a running task without Web Locks')
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.closeAllConnections()
    app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
