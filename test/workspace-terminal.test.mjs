import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WorkspaceFileError } from '../server/workspace-files.mjs'
import { runTerminal } from '../server/workspace-terminal.mjs'

async function project(t, files) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus terminal-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text)
  return root
}

const run = { kind: 'run', path: 'main.mjs', confirm: true }

test('a terminal action needs explicit consent, an allowed operation and real workspace files', async (t) => {
  const root = await project(t, { 'main.mjs': '', 'hello.txt': 'Hello' })
  for (const params of [
    { confirm: 'true' },
    { confirm: false },
    { kind: '--eval' },
    { kind: 'test', path: '*.mjs' },
    { path: 'missing.mjs' },
    { path: '../main.mjs' },
    { path: join(root, 'main.mjs') },
    { path: 'hello.txt' },
    { paths: ['../other.mjs'] },
    { paths: ['.env.json'] },
    { paths: ['hello.txt'] },
  ]) {
    await assert.rejects(runTerminal(root, { ...run, ...params }), WorkspaceFileError)
  }
})

test('syntax checks do not execute code and preserve syntax errors and exit status', async (t) => {
  const root = await project(t, {
    'main.mjs': 'throw Error("unexpected run")',
    'bad.js': 'const x = ;',
  })
  const check = { ...run, kind: 'check' }
  const ok = await runTerminal(root, check)
  assert.equal(ok.exitCode, 0)
  assert.doesNotMatch(ok.output, /unexpected run/)
  const bad = await runTerminal(root, { ...check, path: 'bad.js' })
  assert.notEqual(bad.exitCode, 0)
  assert.match(bad.output, /SyntaxError/)
})

test('Node tests can only import explicitly selected local modules', async (t) => {
  const root = await project(t, {
    'package.json': '{"type":"module"}',
    'math.mjs': 'export const add = (a, b) => a + b',
    'math test.mjs': `
      import { test } from 'node:test'
      import assert from 'node:assert/strict'
      import { add } from './math.mjs'
      test('addition', () => assert.equal(add(1, 2), 3))
    `,
  })
  const spec = { ...run, kind: 'test', path: 'math test.mjs' }
  const missing = await runTerminal(root, spec)
  assert.notEqual(missing.exitCode, 0)
  assert.match(missing.output, /ERR_ACCESS_DENIED|restricted/)
  const result = await runTerminal(root, { ...spec, paths: [spec.path, 'math.mjs'] })
  assert.equal(result.exitCode, 0, result.output)
  assert.match(result.output, /addition/)
  assert.equal(result.command, 'node --test "./math test.mjs"')
})

test('a child has no inherited application environment, file writes, child process or worker grants', async (t) => {
  const root = await project(t, {
    'main.mjs': `
      import assert from 'node:assert/strict'
      import { writeFileSync } from 'node:fs'
      assert.equal(process.env.CONCENTUS_TEST_VALUE, undefined)
      for (const scope of ['fs.write', 'child', 'worker']) assert.equal(process.permission.has(scope), false)
      assert.throws(() => writeFileSync('other.json', 'oops'), { code: 'ERR_ACCESS_DENIED' })
      console.log('result via stdout')
      console.error('result via stderr')
    `,
    'other.json': '{}',
  })
  const original = process.env.CONCENTUS_TEST_VALUE
  process.env.CONCENTUS_TEST_VALUE = 'dummy'
  t.after(() => {
    if (original === undefined) delete process.env.CONCENTUS_TEST_VALUE
    else process.env.CONCENTUS_TEST_VALUE = original
  })
  const result = await runTerminal(root, { ...run, paths: ['other.json'] })
  assert.equal(result.exitCode, 0, result.output)
  assert.match(result.output, /result via stdout/)
  assert.match(result.output, /result via stderr/)
  assert.equal(await readFile(join(root, 'other.json'), 'utf8'), '{}')
})

test('large output is bounded and an aborted script is stopped', async (t) => {
  const root = await project(t, {
    'main.mjs': "console.log('文本'.repeat(13000))",
    'long.mjs': 'setInterval(() => {}, 5000)',
  })
  const result = await runTerminal(root, { ...run, language: 'en' })
  assert.equal(result.exitCode, null)
  assert.ok(Buffer.byteLength(result.output) <= 64 * 1024)
  assert.ok(!result.output.includes('\uFFFD'))
  assert.match(result.output, /64 KiB/)
  const signal = AbortSignal.timeout(250)
  await assert.rejects(runTerminal(root, { ...run, path: 'long.mjs' }, signal), { name: 'TimeoutError' })
})
