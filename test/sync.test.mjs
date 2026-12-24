import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCatalog } from '../server/catalog.mjs'
import { parseRouter } from '../server/feeds.mjs'
import { assemble, nextDirectory } from '../server/library.mjs'
import { chooseModel } from '../shared/policy.mjs'
import { planCatalog } from '../scripts/catalog.mjs'

const router = 'https://openrouter.ai/api/v1/models'
const backup = 'https://raw.githubusercontent.com/Riro-deddo/Concentus/catalog/router.json'
const aa = 'https://artificialanalysis.ai/api/v2/language/models/free?page='
const key = 'local-aa-test-key'
const day = 86400000
const epoch = Date.UTC(2031, 0, 2)
const iso = (time) => new Date(time).toISOString()
const failure = (status) => new Response(null, { status })
const routerItem = (i) => ({
  id: 'example/sample-' + i,
  name: 'Example: Sample ' + i,
  canonical_slug: 'example/sample-' + i + '-v1',
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { prompt: '0.000001', completion: '0.000002' },
  benchmarks: { artificial_analysis: { intelligence_index: 80 - i } },
})
const routerFeed = (count = 64) => ({ data: Array.from({ length: count }, (_, i) => routerItem(i)) })
const rating = (i) => ({
  slug: 'sample-' + i,
  name: 'Sample ' + i + ' (Max)',
  model_creator: { name: 'Example Labs', slug: 'example-labs' },
  evaluations: { artificial_analysis_intelligence_index: 90 - i },
})
function aaFeed(page, version = 5.1) {
  return {
    tier: 'free',
    intelligence_index_version: version,
    pagination: { total_pages: 2, page, page_size: 20, has_more: page < 2 },
    data: Array.from({ length: 20 }, (_, i) => rating(i + 20 * (page - 1))),
  }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'concentus-sync-'))
  const file = join(dir, 'catalog.json')
  const calls = []
  const created = []
  const ctx = {
    time: epoch,
    calls,
    file,
    dir,
    read: async () => JSON.parse(await readFile(file, 'utf8')),
    request: (url) => (url === router ? Response.json(routerFeed()) : failure(503)),
    create(options = {}) {
      const catalog = createCatalog({
        ...options,
        file,
        now: () => ctx.time,
        fetchImpl: async (url, init) => {
          calls.push({ url, init })
          return ctx.request(url, init)
        },
      })
      created.push(catalog)
      return catalog
    },
  }
  t.after(async () => {
    for (const c of created) c.close()
    await rm(dir, { recursive: true, force: true })
  })
  return ctx
}

test('cold start publishes a complete local catalog; restart uses it until the daily check', async (t) => {
  const f = await fixture(t)
  const first = f.create()
  assert.equal(first.snapshot().source, 'builtin')
  await first.start()
  await first.refresh()
  const view = first.snapshot()
  assert.equal(view.source, 'openrouter')
  assert.equal(first.routerModels().length, 64)
  assert.equal(view.items[0].router, 'example/sample-0')
  assert.equal(view.items[0].rank, 1)
  assert.equal(view.nextAt, iso(epoch + day))
  assert.deepEqual(await readdir(f.dir), ['catalog.json'])
  assert.equal((await f.read()).directory.models[0].inputPrice, 1)
  first.close()
  const next = f.create()
  await next.start()
  await next.refresh()
  assert.equal(next.snapshot().items[0].score, 80)
  assert.equal(f.calls.length, 1)
  f.time += day
  await next.refresh()
  assert.deepEqual(
    f.calls.map((c) => c.url),
    [router, router],
  )
  assert.equal(next.snapshot().directoryAt, iso(f.time))
})

