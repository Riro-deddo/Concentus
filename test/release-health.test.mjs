import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.mjs'
test('shell health is desktop-only, verified before scanning clients, with setup protected', async (t) => {
  let scans = 0
  const key = 'e'.repeat(64)
  const clients = {
    discover: async () => {
      scans++
      return []
    },
    browserLogin: async () => {},
    qwenLogin: async () => {},
  }
  for (const desktopSecret of [undefined, key]) {
    const app = createApp(clients, undefined, {
      desktopSecret,
      setup: { busy: () => true, decorate: (x) => x, close() {} },
    })
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    t.after(() => {
      app.closeAllConnections()
      app.close()
      app.emit('shutdown')
    })
    const origin = 'http://127.0.0.1:' + app.address().port
    const url = origin + '/api/health'
    const headers = { 'x-local-client': '1' }
    assert.equal((await fetch(url, { headers })).status, desktopSecret ? 403 : 404)
    const status = origin + '/api/status'
    if (desktopSecret) {
      assert.equal((await fetch(status, { headers })).status, 403)
      headers['x-concentus-desktop'] = key
    }
    const response = await fetch(status, { headers })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok' })
    assert.equal(scans, 0)
    if (!desktopSecret) continue
    const reply = await fetch(url, { headers })
    assert.equal(reply.status, 200)
    assert.deepEqual(await reply.json(), { desktop: true, status: 'ok' })
    assert.equal(scans, 0)
    for (const path of ['login', 'qwen-login', 'browser-login', 'workspace', 'run']) {
      const body =
        path === 'run'
          ? { mode: 'single', steps: [{ provider: 'codex', model: '' }], prompt: 'test' }
          : { action: 'start', provider: 'codex' }
      const r = await fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: { ...headers, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      assert.equal(r.status, 409, path)
    }
  }
})
