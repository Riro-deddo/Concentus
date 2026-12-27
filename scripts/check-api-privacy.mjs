// Run after npm ci. Render just the confirmation panel with synthetic material.
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
  plugins: [
    {
      name: 'local-test-language',
      enforce: 'pre',
      resolveId(id) {
        if (id === './i18n') return '\0test-language'
      },
      load(id) {
        if (id === '\0test-language')
          return "export let en = false; export const language = () => en ? 'en' : 'zh'; export const t = (a,b) => en ? b : a; export const systemText = text => text; export const english=()=>{en=true}"
      },
    },
  ],
})
try {
  const { ApiSummary, outboundFields } = await vite.ssrLoadModule('/src/ApiSummary.tsx')
  const api = { provider: 'deepseek', model: 'secret-marker', instruction: '' }
  const local = { ...api, provider: 'codex', material: '/home/secret-marker 192.168.0.1' }
  const secret = 'C:\\Users\\secret-marker\\draft.md'
  const spec = { mode: 'single', steps: [api, local], demo: false, prompt: 'A task' }
  function render(update = {}, steps = [api], context = []) {
    const props = {
      clients: [
        { id: 'deepseek', apiStatus: { enabled: false, host: 'secret-marker' } },
        { id: 'moonshot', apiStatus: { enabled: true, host: 'secret-marker' } },
      ],
      spec: { ...spec, ...update },
      steps,
      context,
      edit() {},
    }
    const before = JSON.stringify(props)
    const html = renderToStaticMarkup(createElement(ApiSummary, props))
    assert.equal(JSON.stringify(props), before)
    assert.doesNotMatch(
      html,
      /secret-marker|<mark>|<pre|192\.168\.0\.1|\/home\/|C:\\Users|[a-f0-9]{4}::1|Asia\/Tokyo/,
    )
    return html
  }
  assert.match(render(), /发送预览/)
  assert.doesNotMatch(render(), /role="status"|A task/)
  assert.match(render(), /api-summary.*沿用当前网络/)
  assert.equal(render({}, []), '')
  assert.equal(render({ demo: true, prompt: secret }), '')
  assert.match(render({ prompt: secret }, [local]), /定向资料.*Codex.*本机路径/)
  assert.doesNotMatch(
    render({ prompt: 'https://example.org/ 203.0.113.1 172.32.0.1 192.168.400.1' }),
    /role="status"/,
  )
  assert.doesNotMatch(render({ steps: [{ ...api, material: secret }, api] }, [api]), /role="status"/)
  assert.doesNotMatch(
    render({ mode: 'relay', tokenLimit: 512 }, [{ ...api, instruction: secret }]),
    /role="status"/,
  )
  assert.match(render({ mode: 'relay' }, [{ ...api, instruction: secret }]), /步骤指令.*本机路径/)
  assert.match(render({ prompt: '2026-07-01T13:00:00+08:00' }), /任务正文.*时区/)
  assert.match(render({ sharedMaterial: 'Asia/Tokyo' }), /共享资料.*时区/)
  assert.match(render({ prompt: 'token=secret-marker' }), /任务正文.*疑似凭据/)
  assert.doesNotMatch(
    render({}, [api], [{ provider: 'codex', label: 'Hidden', text: secret }]),
    /Hidden|role="status"/,
  )
  assert.deepEqual(outboundFields({ spec, steps: [api] }), [{ label: '任务正文', text: spec.prompt }])
  const instruction = 'Only check grammar'
  const relay = { ...api, instruction }
  const context = [{ label: 'Draft', text: 'Draft text' }]
  const sharedMaterial = 'Shared'
  assert.deepEqual(
    outboundFields({ spec: { ...spec, mode: 'relay', sharedMaterial }, steps: [relay, local], context }).map(
      (f) => [f.text, f.provider],
    ),
    [
      [spec.prompt, undefined],
      [sharedMaterial, undefined],
      [instruction, api.provider],
      [local.material, local.provider],
      ['Draft text', undefined],
    ],
  )
  const html = render({ prompt: secret, sharedMaterial: '[secret-marker]\n192.168.0.1' }, [
    local,
    { ...api, material: '/home/secret-marker' },
  ])
  assert.match(html, /任务正文.*本机路径/)
  assert.match(html, /共享资料.*局域网地址/)
  assert.match(html, /定向资料.*DeepSeek.*本机路径/)
  assert.match(html, /返回编辑/)
  for (const prompt of [
    '10.0.0.1',
    'localhost:1234',
    '127.0.0.1',
    '172.16.0.9',
    '172.31.1.1',
    '169.254.1.1',
    'http://[::1]',
    'fe80::1',
    'fd01::1',
  ]) {
    assert.match(render({ prompt }), /任务正文.*局域网地址/)
  }
  for (const prompt of [
    '/Users/test',
    'C:/Users/test',
    '\\\\fileserver\\folder',
    '~/file',
    '/mnt/work',
    'file:///D:/test',
  ]) {
    assert.match(render({ prompt }), /任务正文.*本机路径/)
  }
  const { ConnectionBudget, planConnections } = await vite.ssrLoadModule('/src/ConnectionBudget.tsx')
  function reservations(maxCalls) {
    const task = {
      ...spec,
      mode: 'parallel',
      steps: [local, api],
      team: {
        lead: 0,
        reviewer: 1,
        auto: true,
        independent: true,
        live: true,
        rounds: 2,
        callBudget: 6,
      },
    }
    const plan = planConnections(task, [
      { id: 'deepseek', apiStatus: { maxCalls, maxOutput: 256, host: secret } },
    ])
    assert.equal(plan.blocked, maxCalls < 2)
    const html = renderToStaticMarkup(createElement(ConnectionBudget, { spec: task, plan }))
    assert.doesNotMatch(html, /secret-marker|192\.168\.0\.1/)
    return html
  }
  assert.match(reservations(1), /role="alert".*不足/)
  assert.match(
    reservations(2),
    /DeepSeek.*剩余 2 次.*必需 2.*含终审 1 次.*可选 ≤ 0.*256 Token.*仅保留必需步骤/,
  )
  const lang = await vite.ssrLoadModule('\0test-language')
  lang.english()
  assert.match(
    reservations(2),
    /DeepSeek.*2 left.*2 required.*incl. final review.*Optional ≤ 0.*Keep required steps only/,
  )
  assert.match(render({ thread: {}, prompt: secret }), /Task and conversation.*Local path/)
  assert.match(
    render({}, [api], [{ label: 'Resume context', text: 'secret-marker 192.168.0.1' }]),
    /Resume context.*Local network address/,
  )
  assert.match(render({ prompt: 'GMT-7' }), /Send preview/)
  assert.match(render({ prompt: 'Asia/Tokyo' }), /Time zone or UTC offset/)
  assert.match(render({ prompt: 'password: secret-marker' }), /Possible credential/)
  for (const provider of ['openwebui', 'pangu', 'codex', 'ollama', 'deepseekWeb']) {
    const html = render({ prompt: 'Asia/Tokyo' }, [{ ...api, provider }])
    assert.match(html, /Time zone or UTC offset/)
    assert.doesNotMatch(html, /api-summary/)
  }
  console.log('PASS bilingual local-information notices, recipient scope and no raw text in the API summary')
} finally {
  await vite.close()
}
