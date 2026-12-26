import assert from 'node:assert/strict'
import test from 'node:test'
import { appendSelection, browserSelection, maxSelection } from '../shared/browser-quote.mjs'
import { allocateMaterials } from '../shared/materials.mjs'

test('a browser selection keeps only the public hostname and selected text', () => {
  const selected = browserSelection({
    host: 'docs.example.com',
    text: '  Button <text> & "label"\r\nline two  ',
    href: 'https://docs.example.com/private?q=do-not-copy',
    title: 'private page',
  })
  assert.deepEqual(selected, { host: 'docs.example.com', text: 'Button <text> & "label"\nline two' })
  assert.equal(
    appendSelection('Existing draft', selected, false, 'Review spacing', 'Web excerpt'),
    'Existing draft\n\nWeb excerpt · docs.example.com\n> Button <text> & "label"\n> line two\n\nReview spacing',
  )
})

test('numeric addresses and private names stay out of both the preview and the prompt', () => {
  for (const host of [
    '127.0.0.1',
    '192.168.1.22',
    '8.8.8.8',
    '127.1',
    '2130706433',
    '0x7f.0x01',
    '[::1]',
    '::1',
    '[2001:db8::1]',
    '::ffff:192.0.2.1',
    'localhost',
    'machine',
    'app.LOCALHOST.',
    'build.local',
    'svc.cluster.local',
    'devbox.project.internal',
    'service.LAN',
    'server.home.arpa',
    'site.intranet',
    'test.corp',
    'printer.home',
    'device.ｌｏｃａｌ',
    'user.192.0.2.9.nip.io',
  ]) {
    const text = 'The user explicitly selected 127.0.0.1'
    assert.deepEqual(browserSelection({ host, text }), { host: '', text }, host)
    const raw = { host, text }
    assert.equal(appendSelection('', raw, false, '', 'Web excerpt'), 'Web excerpt\n> ' + text, host)
    assert.equal(appendSelection('', raw, true, '', 'Web excerpt'), text, host)
  }
})

test('quoting a local page later as an attachment preserves only the selected text and comment', () => {
  const selected = browserSelection({ host: 'machine.lan', text: 'verbatim body' })
  const text = appendSelection('', selected, false, 'comment', 'Web excerpt')
  const { sharedMaterial } = allocateMaterials([{ name: 'Web excerpt', text, to: '*' }], [])
  assert.equal(sharedMaterial, '[Web excerpt]\nWeb excerpt\n> verbatim body\n\ncomment')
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