test('malformed backup and cached prices cannot turn a paid model into a zero-budget offer', async (t) => {
  const f = await fixture(t)
  const c = f.create()
  await c.refresh(true)
  const models = (await f.read()).directory.models
  const bad = ['', false, [], '0', '   ', -1, null, {}]
  for (const [i, invalid] of bad.entries()) {
    models[i].inputPrice = invalid
    models[i].outputPrice = 0
  }
  models[8].inputPrice = 0
  models[8].outputPrice = false
  models[9].inputPrice = models[9].outputPrice = 0
  f.time += day
  f.request = (url) =>
    url === backup ? Response.json({ schema: 1, date: iso(f.time), models }) : failure(503)
  await c.refresh(true)
  const check = ({ items, source }) => {
    assert.equal(source, 'github')
    for (let i = 0; i < bad.length; i++)
      assert.equal(items.find((m) => m.router === models[i].id).inputPrice, null)
    assert.equal(items.find((m) => m.router === models[8].id).outputPrice, null)
    const free = chooseModel({ policy: 'value', budget: 0 }, items, [{ id: 'openrouter', status: 'ready' }])
    assert.equal(free.model, models[9].id)
  }
  check(c.snapshot())
  c.close()
  const state = await f.read()
  state.directory.models = models
  await writeFile(f.file, JSON.stringify(state))
  const cached = f.create({ offline: true })
  await cached.start()
  check(cached.snapshot())
})

test('a running service retries after one hour, then checks daily without a user refresh', async (t) => {
  const f = await fixture(t)
  let wake
  t.mock.method(globalThis, 'setInterval', (callback) => {
    wake = callback
    return { unref() {} }
  })
  f.request = () => failure(503)
  const c = f.create()
  await c.start()
  await c.refresh()
  assert.equal(c.snapshot().nextAt, iso(epoch + 3600000))
  assert.equal(f.calls.length, 2)
  f.time += 3599999
  wake()
  assert.equal(f.calls.length, 2)
  f.request = () => Response.json(routerFeed())
  f.time++
  wake()
  assert.equal(f.calls.length, 3)
  await c.refresh()
  assert.equal(c.snapshot().nextAt, iso(f.time + day))
  f.time += day
  wake()
  assert.equal(f.calls.length, 4)
  await c.refresh()
  c.close()
  f.time += day
  wake()
  assert.equal(f.calls.length, 4)
})

test('a score outage keeps matching cached scores while a new price is accepted and only the failed feed is retried', async (t) => {
  const f = await fixture(t)
  const c = f.create({ key })
  f.request = (url) =>
    url === router ? Response.json(routerFeed()) : Response.json(aaFeed(Number(url.at(-1))))
  await c.start()
  await c.refresh()
  f.time += day
  f.request = (url) => {
    if (url !== router) return Response.json(aaFeed(Number(url.at(-1))))
    const data = routerFeed()
    for (const m of data.data) delete m.benchmarks
    data.data[0].pricing.prompt = '0.000004'
    return Response.json(data)
  }
  await c.refresh()
  assert.equal(c.snapshot().nextAt, iso(f.time + 3600000))
  const { directory } = await f.read()
  assert.equal(directory.models[0].score, 80)
  assert.equal(directory.models[0].inputPrice, 4)
  f.time += 3600000
  f.calls.length = 0
  await c.refresh()
  assert.deepEqual(
    f.calls.map((c) => c.url),
    [router],
  )
})

test('offline startup rejects corrupt files and keeps the built-in routes usable', async (t) => {
  const f = await fixture(t)
  await writeFile(f.file, '{"schema":1,"directory":')
  const c = f.create({ offline: true })
  await c.start()
  const view = c.snapshot()
  assert.equal(view.source, 'builtin')
  assert.ok(view.issues.length > 0)
  assert.ok(view.items.some((m) => m.provider === 'openai' && m.model))
  assert.equal(f.calls.length, 0)
})

test('AA pagination uses the credential only at the fixed endpoint; session keys never survive restart', async (t) => {
  const f = await fixture(t)
  f.request = (url) =>
    url === router ? Response.json(routerFeed()) : Response.json(aaFeed(Number(url.at(-1))))
  const c = f.create()
  const view = await c.action({ action: 'key', apiKey: key })
  assert.deepEqual(
    f.calls.map((c) => c.url),
    [router, aa + 1, aa + 2],
  )
  for (const { url, init } of f.calls) {
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers['x-api-key'], url === router ? undefined : key)
    assert.equal(init.body, undefined)
  }
  assert.equal(view.keyType, 'session')
  assert.equal(view.version, '5.1')
  assert.equal(view.items.filter((m) => m.rank).length, 40)
  assert.equal(view.items[0].score, 90)
  assert.equal(view.items[0].effort, 'Max')
  assert.equal(view.items[0].creator, 'example-labs')
  assert.equal(view.items[0].router, 'example/sample-0')
  assert.ok(!JSON.stringify(view).includes(key))
  assert.ok(!(await readFile(f.file, 'utf8')).includes(key))
  c.close()
  const noKey = f.create()
  await noKey.start()
  assert.equal(noKey.snapshot().keyType, null)
  noKey.close()
  const restored = f.create({ key })
  await restored.start()
  assert.equal(restored.snapshot().keyType, 'env')
  assert.equal(restored.snapshot().version, '5.1')
  assert.equal(restored.snapshot().items[0].creator, 'example-labs')
  assert.equal(f.calls.length, 3)
  await restored.action({ action: 'clearKey' })
  assert.equal(restored.snapshot().keyType, null)
  assert.equal(restored.snapshot().items[0].score, 80)
  assert.equal((await f.read()).analysis, null)
})

