import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createConnections } from '../server/connections.mjs'
import { createCatalog } from '../server/catalog.mjs'
import { createApp } from '../server/http.mjs'
import { createIconCache } from '../server/icon-cache.mjs'
import { networkProfile } from '../server/network-profile.mjs'

const blocked = () => assert.fail('Unexpected external request')
const proxy = {
  enabled: true,
  type: 'http',
  host: 'test.invalid',
  port: 8080,
  auth: false,
  autoRefresh: false,
}
const provider = 'openrouter'
const task = { provider, model: 'test/task', prompt: 'A normal request' }
const credentials = { provider, apiKey: 'test-app-secret' }
const denied = { action: 'settings', auto: false, accounts: false, icons: false }
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'concentus-policy-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
function setup(t, networkDir, extras = {}) {
  const calls = []
  const send = (...args) => {
    calls.push(args)
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
  }
  const service = createConnections({
    native: { discover: async () => [] },
    networkDir,
    transport: send,
    locationTransport: send,
    testTransport: send,
    fetchImpl: blocked,
    ...extras,
  })
  const read = () => service.apiSettings(provider).settings
  const act = (action, settings) =>
    service.configureApi(provider, { revision: read().revision, action, ...(settings && { settings }) })
  t.after(() => service.clear())
  return { service, calls, read, act }
}

test('a second process changing a route stops old requests and edits until reloaded, reviewed and saved', async (t) => {
  const dir = await directory(t)
  const old = setup(t, dir)
  await old.service.connect(credentials)
  const revision = old.read().revision
  const code = `import {createConnections} from ${JSON.stringify(new URL('../server/connections.mjs', import.meta.url).href)}
 const c=createConnections({networkDir:process.argv[1]})
 const revision=c.apiSettings('openrouter').settings.revision
 await c.configureApi('openrouter',{revision,action:'save',settings:${JSON.stringify(proxy)}})
 await c.clear()`
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, dir], { windowsHide: true })
  const file = join(dir, provider + '.json')
  const current = await readFile(file, 'utf8')
  await assert.rejects(old.service.invoke(task), { code: 'external' })
  assert.notEqual(old.read().revision, revision)
  assert.equal(old.service.localIcons(), true)
  await assert.rejects(old.service.fetchDirectory('https://openrouter.ai/api/v1/models', {}), {
    code: 'external',
  })
  const backup = []
  const library = createCatalog({
    file: null,
    routerFetch: old.service.fetchDirectory,
    fetchImpl: async (url) => backup.push(url),
  })
  t.after(() => library.close())
  await library.refresh()
  assert.deepEqual(backup, [])
  for (const action of ['test', 'clear', 'save', 'location', 'query', 'pause', 'resume'])
    await assert.rejects(old.act(action), { code: 'external' })
  assert.equal(await readFile(file, 'utf8'), current)
  await old.act('reload')
  assert.equal(old.read().reason, 'reviewing')
  assert.equal(old.read().host, proxy.host)
  await assert.rejects(old.service.invoke(task), { code: 'reviewing' })
  await assert.rejects(old.act('resume'), { code: 'reviewing' })
  assert.equal(old.calls.length, 0)
  await old.act('save', proxy)
  await old.service.invoke(task)
  assert.equal(old.calls.length, 1)
  assert.equal(old.calls[0][2].host, proxy.host)
  await unlink(file)
  await assert.rejects(old.service.invoke(task), { code: 'external' })
  await old.act('reload')
  assert.ok(old.read().corrupt)
  await assert.rejects(old.service.invoke(task), { code: 'corrupt' })
  await old.act('clear')
  await old.service.invoke(task)
  assert.equal(old.calls.at(-1)[2], null)
})

