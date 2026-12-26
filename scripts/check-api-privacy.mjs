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
  const { ApiSummary } = await vite.ssrLoadModule('/src/ApiSummary.tsx')
  const api = { provider: 'deepseek', model: 'secret-marker', instruction: '' }
  const local = { ...api, provider: 'codex', material: '/home/secret-marker 192.168.0.1' }
  const secret = 'C:\\Users\\secret-marker\\draft.md'
  const spec = { mode: 'single', steps: [api, local], demo: false, prompt: 'A task' }
  function render(update = {}, steps = [api, local], context = []) {
    const props = {
      clients: [{ id: 'deepseek', apiStatus: { enabled: false } }],
      spec: { ...spec, ...update },
      steps,
      context,
      edit() {},
    }
    const before = JSON.stringify(props)
    const html = renderToStaticMarkup(createElement(ApiSummary, props))
    assert.equal(JSON.stringify(props), before)
    assert.doesNotMatch(html, /secret-marker|<mark>|<pre>|192\.168\.0\.1|\/home\/|C:\\Users|[a-f0-9]{4}::1/)
    return html
  }
  assert.equal(render(), '')
  assert.equal(render({ demo: true, prompt: secret }), '')
  assert.equal(render({ prompt: secret, sharedMaterial: secret }, [local]), '')
  assert.equal(render({ prompt: 'https://example.org/ 203.0.113.1 172.32.0.1 192.168.400.1' }), '')
  assert.equal(render({ steps: [{ ...api, material: secret }, api] }, [api]), '')
  assert.equal(render({ mode: 'relay', tokenLimit: 512 }, [{ ...api, instruction: secret }]), '')
  assert.match(render({ mode: 'relay' }, [{ ...api, instruction: secret }]), /步骤指令.*本机路径/)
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
  const lang = await vite.ssrLoadModule('\0test-language')
  lang.english()
  assert.match(render({ thread: {}, prompt: secret }), /Task and conversation.*Local path/)
  assert.match(render({}, [api], ['secret-marker 192.168.0.1']), /Resume context.*Local network address/)
  console.log('PASS bilingual local-information notices, recipient scope and no raw text in the API summary')
} finally {
  await vite.close()
}
