import assert from 'node:assert/strict'
import test from 'node:test'
import { containsConnectionKey, createConnection, isUnauthorized } from '../pages/api.mjs'
import { canRemember, forget, forgetAll, remember, restore } from '../pages/remember.mjs'

const baseURL = 'https://gateway.example/v1'
const other = 'https://second.example/v1'
const key = 'gateway-test-token-for-device-memory-123'
const page = 'https://user.example/Concentus/'
const catalog = { data: [{ id: 'deepseek/example' }, { id: 'kimi/example' }] }

// Node lacks IndexedDB. Model transaction events and structured cloning here,
// using real WebCrypto operations. The Pages browser suite covers the actual DB.
function browser(t) {
  const databases = new Map()
  const location = { href: page }
  const settings = { deny: false, status: 200 }
  const indexedDB = {
    open(name) {
      if (settings.deny) throw Error(key)
      const open = {}
      queueMicrotask(() => {
        let cancelled = false
        const rows = databases.get(name) ?? new Map()
        open.transaction = {
          abort() {
            cancelled = true
          },
        }
        open.result = {
          close() {},
          createObjectStore() {
            databases.set(name, rows)
          },
          transaction() {
            const request = (result) => {
              const req = { result: structuredClone(result) }
              queueMicrotask(() => req.onsuccess?.())
              return req
            }
            const tx = {
              abort() {
                cancelled = true
                tx.onabort()
              },
              objectStore() {
                return {
                  put(row) {
                    rows.set(row.id, structuredClone(row))
                    return request(row.id)
                  },
                  getAll() {
                    return request([...rows.values()])
                  },
                  get(id) {
                    return request(rows.get(id))
                  },
                  delete(id) {
                    rows.delete(id)
                    return request()
                  },
                  clear() {
                    rows.clear()
                    return request()
                  },
                }
              },
            }
            setImmediate(() => {
              if (!cancelled) tx.oncomplete()
            })
            return tx
          },
        }
        if (!databases.has(name)) open.onupgradeneeded()
        if (cancelled) open.onerror({ preventDefault() {} })
        else open.onsuccess()
      })
      return open
    },
  }
  for (const [name, value] of Object.entries({ indexedDB, window: { location } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else delete globalThis[name]
    })
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(catalog, { status: settings.status }),
  )
  function gateway(options = {}) {
    const connection = createConnection({ kind: 'gateway', baseURL, key, ...options })
    t.after(() => connection.dispose())
    return connection
  }
  return { databases, location, settings, fetch, gateway }
}

test('storage is opt-in and limited to actual verified HTTPS gateways with a dedicated access code', async (t) => {
  const { gateway, databases, settings } = browser(t)
  const c = gateway()
  assert.deepEqual(await restore('zh'), [])
  await assert.rejects(remember(c))
  await c.refresh()
  await assert.rejects(remember({ ...c, baseURL: other }))
  assert.equal(canRemember(baseURL, key), true)
  for (const [url, value] of [
    [baseURL, 'short-key'],
    [baseURL, 'sk-' + key],
    [baseURL, 'x'.repeat(257)],
    [baseURL + '?token=test', key],
    ['https://api.moonshot.cn/v1', key],
    ['https://api.deepseek.com', key],
    ['https://ark.cn-beijing.volces.com/api/v3', key],
    ['http://localhost:4455/v1', key],
  ])
    assert.equal(canRemember(url, value), false)
  for (const client of [
    gateway({ kind: 'openrouter', key: 'sk-or-' + key }),
    gateway({ baseURL: 'http://localhost:4455/v1' }),
    gateway({ key: 'short-key' }),
    gateway({ models: ['local/one'] }),
  ]) {
    await client.refresh()
    await assert.rejects(remember(client))
  }
  settings.status = 401
  await assert.rejects(c.refresh(), isUnauthorized)
  await assert.rejects(remember(c))
  c.dispose()
  await assert.rejects(remember(c))
  assert.equal(databases.size, 0)
})