test('bad AA pages, mixed versions, missing pagination, short data and echoed secrets never replace valid scores', async (t) => {
  const f = await fixture(t)
  const c = f.create({ key })
  let mutate = () => {}
  f.request = (url) => {
    if (url === router) return Response.json(routerFeed())
    const page = aaFeed(Number(url.at(-1)))
    mutate(page)
    return Response.json(page)
  }
  await c.refresh()
  const before = (await f.read()).analysis
  assert.equal(before.models.length, 40)
  for (const damage of [
    (p) => {
      if (p.pagination.page === 1) delete p.intelligence_index_version
    },
    (p) => {
      if (p.pagination.page === 2) p.intelligence_index_version = 5.2
    },
    (p) => {
      delete p.pagination
    },
    (p) => {
      p.pagination.has_more = true
    },
    (p) => {
      if (p.pagination.page === 1) p.data.pop()
    },
    (p) => {
      if (p.pagination.page === 2) p.pagination.page_size = 23
    },
    (p) => {
      if (p.pagination.page === 2) p.data = []
    },
    (p) => {
      p.data[0].name = key
    },
  ]) {
    f.time += day
    mutate = damage
    await c.refresh(true)
    const view = c.snapshot()
    assert.ok(view.issues.some((s) => s.includes('Artificial Analysis')))
    assert.equal(view.ratingsAt, iso(epoch))
    assert.deepEqual((await f.read()).analysis, before)
    assert.ok(!JSON.stringify(view).includes(key))
  }
})

test('GitHub fallback accepts the published format, never its scores, providers, endpoints or credentials', async (t) => {
  const f = await fixture(t)
  const payload = { schema: 1, date: iso(epoch), models: planCatalog(routerFeed()).models }
  Object.assign(payload.models[0], {
    score: 100,
    provider: 'other',
    endpoint: 'https://invalid.invalid/',
    apiKey: key,
  })
  f.request = (url) => (url === backup ? Response.json(payload) : failure(503))
  const c = f.create()
  await c.refresh()
  const view = c.snapshot()
  assert.equal(view.source, 'github')
  assert.equal(view.ratingsAt, null)
  assert.equal(view.items.find((m) => m.router === payload.models[0].id).provider, 'openrouter')
  assert.ok(view.items.every((m) => m.score === null))
  assert.equal(view.nextAt, iso(epoch + 3600000))
  assert.deepEqual(
    f.calls.map((c) => c.url),
    [router, backup],
  )
  assert.ok(f.calls.every((c) => !c.init.headers['x-api-key']))
  const raw = await readFile(f.file, 'utf8')
  assert.doesNotMatch(raw, /local-aa-test-key|invalid\.invalid/)
  assert.ok(JSON.parse(raw).directory.models.every((m) => m.score === null))
  f.time += 3600000
  f.request = () => Response.json(routerFeed())
  await c.refresh()
  assert.equal(c.snapshot().source, 'openrouter')
  assert.equal(c.snapshot().ratingsAt, iso(f.time))
})

