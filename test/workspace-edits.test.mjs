import assert from 'node:assert/strict'
import test from 'node:test'
import { checkContribution, expandEdits } from '../server/workspace-edits.mjs'
import { WorkspaceFileError } from '../server/workspace-files.mjs'

const path = 'src/cart.mjs'
const source = 'const a = 1\nconst b = 2\n'
const selected = [{ path, content: source }]
const change = (find, replace) => ({ find, replace })
const patch = (...edits) => ({ path, edits })

function rejected(files, snapshot = selected) {
  assert.throws(
    () => expandEdits(files, snapshot),
    (e) => e instanceof WorkspaceFileError && !!e.en && !!e.message,
  )
}

test('expand unordered original anchors literally, preserving legacy create, delete and full-file writes', () => {
  const create = { path: 'added.txt', content: 'new' }
  const edits = patch(change('b = 2', 'a = 1'), change('a = 1', "b = '$&'"))
  assert.deepEqual(expandEdits([create, edits], selected), [
    create,
    { path, content: "const b = '$&'\nconst a = 1\n" },
  ])
  assert.equal(selected[0].content, source)
  assert.equal(edits.edits[0].find, 'b = 2')
  for (const content of [null, '', 'rewrite']) {
    assert.deepEqual(expandEdits([{ path, content }], selected), [{ path, content }])
  }
  assert.deepEqual(expandEdits([], selected), [])
})

test('line endings follow the selected file, preserving BOM, unicode and adjacent replacement boundaries', () => {
  const original = '\ufeff甲\r\n乙\r\n丙丁'
  const edits = patch(change('甲\n乙\n', '💡\n'), change('丙', ''), change('丁', '末'))
  assert.equal(expandEdits([edits], [{ path, content: original }])[0].content, '\ufeff💡\r\n末')
  assert.equal(
    expandEdits([patch(change('1\r\nconst', '42\r\nconst'))], selected)[0].content,
    source.replace('1', '42'),
  )
  const mixed = [{ path, content: 'a\r\nb\nc' }]
  rejected([patch(change('\nb', 'x'))], mixed)
  rejected([patch(change('a\r', 'x'))], mixed)
  assert.equal(expandEdits([patch(change('b\nc', 'x'))], mixed)[0].content, 'a\r\nx')
})

test('reject missing, ambiguous and overlapping anchors, even if a prior edit would have made one unique', () => {
  for (const edits of [
    patch(change('const ', '')),
    patch(change('a = 1', 'c = 3'), change('c = 3', 'd')),
    patch(change('a = 1', 'c'), change(' = 1', 'd')),
    patch(change('a = 1', 'c'), change('a = 1', 'd')),
    patch(change('const a', ''), change('const', 'let')),
  ])
    rejected([edits])
  rejected([patch(change('aa', 'x'))], [{ path, content: 'aaa' }])
})

test('a replacement requires an existing selected path and exactly one supported edit format', () => {
  const one = patch(change('a = 1', 'a = 99'))
  for (const file of [
    null,
    {},
    { path },
    { ...one, content: 'override' },
    { ...one, content: null },
    { ...one, path: 'not-selected.js' },
    { path, content: 23 },
    { path, edits: null },
    patch(),
    patch(null),
    patch(change('', 'value')),
    patch(change(123, 'value')),
    patch(change('a = 1', null)),
    patch(change('a = 1', '\ud800')),
    patch({ find: 'a = 1' }),
    { path: '../escape.js', content: 'x' },
  ])
    rejected([file])
  rejected([one], [{ path, content: null }])
  rejected([one, one])
  rejected(null)
})

test('enforce file, batch, replacement count and expanded UTF-8 byte limits', () => {
  rejected(
    [patch(...Array.from({ length: 65 }, (_, i) => change('[' + i + ']', 'x')))],
    [{ path, content: Array.from({ length: 65 }, (_, i) => '[' + i + ']').join('') }],
  )
  rejected([patch(change('a = 1', 'é'.repeat(65536)))])
  const content = 'x'.repeat(128 * 1024)
  rejected([{ path: 'one.js', content }, { path: 'two.js', content }, patch(change('a = 1', '5'))])
  rejected(Array.from({ length: 33 }, (_, i) => ({ path: i + '.txt', content: 'x' })))
})

test('advisories check structured patches without returning source, paths or parser errors', () => {
  const invalid = JSON.stringify({ files: [patch(change('private_key_123', 'secret'))] })
  const valid = JSON.stringify({ files: [patch(change('a = 1', 'a = 3'))] })
  assert.deepEqual(checkContribution(valid, selected), [])
  const notes = checkContribution(['```json', invalid, '```'].join('\n'), selected)
  assert.match(notes.join(' '), /anchor/i)
  assert.doesNotMatch(notes.join(' '), /private|cart|secret/)
  const single = JSON.stringify({ path, content: 'export const missing =' })
  assert.match(checkContribution(single, selected).join(' '), /syntax/i)
  assert.deepEqual(checkContribution('An ordinary review or suggestion.', selected), [])
})

test('check explicit JavaScript without executing it, resolving imports, or emitting untrusted text', () => {
  const fenced = (code) => ['```js', code, '```'].join('\n')
  const valid = "import { test } from 'unresolvable-example'\nexport const n = 1\nthrow Error('must not run')"
  assert.deepEqual(checkContribution(fenced(valid), selected), [])
  const bad = fenced('export const secret = ;')
  const mixed = fenced("import assert from 'node:assert'\nmodule.exports = 1")
  const notes = checkContribution(
    [bad, mixed, '<<<<<<< topic', '=======', '>>>>>>> end', bad].join('\n'),
    selected,
  )
  assert.match(notes.join(' '), /syntax/i)
  assert.match(notes.join(' '), /CommonJS/)
  assert.doesNotMatch(notes.join(' '), /secret|topic|node:assert/)
  assert.ok(notes.length <= 3)
  assert.equal(new Set(notes).size, notes.length)
})
