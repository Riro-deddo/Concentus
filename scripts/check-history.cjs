const { chromium } = require('playwright-core')
const { once } = require('node:events')
const assert = require('node:assert/strict')
;(async () => {
  const { createApp } = await import('../server/http.mjs')
  let calls = 0,
    answer = '离线回答'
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
    invoke: async () => {
      calls++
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
    async function open(test, entries = [], viewport = { width: 1200, height: 820 }) {
      const context = await browser.newContext({
        locale: 'zh-CN',
        viewport,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
        storageState: {
          cookies: [],
          origins: [
            {
              origin: new URL(base).origin,
              localStorage: [{ name: 'concentus:history:v1', value: JSON.stringify(entries) }],
            },
          ],
        },
      })
      context.setDefaultTimeout(12000)
      context.on('weberror', (e) => errors.push([test, e.error().message]))
      context.on('console', (m) => {
        if (['error', 'warning'].includes(m.type())) errors.push([test, m.type(), m.text().slice(0, 180)])
      })
      await context.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()))
      const page = await context.newPage()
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
    calls = 0
    {
      const { context, page } = await open('mid-write')
      await load(page)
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
      await submit(page)
      await page.locator('.follow-up').waitFor()
      await load(page)
      assert.equal(await page.evaluate(() => localStorage.getItem('concentus:history:v1')), null)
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
