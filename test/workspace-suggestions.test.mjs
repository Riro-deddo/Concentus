import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { createWorkspace } from '../server/workspace.mjs'
import { pairedFiles } from '../shared/workspace-tests.mjs'

test('module suggestions respect package boundaries and skip ambiguous common names', () => {
  const paths = ['alpha/tests/helpers.test.mjs', 'beta/tests/helpers.test.mjs', 'tests/index.test.mjs']
  assert.deepEqual(pairedFiles('alpha/src/helpers.mjs', paths), [paths[0]])
  assert.deepEqual(pairedFiles('alpha/src/helpers.mjs', [paths[1]]), [])
  assert.deepEqual(pairedFiles('gamma/src/helpers.mjs', paths), [])
  assert.deepEqual(pairedFiles('alpha/src/index.mjs', paths), [])
  assert.deepEqual(pairedFiles('test/test_basket.py', ['src/basket.py']), ['src/basket.py'])
})

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-suggestions-')))
  const invoke = t.mock.fn(),
    discover = t.mock.fn()
  const workspace = createWorkspace({ invoke, discover })
  t.after(async () => {
    workspace.close()
    assert.equal(invoke.mock.callCount(), 0)
    assert.equal(discover.mock.callCount(), 0)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  for (const dir of ['src', 'test', 'docs']) await mkdir(join(root, dir))
  for (const [path, text] of Object.entries({
    'src/LoginButton.tsx':
      "import { session } from './session'\nimport './private-key.json'\nexport const hint='验证码超时'",
    'src/session.ts': 'export const session = "DO_NOT_SHARE_ME"',
    'test/LoginButton.spec.tsx': "import '../src/LoginButton'",
    'src/utils.ts': 'export function parseRecords() {}',
    'src/private-key.json': '{}',
    'docs/help.md': 'A quoted diagnostic includes ERR_REFRESH_BLOCKED',
    '.env': 'DO_NOT_SHARE_ME',
  }))
    await writeFile(join(root, path), text)
  const call = (data, signal = new AbortController().signal) =>
    workspace.handle({ language: 'zh', ...data }, signal)
  const { id, smartFiles } = await call({ action: 'open', path: root })
  assert.equal(smartFiles, true)
  return (prompt, paths = [], excluded = [], signal) =>
    call({ action: 'suggest', id, prompt, paths, excluded }, signal)
}

test('local suggestions link Chinese intent to source, related tests and direct imports without returning content', async (t) => {
  const suggest = await fixture(t)
  const result = await suggest('修复登录按钮')
  assert.equal(result.suggestions[0].path, 'src/LoginButton.tsx')
  assert.ok(result.suggestions.some((x) => x.path === 'test/LoginButton.spec.tsx' && x.reason === 'test'))
  assert.ok(result.suggestions.some((x) => x.path === 'src/session.ts' && x.reason === 'import'))
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_SHARE_ME|验证码超时|\.env|private-key|parseRecords/)
  assert.equal(result.selectedBytes, 0)
})

test('selected paths supply local dependency hints but never reselect exclusions or overwrite selection', async (t) => {
  const suggest = await fixture(t)
  const result = await suggest('', ['src/LoginButton.tsx', 'src/session.ts'], ['src/session.ts'])
  assert.deepEqual(
    result.suggestions.map((s) => s.path),
    ['test/LoginButton.spec.tsx'],
  )
  assert.ok(result.selectedBytes > 0)
  assert.ok(result.suggestions[0].bytes > 0)
  const skipped = await suggest('session.ts', ['src/session.ts'], ['src/session.ts'])
  assert.ok(!skipped.suggestions.some((r) => r.path === 'src/session.ts'))
  assert.equal(skipped.selectedBytes, 0)
  assert.deepEqual((await suggest('zzzzzz')).suggestions, [])
})

test('explicit paths outrank incidental matches, and errors or symbols can locate files by content', async (t) => {
  const suggest = await fixture(t)
  assert.equal((await suggest('test/LoginButton.spec.tsx')).suggestions[0].path, 'test/LoginButton.spec.tsx')
  assert.equal((await suggest('ERR_REFRESH_BLOCKED')).suggestions[0].path, 'docs/help.md')
  assert.equal((await suggest('parseRecords')).suggestions[0].path, 'src/utils.ts')
  assert.equal((await suggest('验证码超时')).suggestions[0].path, 'src/LoginButton.tsx')
})

test('suggestions reject over-limit prompts, unknown selections, unsafe paths and cancellation', async (t) => {
  const suggest = await fixture(t)
  await assert.rejects(suggest('x'.repeat(12001)))
  await assert.rejects(suggest('find', ['../one']))
  await assert.rejects(suggest('find', ['.env']))
  await assert.rejects(suggest('find', ['missing.js']))
  await assert.rejects(suggest('find', [], ['src/session.ts']))
  await assert.rejects(suggest('find', [], [], AbortSignal.abort()))
})