test('pause, resume, clear and interrupted writes in another process stop outdated requests', async (t) => {
  const dir = await directory(t)
  const writer = setup(t, dir)
  await writer.act('save', proxy)
  const code = `import {createConnections} from ${JSON.stringify(new URL('../server/connections.mjs', import.meta.url).href)}
    import {mkdirSync,writeFileSync} from 'node:fs'
    import {join} from 'node:path'
    import {randomUUID} from 'node:crypto'
    const [dir,action]=process.argv.slice(1)
    const c=createConnections({networkDir:dir})
    const revision=c.apiSettings('openrouter').settings.revision
    await c.configureApi('openrouter',{revision,action})
    if(action==='clear'){
      const lock=join(dir,'openrouter.json.writing')
      mkdirSync(lock)
      writeFileSync(join(lock,process.pid+'-'+randomUUID()),'')
      process.exit(0)
    }
    await c.clear()`
  for (const action of ['pause', 'resume', 'clear']) {
    const old = setup(t, dir)
    await old.service.connect(credentials)
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, dir, action], {
      windowsHide: true,
    })
    await assert.rejects(old.service.invoke(task), { code: 'external' })
    await assert.rejects(old.act('save', proxy), { code: 'external' })
    assert.equal(old.calls.length, 0)
  }
  const fresh = setup(t, dir)
  assert.equal(fresh.read().enabled, false)
  await fresh.act('save', proxy)
  assert.ok(fresh.read().enabled)
})

test('changing only proxy credentials invalidates another service, and discards a late location result', async (t) => {
  const dir = await directory(t)
  const writer = setup(t, dir)
  const secure = { ...proxy, type: 'https', auth: true, username: 'demo', password: 'inert-credential-01' }
  await writer.act('save', secure)
  let release
  const pause = new Promise((resolve) => {
    release = resolve
  })
  const reader = setup(t, dir, {
    locationTransport: async () => {
      await pause
      return Response.json({ ip: '203.0.113.69' })
    },
  })
  await reader.act('save', secure)
  const pending = reader.act('location')
  const latest = setup(t, dir)
  await latest.act('save', { ...secure, password: 'inert-credential-02' })
  release()
  await assert.rejects(pending, { code: 'stale' })
  await reader.act('reload')
  assert.equal(reader.read().hasCredentials, false)
  await assert.rejects(reader.act('save', { ...proxy, type: 'https', auth: true }), { code: 'credentials' })
})

test('a second process pausing account discovery stops stale list queries and older writers', async (t) => {
  const dir = await directory(t)
  const one = setup(t, dir),
    two = setup(t, dir)
  await one.service.connect({ provider: 'deepseek', apiKey: 'fixture-api-account' })
  const settings = { ...proxy, autoRefresh: true }
  const revision = two.service.apiSettings('deepseek').settings.revision
  await two.service.configureApi('deepseek', { action: 'save', revision, settings })
  await one.service.refreshModels('deepseek', true)
  assert.equal(one.calls.length, 0)
  const file = join(dir, 'policy-test.json')
  const a = networkProfile(file),
    b = networkProfile(file)
  a.write({ ok: true })
  assert.throws(() => b.write({ ok: false }))
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { ok: true })
})