test('timeouts, incomplete data and unsafe or older backups leave the last good directory intact', async (t) => {
  const f = await fixture(t)
  const c = f.create()
  await c.refresh()
  const before = (await f.read()).directory
  const base = { schema: 1, date: iso(epoch + day), models: planCatalog(routerFeed()).models }
  f.time += day
  for (const bad of [
    { ...base, date: iso(epoch - 1) },
    { ...base, date: iso(f.time + day) },
    { ...base, schema: 42 },
    { ...base, models: base.models.slice(0, 40) },
    { ...base, models: [...base.models, { ...base.models[0], id: '--unsafe' }] },
  ]) {
    f.request = (url) => {
      if (url === router) throw new DOMException('timeout', 'TimeoutError')
      return Response.json(bad)
    }
    await c.refresh(true)
    assert.equal(c.snapshot().source, 'openrouter')
    assert.deepEqual((await f.read()).directory, before)
    assert.ok(c.snapshot().issues.length)
  }
  f.request = (url) => (url === backup ? failure(404) : Response.json(routerFeed(49)))
  await c.refresh(true)
  assert.deepEqual((await f.read()).directory, before)
})

test('settings survive restart; offline mode blocks manual network updates and account discovery', async (t) => {
  const f = await fixture(t)
  const c = f.create()
  await c.action({ action: 'settings', auto: false, accounts: false })
  const restored = f.create()
  const discover = t.mock.fn(async () => [])
  const client = { id: 'openai', canDiscover: true }
  await restored.start(discover)
  await restored.refresh()
  await restored.afterConnect(client)
  assert.equal(restored.snapshot().nextAt, null)
  assert.equal(f.calls.length, 0)
  assert.equal(discover.mock.callCount(), 0)
  await restored.action({ action: 'refresh' })
  assert.equal(f.calls.length, 1)
  await assert.rejects(restored.action({ action: 'refresh' }), /检查/)
  await assert.rejects(restored.action({ action: 'refresh', url: 'https://invalid.invalid/' }))
  await restored.action({ action: 'settings', auto: false, accounts: true })
  await restored.afterConnect(client)
  assert.equal(discover.mock.calls.at(-1).arguments[0], client.id)
  const offline = f.create({ offline: true })
  await offline.start(discover)
  await offline.refresh(true)
  const count = discover.mock.callCount()
  await offline.afterConnect(client)
  assert.equal(discover.mock.callCount(), count)
  await assert.rejects(offline.action({ action: 'refresh' }))
  assert.equal(offline.routerModels().length, 64)
  assert.equal(f.calls.length, 1)
})

test('concurrent refreshes share one request and shutdown aborts without saving partial data', async (t) => {
  const f = await fixture(t)
  f.request = (_, init) =>
    new Promise((_, reject) =>
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }),
    )
  const c = f.create()
  const pending = [c.refresh(), c.refresh(true), c.action({ action: 'refresh' })]
  assert.equal(c.snapshot().syncing, true)
  await assert.rejects(c.action({ action: 'clearKey' }))
  c.close()
  await Promise.all(pending)
  assert.ok(f.calls[0].init.signal.aborted)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(await readdir(f.dir), [])
})

test('directory changes track removals for 30 days without attaching an old score to a replacement version', () => {
  const items = parseRouter(routerFeed())
  const initial = nextDirectory(null, items, 'openrouter', iso(epoch), epoch)
  const changed = items.slice(1).map((m) => ({ ...m, score: null }))
  changed[0].canonical += '-v2'
  changed[1].inputPrice = 2
  const next = nextDirectory(initial, changed, 'github', iso(epoch + day), epoch + day)
  assert.deepEqual(next.changes, { added: 0, removed: 1, prices: 1 })
  assert.equal(next.models[0].score, null)
  assert.equal(next.models[1].score, items[2].score)
  assert.equal(next.ratingsAt, initial.ratingsAt)
  assert.ok(assemble(next, null, '2031-01-03').find((m) => m.router === items[0].id).retired)
  const later = nextDirectory(next, changed, 'github', iso(epoch + 31 * day), epoch + 31 * day)
  assert.equal(later.removed.length, 0)
})

test('unmatched AA entries remain visible without assigning ambiguous or similar model names', () => {
  const models = parseRouter(routerFeed())
  models.push({ ...models[0], id: 'another/sample-0' })
  const scores = [0, 1, 2].map((i) => ({
    name: 'Sample ' + i,
    slug: 'sample-' + i,
    score: 50 - i,
    effort: '',
  }))
  scores[1].name = 'Sample 1 Ultra'
  const items = assemble({ models }, { models: scores }, '2031-01-02')
  assert.equal(items[0].provider, null)
  assert.equal(items[1].provider, null)
  assert.equal(items[2].router, 'example/sample-2')
})
