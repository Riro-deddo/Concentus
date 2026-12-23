import assert from 'node:assert/strict'
import test from 'node:test'
import { appendSelection, browserSelection, maxSelection } from '../shared/browser-quote.mjs'

test('a browser selection carries just the hostname and visible text, never the URL or page metadata', () => {
  const selected = browserSelection({
    host: '127.0.0.1',
    text: '  Button <text> & "label"\r\nline two  ',
    href: 'http://127.0.0.1:5173/private?q=do-not-copy',
    title: 'private page',
  })
  assert.deepEqual(selected, { host: '127.0.0.1', text: 'Button <text> & "label"\nline two' })
  assert.equal(
    appendSelection('Existing draft', selected, false, 'Review spacing', 'Web excerpt'),
    'Existing draft\n\nWeb excerpt · 127.0.0.1\n> Button <text> & "label"\n> line two\n\nReview spacing',
  )
})

test('invalid and oversized selections never silently replace or truncate a draft', () => {
  const valid = { host: 'example.com', text: 'x'.repeat(maxSelection) }
  assert.deepEqual(browserSelection(valid), valid)
  for (const host of ['', 'example.com/path', 'a@b.com', 'api.com?token', 'hi\nthere', null, 0])
    assert.equal(browserSelection({ ...valid, host }), undefined)
  for (const text of ['\0', '  ', null, 'x'.repeat(maxSelection + 1), {}, '🙂'.repeat(2001)])
    assert.equal(browserSelection({ ...valid, text }), undefined)
  assert.equal(browserSelection(undefined), undefined)
})

test('web reply insertion preserves the exact selected JSON instead of appending metadata', () => {
  const selected = { host: 'www.kimi.com', text: '{"tasks":["A","B"]}' }
  assert.equal(appendSelection('', selected, true, 'comment', 'source'), selected.text)
  assert.equal(appendSelection('Earlier', selected, true, '', 'source'), 'Earlier\n\n' + selected.text)
})