test('damaged catalog cannot reinstate consent or automatically send credentials', async (t) => {
  const dir = await directory(t)
  const file = join(dir, 'catalog.json')
  const calls = []
  const fetchImpl = async () => {
    calls.push('outbound')
    throw Error('Unexpected transfer')
  }
  const icons = {
    load: async () => {},
    refresh: async () => calls.push('icon'),
    status: () => ({}),
    cancel() {},
  }
  function make() {
    const library = createCatalog({ file, fetchImpl, iconCache: icons })
    t.after(() => library.close())
    return library
  }
  const first = make()
  await first.action(denied)
  first.close()
  await writeFile(file, '{"schema":1,"directory":{"models":[]}}')
  const restored = make()
  await restored.start(async () => calls.push('accounts'))
  await restored.refresh()
  assert.equal(restored.snapshot().auto, false)
  assert.equal(restored.snapshot().accounts, false)
  assert.equal(restored.snapshot().iconSync.enabled, false)
  assert.ok(!restored.snapshot().policyBlocked)
  const sidecar = file + '.network.json'
  await writeFile(sidecar, '{')
  assert.equal(restored.discoverAccounts(), false)
  assert.equal(restored.snapshot().policyBlocked, true)
  const damaged = make()
  await damaged.start(async () => calls.push('accounts'))
  assert.ok(damaged.snapshot().policyBlocked)
  assert.equal(damaged.snapshot().nextAt, null)
  await assert.rejects(damaged.action({ action: 'refresh' }))
  await damaged.action(denied)
  assert.ok(!damaged.snapshot().policyBlocked)
  await unlink(sidecar)
  const missing = make()
  await missing.start()
  assert.equal(missing.snapshot().policyBlocked, true)
  assert.deepEqual(calls, [])
})

test('an older settings dialog cannot undo a second service pausing background sync', async (t) => {
  const file = join(await directory(t), 'catalog.json')
  const calls = []
  const make = () => {
    const library = createCatalog({ file, fetchImpl: blocked })
    t.after(() => library.close())
    return library
  }
  const writer = make()
  await writer.action(denied)
  const reader = make()
  await reader.start(async () => calls.push('accounts'))
  const allow = { ...denied, accounts: true }
  await writer.action(denied)
  await assert.rejects(reader.action(allow))
  const prior = reader.snapshot().policyReview
  assert.ok(prior)
  await writer.action(denied)
  await assert.rejects(reader.action({ ...allow, policyReview: prior }))
  assert.deepEqual(calls, [])
  const policyReview = reader.snapshot().policyReview
  assert.notEqual(policyReview, prior)
  await reader.action({ ...allow, policyReview })
  assert.deepEqual(calls, ['accounts'])
  assert.equal(reader.snapshot().policyReview, undefined)
  assert.equal(writer.discoverAccounts(), false)
})

test('account discovery needs explicit consent in an existing partial profile, even for CLI fixtures', async (t) => {
  const dir = await directory(t)
  for (const accounts of [undefined, false, true]) {
    const file = join(dir, 'catalog-' + String(accounts) + '.json')
    await writeFile(file, JSON.stringify({ schema: 1, auto: false, accounts, icons: false }))
    for (let launch = 0; launch < 2; launch++) {
      const iconCache = { load: async () => {}, cancel() {}, refresh: blocked, status: () => ({}) }
      const library = createCatalog({ file, fetchImpl: blocked, iconCache })
      try {
        await library.start()
        assert.equal(library.discoverAccounts(), accounts === true)
        assert.equal(library.snapshot().auto, false)
        assert.equal(library.snapshot().iconSync.enabled, false)
        if (accounts === undefined) assert.equal(library.snapshot().policyBlocked, true)
      } finally {
        library.close()
      }
    }
  }
})

test('legacy opt-outs survive migration, and damaged legacy files require an explicit review', async (t) => {
  const dir = await directory(t)
  const file = join(dir, 'catalog.json')
  await writeFile(file, JSON.stringify({ schema: 1, auto: false, accounts: false, icons: false }))
  const library = createCatalog({ file, fetchImpl: blocked })
  t.after(() => library.close())
  await library.start()
  assert.equal(library.discoverAccounts(), false)
  const policy = JSON.parse(await readFile(file + '.network.json', 'utf8'))
  assert.deepEqual(policy, { schema: 1, auto: false, accounts: false, icons: false })
  const legacy = join(dir, 'old.json')
  await writeFile(
    legacy,
    JSON.stringify({ schema: 1, directory: { models: [] }, auto: false, accounts: false, icons: false }),
  )
  const damaged = createCatalog({ file: legacy, fetchImpl: blocked })
  t.after(() => damaged.close())
  await damaged.start()
  assert.equal(damaged.snapshot().policyBlocked, true)
  assert.equal(damaged.snapshot().auto, false)
  assert.equal(damaged.discoverAccounts(), false)
})