test('saved records are opaque, non-exportable and path bound, and restore sends zero requests', async (t) => {
  const { gateway, databases, location, fetch } = browser(t)
  const c = gateway({ label: 'My gateway' })
  await c.refresh()
  assert.equal(databases.size, 0)
  await remember(c)
  c.dispose()
  assert(!containsConnectionKey(key))
  const [rows] = databases.values()
  const [row] = rows.values()
  assert.equal(row.deviceKey.extractable, false)
  await assert.rejects(crypto.subtle.exportKey('raw', row.deviceKey))
  assert.deepEqual(Object.keys(row).sort(), ['data', 'deviceKey', 'id', 'iv', 'savedAt'])
  for (const text of [key, baseURL, 'My gateway', 'kimi/example']) {
    assert(!JSON.stringify(row).includes(text))
    assert(!new TextDecoder().decode(row.data).includes(text))
  }
  location.href = 'https://user.example/other/'
  assert.deepEqual(await restore('en'), [])
  location.href = page + '?q=unrelated#test'
  const [live] = await restore('zh')
  t.after(() => live.dispose())
  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(live.models, [])
  assert.equal(live.baseURL, baseURL)
  assert.equal(live.label, 'My gateway')
  assert(!JSON.stringify(live).includes(key))
  assert.deepEqual(
    (await live.refresh()).map((m) => m.id),
    ['deepseek/example', 'kimi/example'],
  )
  const [url, init] = fetch.mock.calls[1].arguments
  assert.equal(url, baseURL + '/models')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers.Authorization, 'Bearer ' + key)
})

test('damaged rows cannot redirect a token or block another valid gateway; expiry is never extended by reads', async (t) => {
  const { gateway, databases, fetch } = browser(t)
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  for (const url of [baseURL, other]) {
    const c = gateway({ baseURL: url })
    await c.refresh()
    await remember(c)
    c.dispose()
  }
  const [rows] = databases.values()
  const [first] = rows.values()
  new Uint8Array(first.data)[0] ^= 1
  const warning = t.mock.fn()
  const [live] = await restore('zh', warning)
  assert.equal(warning.mock.callCount(), 1)
  assert.deepEqual(warning.mock.calls[0].arguments, [])
  assert.equal(live.baseURL, other)
  live.dispose()
  assert.equal(rows.size, 1)
  clock.mock.mockImplementation(() => now + 30 * 86400000)
  assert.deepEqual(await restore('en', warning), [])
  assert.equal(warning.mock.callCount(), 1)
  assert.equal(rows.size, 0)
  assert.equal(fetch.mock.callCount(), 2)
})

test('authenticated metadata prevents moving or extending a saved authorization', async (t) => {
  const { gateway, databases, location, fetch } = browser(t)
  const c = gateway()
  await c.refresh()
  await remember(c)
  c.dispose()
  const [[name, rows]] = databases
  const [original] = rows.values()
  rows.clear()
  const altered = { ...original, id: '0'.repeat(64) }
  rows.set(altered.id, altered)
  rows.set(original.id, { ...original, savedAt: original.savedAt - 1 })
  const warning = t.mock.fn()
  assert.deepEqual(await restore('en', warning), [])
  assert.equal(warning.mock.callCount(), 1)
  assert.equal(rows.size, 0)
  location.href = page + 'another/'
  rows.set(original.id, original)
  databases.set(name + 'another/', rows)
  assert.deepEqual(await restore('en', warning), [])
  assert.equal(warning.mock.callCount(), 2)
  assert.equal(fetch.mock.callCount(), 1)
  assert(!containsConnectionKey(key))
})

test('forget is ordered after pending writes, and clearing all also removes device keys', async (t) => {
  const { gateway, databases } = browser(t)
  const a = gateway()
  const b = gateway({ baseURL: other })
  await Promise.all([a.refresh(), b.refresh()])
  await Promise.all([remember(a), remember(b), forget(baseURL + '/')])
  const [rows] = databases.values()
  assert.equal(rows.size, 1)
  const [live] = await restore('en')
  assert.equal(live.baseURL, other)
  live.dispose()
  await Promise.all([remember(a), forgetAll()])
  assert.equal(rows.size, 0)
  assert.deepEqual(await restore('en'), [])
  const interrupted = remember(a)
  a.dispose()
  await assert.rejects(interrupted)
  assert.equal(rows.size, 0)
})

test('storage denial is sanitized and never falls back to unencrypted storage', async (t) => {
  const { gateway, settings, databases } = browser(t)
  const c = gateway()
  await c.refresh()
  settings.deny = true
  await assert.rejects(remember(c), { message: 'unavailable' })
  await assert.rejects(forget(baseURL), { message: 'unavailable' })
  await assert.rejects(forgetAll(), { message: 'unavailable' })
  const warning = t.mock.fn()
  assert.deepEqual(await restore('en', warning), [])
  assert.equal(warning.mock.callCount(), 1)
  assert.equal(databases.size, 0)
})
