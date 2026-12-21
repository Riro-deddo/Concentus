import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { iconResolver, iconLinks } from '../server/icon-sources.mjs'
import { createIconCache } from '../server/icon-cache.mjs'
import { createCatalog } from '../server/catalog.mjs'
import { createApp } from '../server/http.mjs'

const providers = 'https://openrouter.ai/api/v1/providers'
const home = 'https://aurora.ai/'
const day = 86400000
const models = [{ id: 'aurora/v1' }, { id: 'aurora/v2:free' }, { id: 'z-ai/new' }]
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
)
const good = { bytes: svg, type: 'image/svg+xml', host: 'aurora.ai' }
const json = (obj) => ({ bytes: Buffer.from(JSON.stringify(obj)), type: 'application/json' })
const html = (text) => ({ bytes: Buffer.from(text), type: 'text/html' })

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'concentus-icon-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manifest = join(dir, 'list.json')
  await writeFile(manifest, JSON.stringify(['zhipu', 'openai']))
  const file = join(dir, 'logos.json')
  const f = {
    dir,
    file,
    time: Date.UTC(2032, 0, 1),
    calls: [],
    find: async () => good,
    cache: () =>
      createIconCache({
        file,
        manifest,
        now: () => f.time,
        resolve:
          ({ signal }) =>
          async (id, org) => {
            f.calls.push([id, org])
            return f.find(signal)
          },
      }),
  }
  return f
}

test('homepage icons stay on the confirmed HTTPS origin and prefer a large PNG', () => {
  const markup =
    "<head><script>let mock='" +
    '<link rel="icon" href="/script.png">' +
    "'</script>" +
    '<link rel="icon" href="//unrelated.org/file.png"><link rel="icon" href="http://aurora.ai/logo.png">' +
    '<link rel="icon" href="/a.svg"><link sizes="144x144" href="/touch.png" rel="apple-touch-icon">' +
    '<link rel="icon" href="/a.ico"></head><link rel="icon" href="/body.png">'
  assert.deepEqual(
    iconLinks(markup, home),
    ['touch.png', 'a.svg', 'a.ico', 'favicon.ico'].map((path) => home + path),
  )
})

test('resolve once per batch, reject invalid downloads and disallow unrelated websites', async () => {
  const sources = new Map([
    [
      providers,
      json({
        data: [
          { slug: 'aurora', privacy_policy_url: home + 'privacy', terms_of_service_url: home + 'terms' },
          {
            slug: 'night',
            privacy_policy_url: 'https://unrelated.org/',
            terms_of_service_url: 'https://unrelated.org/',
          },
        ],
      }),
    ],
    [home, html('<link rel="icon" href="/invalid.png"><link rel="icon" href="/mark.svg">')],
    [home + 'invalid.png', { bytes: Buffer.from('not an image'), type: 'image/png' }],
    [home + 'mark.svg', good],
    [
      'https://openrouter.ai/night',
      html('"author":"night","author_icon_uri":"https://unrelated.org/favicon.ico"'),
    ],
  ])
  const calls = []
  const find = iconResolver({
    signal: new AbortController().signal,
    read: async (url, init) => {
      calls.push(url)
      assert.deepEqual(Object.keys(init).sort(), ['accept', 'limit', 'signal'])
      return sources.get(url)
    },
  })
  assert.equal((await find('aurora')).host, 'aurora.ai')
  assert.equal(await find('night'), undefined)
  assert.equal(await find('../unsafe'), undefined)
  assert.deepEqual(calls, [...sources.keys()])
})

test('only an exact organization with a verified profile provides a website', async () => {
  let verified = false
  const calls = []
  const find = iconResolver({
    signal: new AbortController().signal,
    read: async (url) => {
      calls.push(url)
      if (url.endsWith('/overview')) return json({ name: 'Aurora', isVerified: verified })
      if (url === 'https://huggingface.co/Aurora')
        return html('<a href="https://aurora.ai/" rel="nofollow">https://aurora.ai/</a>')
      if (url === home) return html('<link rel="icon" href="/logo.svg">')
      if (url === home + 'logo.svg') return good
      throw Error()
    },
  })
  await find('aurora', 'Unrelated')
  assert.ok(!calls.some((s) => s.includes('huggingface')))
  await find('aurora', 'Aurora')
  assert.ok(!calls.includes(home))
  verified = true
  assert.equal((await find('aurora', 'Aurora')).host, 'aurora.ai')
})

test('directory fallback requires a matching author and a first-party icon asset', async () => {
  const read = async (url) => {
    if (url === 'https://openrouter.ai/aurora')
      return html(
        '"iconInfo":{"kind":"registry","url":"/images/icons/brands/aurora.svg?v=a3ef"},"label":"aurora"',
      )
    if (url === 'https://openrouter.ai/images/icons/brands/aurora.svg?v=a3ef') return good
    throw Error()
  }
  const find = iconResolver({ signal: new AbortController().signal, read })
  assert.equal((await find('aurora')).host, 'openrouter.ai')
})