test('a second service revoking consent stops queued ratings pages and publisher lookups', async (t) => {
  const dir = await directory(t)
  const file = join(dir, 'catalog.json')
  const pages = []
  const writer = createCatalog({ file, fetchImpl: blocked })
  const reader = createCatalog({
    file,
    key: 'fake-rating-sample',
    fetchImpl: async (url) => {
      if (!url.startsWith('https://artificialanalysis.ai/')) return new Response(null, { status: 503 })
      pages.push(url)
      if (pages.length === 1) await writer.action(denied)
      return Response.json({
        intelligence_index_version: 5.1,
        pagination: { page: 1, total_pages: 2, page_size: 1, has_more: true },
        data: [{}],
      })
    },
  })
  t.after(() => {
    writer.close()
    reader.close()
  })
  await reader.refresh()
  assert.equal(pages.length, 1)
  assert.ok(reader.snapshot().policyBlocked)
  const manifest = join(dir, 'manifest.json')
  await writeFile(manifest, '["openai"]')
  let canceled = false
  const icons = createIconCache({
    file: null,
    manifest,
    resolve:
      ({ signal, read }) =>
      async () => {
        try {
          await read('invalid:', { signal })
        } finally {
          canceled = signal.aborted
        }
      },
  })
  await icons.load()
  await icons.refresh([{ id: 'aurora/foo' }], undefined, () => false)
  assert.ok(canceled)
})

test('pausing while a sync is active cancels it without contacting the backup feed', async (t) => {
  const calls = []
  const catalog = createCatalog({
    file: null,
    fetchImpl: (url, init) =>
      new Promise((resolve, reject) => {
        calls.push(url)
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      }),
  })
  t.after(() => catalog.close())
  const pending = catalog.refresh()
  await catalog.action(denied)
  await pending
  assert.equal(calls.length, 1)
  assert.equal(catalog.snapshot().auto, false)
  assert.equal(catalog.discoverAccounts(), false)
})

test('cross-service keys require distinct ratings credentials, and sharing a provider key needs an explicit second entry', async (t) => {
  const { service, act, calls } = setup(t)
  const activity = []
  const library = createCatalog({
    file: null,
    fetchImpl: async (url) => {
      activity.push(url)
      return new Response(null, { status: 503 })
    },
  })
  const app = createApp(service, library)
  t.after(() => {
    app.emit('shutdown')
    library.close()
  })
  await service.connect(credentials)
  const next = { ...credentials, provider: 'deepseek' }
  const issue = await service.connect(next).then(
    () => null,
    (e) => e,
  )
  assert.ok(issue.reviewKey)
  assert.ok(!issue.message.includes(credentials.apiKey))
  await assert.rejects(service.connect({ ...next, provider: 'moonshot', reviewKey: issue.reviewKey }))
  await service.connect({ ...next, reviewKey: issue.reviewKey })
  await assert.rejects(library.action({ action: 'key', apiKey: credentials.apiKey }))
  assert.deepEqual(activity, [])
  const apiKey = 'fixture-ratings-session'
  await library.action({ action: 'key', apiKey })
  assert.ok(activity.length)
  assert.ok(!JSON.stringify(library.snapshot()).includes(apiKey))
  await assert.rejects(service.connect({ provider: 'moonshot', apiKey }))
  await assert.rejects(service.invoke({ ...task, prompt: 'Notes ' + apiKey }), { code: 'sensitive' })
  await assert.rejects(
    act('save', { ...proxy, type: 'https', auth: true, username: 'demo', password: apiKey }),
    { code: 'credentials' },
  )
  assert.equal(calls.length, 0)
  await library.action({ action: 'clearKey' })
  assert.equal(await service.invoke({ ...task, prompt: 'Notes ' + apiKey }), 'ok')
})
