import test from 'node:test'
import { createConnections } from '../server/connections.mjs'
import { scanPrivacy, maskCredentials } from '../shared/privacy-review.mjs'
import assert from 'node:assert/strict'

test('preview, local masking and actual admission agree on ten credential shapes on direct and proxy routes', async () => {
  const messages = []
  const clients = createConnections({
    native: { discover: async () => [] },
    fetchImpl: async () => assert.fail('No network allowed'),
    transport: async (url, init, proxy) => {
      messages.push({ task: JSON.parse(init.body).messages[0].content, proxy: !!proxy })
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] })
    },
  })
  const key = 'inert-application-value-for-offline-review'
  const provider = 'deepseek'
  const fixtures = [
    ['01', 'sk-' + 'test'.repeat(10)],
    ['02', 'ghp_' + 'T2'.repeat(18)],
    ['03', 'AIza' + 'U3'.repeat(18)],
    ['04', 'AKIA' + 'A4'.repeat(8)],
    ['05', '-----BEGIN OPENSSH PRIVATE KEY-----\nTEST-ONLY\n-----END OPENSSH PRIVATE KEY-----'],
    ['06', 'Authorization: Bearer exampleToken98abcdef'],
    ['07', 'postgres://operator:demo-password-4321@db.invalid/data'],
    ['08', '密码：42'],
    ['09', 'DB_PASSWORD="1234"'],
    ['10', JSON.stringify({ history: JSON.stringify({ token: 'synthetic-marker-12345' }) })],
  ].map(([id, text]) => [id, 'C:\\Users\\synthetic\\work 192.168.0.1 fe80::12 localhost UTC+8\n' + text])
  await clients.connect({ provider, apiKey: key })
  const save = async (enabled) =>
    await clients.configureApi(provider, {
      action: 'save',
      revision: clients.apiSettings(provider).settings.revision,
      settings: {
        enabled,
        autoRefresh: false,
        ...(enabled ? { type: 'https', host: 'demo.invalid', port: 8081, auth: false } : {}),
      },
    })
  for (const proxy of [false, true]) {
    if (proxy) await save(true)
    for (const [id, prompt] of fixtures) {
      assert.ok(scanPrivacy(prompt).includes('credential'), id)
      assert.equal(maskCredentials(prompt), '••••••', id)
      await assert.rejects(clients.invoke({ provider, model: 'deepseek-chat', prompt }), {
        code: 'sensitive',
      })
      assert.equal(messages.length, 0)
    }
  }
  await clients.clear()
})