test('deduplicates publishers, skips bundled marks, refreshes after 30 days, and preserves stale icons', async (t) => {
  const f = await fixture(t)
  const cache = f.cache()
  await cache.load()
  await Promise.all([cache.refresh(models), cache.refresh(models)])
  assert.equal(f.calls.length, 1)
  const icons = cache.images()
  assert.equal(icons.length, 1)
  const next = f.cache()
  await next.load()
  f.time += 29 * day
  await next.refresh(models)
  assert.equal(f.calls.length, 1)
  f.find = async () => {
    throw Error()
  }
  f.time += day
  await next.refresh(models)
  await next.refresh(models)
  assert.equal(f.calls.length, 2)
  assert.deepEqual(next.images(), icons)
  f.time += day
  await next.refresh(models)
  assert.equal(f.calls.length, 3)
  f.time += day
  await next.refresh(models)
  assert.equal(f.calls.length, 3)
  const restored = f.cache()
  await restored.load()
  assert.deepEqual(restored.images(), icons)
})

test('unknown authors and failed lookups back off across restarts, even with manual update', async (t) => {
  const f = await fixture(t)
  const cache = f.cache()
  await cache.load()
  f.find = async () => null
  await cache.refresh(models)
  assert.equal(cache.status().pending, 1)
  const next = f.cache()
  await next.load()
  await next.refresh(models)
  assert.equal(f.calls.length, 1)
  f.time += day
  f.find = async () => good
  await next.refresh(models)
  assert.equal(next.status().pending, 0)
  assert.equal(next.images().length, 1)
})

test('damaged cache and colliding IDs cannot inject an image; cancellation discards unfinished work', async (t) => {
  const f = await fixture(t)
  await writeFile(
    f.file,
    JSON.stringify({
      schema: 1,
      records: [
        {
          owner: 'aurora',
          host: 'aurora.ai',
          src: 'data:image/png;base64,Zm9v',
          next: f.time + day,
          failures: 0,
        },
      ],
    }),
  )
  const cache = f.cache()
  await cache.load()
  assert.equal(cache.images().length, 0)
  await cache.refresh([{ id: 'my-studio/new' }, { id: 'mystudio/other' }])
  assert.equal(f.calls.length, 0)
  f.find = async (signal) => {
    await once(signal, 'abort')
    return good
  }
  const work = cache.refresh(models)
  cache.cancel()
  await work
  assert.equal(cache.status().active, false)
  assert.deepEqual(cache.images(), [])
})

test('the daily directory check discovers a new publisher without waiting for a slow icon host', async (t) => {
  const f = await fixture(t)
  const cache = f.cache()
  const wait = Promise.withResolvers()
  f.find = () => wait.promise
  const offer = (id) => ({
    id,
    name: id,
    canonical_slug: id,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  })
  const data = Array.from({ length: 55 }, (_, i) => offer('openai/gpt-' + i))
  const c = createCatalog({
    file: null,
    iconCache: cache,
    now: () => f.time,
    fetchImpl: async () => Response.json({ data }),
  })
  t.after(() => c.close())
  await c.start()
  await c.refresh()
  assert.equal(f.calls.length, 0)
  data.push(offer('aurora/version-1'), offer('aurora/version-2'))
  f.time += day
  await c.refresh()
  assert.equal(c.snapshot().syncing, false)
  assert.equal(c.snapshot().iconSync.active, true)
  assert.equal(f.calls.length, 1)
  const job = cache.refresh(data)
  wait.resolve(good)
  await job
  assert.equal(c.snapshot().iconSync.cached, 1)
  assert.equal(c.snapshot().iconSync.active, false)
  f.time += day
  await c.refresh()
  assert.equal(f.calls.length, 1)
})

test('catalog saves independent opt-out, uses only public IDs, and restores images offline', async (t) => {
  const f = await fixture(t)
  const file = join(f.dir, 'catalog.json')
  const data = Array.from({ length: 60 }, (_, i) => ({
    id: 'aurora/a' + i,
    name: 'Aurora ' + i,
    canonical_slug: 'aurora/a' + i,
    hugging_face_id: 'Aurora/Model' + i,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  }))
  const fetchImpl = async () => Response.json({ data })
  const cache = f.cache()
  const c = createCatalog({ file, fetchImpl, iconCache: cache })
  t.after(() => c.close())
  await c.action({ action: 'settings', icons: false, auto: false, accounts: true })
  await c.start()
  await c.action({ action: 'refresh' })
  assert.equal(f.calls.length, 0)
  assert.equal(c.snapshot().iconSync.enabled, false)
  await c.action({ action: 'settings', auto: true, accounts: true, icons: true })
  await cache.refresh(models)
  assert.deepEqual(f.calls, [['aurora', 'Aurora']])
  assert.ok(!JSON.stringify(c.snapshot()).includes('base64'))
  assert.ok(!(await readFile(file, 'utf8')).includes('hugging_face_id'))
  assert.equal(c.snapshot().iconSync.cached, 1)
  c.close()
  const offline = createCatalog({ file, offline: true, iconCache: f.cache() })
  await offline.start()
  const app = createApp({}, offline)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.emit('shutdown')
    app.close()
  })
  const url = 'http://127.0.0.1:' + app.address().port + '/api/publisher-icons'
  assert.equal((await fetch(url)).status, 403)
  const reply = await fetch(url, { headers: { 'x-local-client': '1' } })
  assert.deepEqual(await reply.json(), cache.images())
  assert.equal(f.calls.length, 1)
  assert.ok(offline.snapshot().iconSync.revision)
})
