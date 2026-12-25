// Exercise the actual TSX components with the build dependencies installed.
// The local runtime and node --test continue to work in a release without npm.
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
      name: 'english-for-static-tests',
      enforce: 'pre',
      resolveId(id) {
        if (id === './i18n') return '\0test-language'
      },
      load(id) {
        if (id === '\0test-language') return "export const t=(_,en)=>en; export const language=()=> 'en'"
      },
    },
  ],
})
try {
  const { ModeSelect } = await vite.ssrLoadModule('/src/ModeSelect.tsx')
  for (const compact of [false, true]) {
    for (const [mode, compare, label, auto] of [
      ['single', false, 'Single'],
      ['parallel', false, 'Team'],
      ['parallel', true, 'Compare'],
      ['relay', false, 'Relay'],
      ['parallel', false, 'Auto', true],
    ]) {
      const markup = renderToStaticMarkup(
        createElement(ModeSelect, { draft: { mode, compare, auto }, compact }),
      )
      assert.match(markup, /role="group" aria-label="Run mode"/)
      const buttons = markup.match(/<button\b.*?<\/button>/g)
      assert.equal(buttons.length, 5)
      assert.ok(buttons.every((b) => b.includes('type="button"')))
      assert.deepEqual(
        buttons
          .filter((b) => b.includes('aria-pressed="true"'))
          .map((b) => b.split('</svg>')[1].split('<')[0]),
        [label],
      )
    }
  }
  const packets = []
  globalThis.self = { postMessage: (message) => packets.push(message) }
  try {
    await vite.ssrLoadModule('/src/token-worker.ts')
    self.onmessage({ data: { id: 1, text: 'Hello, world!' } })
    self.onmessage({ data: { id: 2, text: '<|endofprompt|>' } })
    assert.deepEqual(packets, [
      { id: 1, count: 4 },
      { id: 2, count: 7 },
    ])
  } finally {
    delete globalThis.self
  }
  const { AnswerBody } = await vite.ssrLoadModule('/src/AnswerBody.tsx')
  const { diffAnswers } = await vite.ssrLoadModule('/src/diffText.ts')
  const render = (text) => renderToStaticMarkup(createElement(AnswerBody, { text }))
  assert.doesNotMatch(
    render('[browser](https://side-browser.concentus.invalid/?open=https%3A%2F%2Fexample.com)'),
    /href=/,
  )
  const formatted = render('## Title\n\n|Name|Value|\n|---|---|\n|测试|42|\n\n```js\nconst a = 1\n```')
  assert.match(formatted, /<table>/)
  assert.match(formatted, /<td[^>]*>测试<\/td>/)
  assert.match(formatted, /Copy code/)
  assert.match(formatted, /Original/)
  const mixed = render(
    [
      '**Hi** [source](https://example.org/item)',
      '<script>alert(1)</script>',
      '<img src="https://example.org/image">',
      '![thumbnail](https://example.org/file)',
      '[bad](javascript:alert(1)) [local](file:///example) [relative](/url)',
      '[private](https://user:pass@example.org) [data](data:text/plain,example)',
    ].join('\n\n'),
  )
  assert.doesNotMatch(mixed, /<(?:script|img|iframe|style|object)\b/i)
  assert.match(mixed, /&lt;script&gt;/)
  assert.deepEqual(mixed.match(/href="[^"]*"/g), ['href="https://example.org/item"'])
  assert.match(mixed, /noopener noreferrer/)
  assert.match(render('# Heading\n' + 'a'.repeat(64000)), /^<pre/)
  assert.match(render('plain <text> & words'), /plain &lt;text&gt; &amp; words/)

  for (const [a, b] of [
    ['下周一 5 分钟', '下周三 15 分钟'],
    ['One   red apple.\r\n', 'One green apple.\n'],
    ['🍏 一起写代码', '🍎  一起写代码'],
    ['# heading\n' + 'line\n'.repeat(3200), '# new title\n' + 'line\n'.repeat(3200)],
  ]) {
    const result = diffAnswers(a, b)
    assert.ok(result.parts)
    assert.equal(
      result.parts
        .filter((p) => !p.added)
        .map((p) => p.value)
        .join(''),
      a,
    )
    assert.equal(
      result.parts
        .filter((p) => !p.removed)
        .map((p) => p.value)
        .join(''),
      b,
    )
  }
  assert.equal(diffAnswers('x', 'x').kind, 'same')
  assert.equal(diffAnswers('x'.repeat(128001), 'x').kind, 'too-long')
  assert.equal(diffAnswers('x'.repeat(24001), 'y').kind, 'unaligned')
  console.log('Run modes, answer rendering, link handling and bilingual text differences passed.')
} finally {
  await vite.close()
}
