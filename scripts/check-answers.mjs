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
  const { alignAnswers, numberRanges } = await vite.ssrLoadModule('/src/alignAnswers.ts')
  assert.deepEqual(
    numberRanges('P95 延迟 300 ms，P99 为 450ms').map((n) => n.value),
    ['300ms', '450ms'],
  )
  const figures = '1. 🪙 ￥１，２００.５０\r\n２、耗时 ５００ 毫秒，成功率 ９９．５％\n- 温差 −3°C'
  const matches = numberRanges(figures)
  assert.deepEqual(
    matches.map(({ start, end }) => figures.slice(start, end)),
    ['￥１，２００.５０', '５００ 毫秒', '９９．５％', '−3°C'],
  )
  assert.deepEqual(
    matches.map(({ value }) => value),
    ['¥1200.50', '500ms', '99.5%', '-3°C'],
  )
  assert.deepEqual(
    numberRanges('120－3×12＋（5－2）＝87个').map((n) => n.value),
    ['120', '3', '12', '5', '2', '87'],
  )
  assert.deepEqual(
    numberRanges('−1 + +2 - 3 = -2').map((n) => n.value),
    ['-1', '+2', '3', '-2'],
  )
  assert.deepEqual(
    numberRanges('10:05 2.5e-3 s，15%').map((n) => n.value),
    ['10:05', '2.5e-3s', '15%'],
  )
  function aligned(a, b) {
    const result = alignAnswers(a, b)
    assert.equal(result.kind, 'ready')
    assert.equal(result.rows.map((r) => r.left).join(''), a)
    assert.equal(result.rows.map((r) => r.right).join(''), b)
    for (const row of result.rows) {
      assert.equal(row.kind === 'same', row.left === row.right)
      assert.equal(row.kind === 'left', !row.right)
      assert.equal(row.kind === 'right', !row.left)
      if (!row.parts) continue
      const read = (omit) =>
        row.parts
          .filter((p) => !p[omit])
          .map((p) => p.value)
          .join('')
      assert.equal(read('added'), row.left)
      assert.equal(read('removed'), row.right)
    }
    return result.rows
  }
  const a = '## 行程\r\n\r\n步行到公园。休息 5 分钟。自由活动。\n- 预算 100 元\n- 返程坐地铁'
  const b = '## 行程\r\n\r\n步行到公园。购买门票。休息 15 分钟。自由活动。\n- 预算 120 元\n- 返程坐地铁'
  const trip = aligned(a, b)
  assert.deepEqual(
    trip.map((r) => r.kind),
    ['same', 'right', 'changed', 'same', 'changed', 'same'],
  )
  assert.equal(trip[1].right, '购买门票。')
  assert.equal(trip[2].left, '休息 5 分钟。')
  assert.ok(trip[2].parts.some((p) => p.added && p.value === '15'))
  assert.equal(aligned(b, a)[1].kind, 'left')
  assert.equal(trip.filter((r) => r.numbersChanged).length, 2)
  assert.equal(aligned('1. 时长 ５００ 毫秒', '2. 时长 500 ms')[0].numbersChanged, false)
  assert.equal(aligned('延迟 300ms', '延迟 300s')[0].numbersChanged, true)
  assert.equal(aligned('Timeout 6 minutes', 'Timeout 6 hours')[0].numbersChanged, true)
  const amounts = aligned('预算 ¥500', 'Price $99')
  assert.deepEqual(
    amounts.map((r) => r.kind),
    ['left', 'right'],
  )
  assert.ok(amounts.every((r) => !r.parts))
  assert.equal(alignAnswers('1. 预算', '1. Cost').kind, 'unaligned')
  const phases = aligned('发出 12 个；退货 5 个，最终可售 20 个。', '发出 12 个；退货 5 个；最终可售 23 个。')
  assert.equal(phases.at(-1).left, '最终可售 20 个。')
  assert.equal(phases.at(-1).right, '最终可售 23 个。')
  const quote = aligned('1. Fee $9.75\n2. Tax 10%\n3. Lunch', '1. Fee $8.25\n2. Tax 15%\n3. Lunch')
  assert.deepEqual(
    quote.map((r) => !!r.numbersChanged),
    [true, true, false],
  )
  const moved = aligned('First. Red apples. Last.', 'First. New. Red apples. Last.')
  assert.equal(moved[1].right, 'New. ')
  const separate = aligned('## Plan\nThe sun is bright.\nGo home.', '## Plan\nThe cat is black.\nGo home.')
  assert.deepEqual(
    separate.map((r) => r.kind),
    ['same', 'left', 'right', 'same'],
  )
  const code = aligned('~~~js\nconst s = "Before. Next."\n~~~\n', '~~~js\nconst s = "After. Next."\n~~~\n')
  assert.equal(code.length, 1)
  assert.ok(code[0].parts)
  aligned('🍏\r\n\nＡ sample  text\r', '🍏\n\nＡ sample text\n')
  const common = 'same line\n'.repeat(3200)
  assert.equal(aligned(common + 'one', common + 'two')[0].left, common)
  assert.equal(alignAnswers('same', 'same').kind, 'same')
  assert.equal(alignAnswers('x'.repeat(128001), 'x').kind, 'too-long')
  assert.equal(alignAnswers('apple', '北极熊').kind, 'unaligned')
  assert.equal(alignAnswers('a\n'.repeat(18000), 'b\n'.repeat(18000)).kind, 'unaligned')
  assert.equal(alignAnswers('a 9\n'.repeat(200), 'b 8\n'.repeat(200)).kind, 'unaligned')
  const { highlights, readingRows } = await vite.ssrLoadModule('/src/diffHighlights.ts')
  function marked(row, side, numeric = false) {
    return highlights(row, side, numeric).map(({ start, end }) => row[side].slice(start, end))
  }
  const pair = readingRows(amounts)[0]
  assert.equal(pair.kind, 'distinct')
  assert.deepEqual(marked(pair, 'left', true), ['¥500'])
  assert.deepEqual(marked(pair, 'right', true), ['$99'])
  const direction = { kind: 'changed', left: '通过率更高', right: '通过率低于预期' }
  assert.deepEqual(marked(direction, 'left'), ['更高'])
  assert.deepEqual(marked(direction, 'right'), ['低于'])
  assert.deepEqual(marked(direction, 'left', true), [])
  const swapped = aligned('A $10 B $20', 'A $20 B $10')[0]
  assert.deepEqual(marked(swapped, 'left', true), ['$10', '$20'])
  const fee = aligned('耗时 ２０ ms', '耗时 15 秒')[0]
  assert.deepEqual(marked(fee, 'left', true), ['２０ ms'])
  assert.deepEqual(marked(fee, 'right', true), ['15 秒'])
  console.log('Run modes, answer rendering, link handling and bilingual text differences passed.')
} finally {
  await vite.close()
}
