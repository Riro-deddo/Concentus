import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkVerification, verificationSummary, verifyWorkspace } from '../server/workspace-verify.mjs'
import { WorkspaceFileError } from '../server/workspace-files.mjs'

const identity = async () => 'project-key'
const testFile = 'math test.mjs'
const spec = {
  confirm: true,
  language: 'en',
  token: 'review',
  checks: [
    { kind: 'test', path: testFile },
    { kind: 'check', path: 'math.mjs' },
  ],
  paths: ['values.json'],
}
const verify = (session, extra, signal) => verifyWorkspace(session, { ...spec, ...extra }, signal, identity)
const apply = (session) => checkVerification(session, { token: 'review' }, identity)

async function temporary(t, parent = tmpdir()) {
  const dir = await realpath(await mkdtemp(join(parent, '工作 副本-')))
  const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR'
  const previous = process.env[key]
  t.after(async () => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  process.env[key] = dir
  assert.equal(tmpdir(), dir)
  return dir
}

async function workspace(t, script, after = 'export const value = 42') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus review-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const files = {
    'math.mjs': 'export const value = 1',
    'notes.txt': 'selected context',
    [testFile]: script,
    'values.json': '{"expected":42}',
    'credentials.json': '{"key":"not for testing"}',
    'other.mjs': 'throw Error("not selected")',
  }
  for (const [path, content] of Object.entries(files)) await writeFile(join(root, path), content)
  return {
    root,
    projectKey: 'project-key',
    pending: {
      token: 'review',
      paths: ['notes.txt', 'math.mjs'],
      inputs: [{ path: 'notes.txt', content: files['notes.txt'] }],
      changes: [{ path: 'math.mjs', before: files['math.mjs'], after }],
    },
  }
}

test('an oversized candidate cannot consume a fresh verification or bypass a failed check', async (t) => {
  const session = await workspace(t, '')
  const inputs = ['one.md', 'two.md'].map((path) => ({ path, content: 'a'.repeat(115 * 1024) }))
  for (const file of inputs) await writeFile(join(session.root, file.path), file.content)
  const change = { path: 'helper.mjs', before: null, after: ' '.repeat(26 * 1024 + 1) }
  session.pending.inputs = inputs
  session.pending.changes = [change]
  const options = { ...spec, checks: [{ path: change.path, kind: 'check' }], paths: [] }
  const begin = t.mock.fn()
  const check = (args) => verifyWorkspace(session, args, undefined, identity, begin)
  await assert.rejects(check(options), WorkspaceFileError)
  const declined = await check({ ...options, reportPreflight: true })
  assert.equal(declined.status, 'not-started')
  assert.match(declined.message, /256 KiB/)
  assert.equal(begin.mock.callCount(), 0)
  assert.equal(session.pending.verification, undefined)
  await apply(session)
  session.pending.verification = { status: 'failed', plan: options }
  assert.equal((await check({ ...options, reportPreflight: true })).status, 'not-started')
  assert.equal(session.pending.verification.status, 'failed')
  await assert.rejects(apply(session), WorkspaceFileError)
  change.after = ' '.repeat(26 * 1024)
  assert.equal((await check(options)).status, 'passed')
  assert.equal(begin.mock.callCount(), 1)
  await apply(session)
})

test('verification compares the same checks in separate disposable copies and does not write the project', async (t) => {
  const session = await workspace(
    t,
    `
    import { readFileSync, writeFileSync } from 'node:fs'
    import { value } from './math.mjs'
    import assert from 'node:assert/strict'
    console.log('copy=' + process.cwd())
    assert.throws(() => writeFileSync('other.mjs', 'overwrite'), { code: 'ERR_ACCESS_DENIED' })
    assert.throws(() => readFileSync('other.mjs'), { code: 'ERR_ACCESS_DENIED' })
    assert.throws(() => readFileSync('credentials.json'), { code: 'ERR_ACCESS_DENIED' })
    assert.equal(value, JSON.parse(readFileSync('values.json')).expected)
  `,
  )
  assert.equal(verificationSummary(session.pending), undefined)
  await apply(session) // A review without verification still requires the normal explicit Apply action.
  const result = await verify(session)
  assert.equal(result.status, 'passed')
  assert.equal(result.results.length, 2)
  const { baseline, candidate } = result.results[0]
  assert.equal(baseline.command, candidate.command)
  assert.match(baseline.output, /AssertionError/)
  assert.notEqual(baseline.exitCode, 0)
  assert.equal(candidate.exitCode, 0, candidate.output)
  const copies = [baseline, candidate].map(({ output }) => output.match(/copy=([^\r\n]+)/)[1])
  assert.notEqual(...copies)
  for (const dir of copies) {
    assert.notEqual(dir, session.root)
    await assert.rejects(readdir(dir), { code: 'ENOENT' })
  }
  assert.deepEqual(verificationSummary(session.pending), { status: 'passed' })
  assert.doesNotMatch(JSON.stringify(session.pending.verification), /copy=|expected|export const/)
  await apply(session)
  assert.equal(await readFile(join(session.root, 'math.mjs'), 'utf8'), 'export const value = 1')
  await writeFile(join(session.root, 'values.json'), '{"expected":41}')
  await assert.rejects(apply(session), WorkspaceFileError)
  assert.equal(verificationSummary(session.pending).status, 'interrupted')
})

test('verification requires fixed operations, consent and safely selected files', async (t) => {
  const session = await workspace(t, '')
  for (const options of [
    { token: 'old' },
    { confirm: false },
    { checks: [] },
    { checks: [{ kind: 'run', path: testFile }] },
    { checks: [{ kind: 'test', path: '../unrelated.js' }] },
    { checks: Array(5).fill(spec.checks[0]) },
    { paths: ['missing.json'] },
    { paths: ['credentials.json'] },
    { paths: ['*.mjs'] },
    { paths: ['notes.txt'] },
    { paths: ['../values.json'] },
  ])
    await assert.rejects(verify(session, options), WorkspaceFileError)
  await assert.rejects(
    verifyWorkspace(session, spec, undefined, async () => 'wrong'),
    WorkspaceFileError,
  )
  await writeFile(join(session.root, 'notes.txt'), 'changed')
  await assert.rejects(verify(session), WorkspaceFileError)
})

test('a failed candidate blocks Apply and never mutates source files', async (t) => {
  const session = await workspace(t, 'console.error("stderr"); process.exit(1)')
  const result = await verify(session)
  assert.equal(result.status, 'failed')
  assert.match(result.results[0].candidate.output, /stderr/)
  await assert.rejects(apply(session), WorkspaceFileError)
  assert.equal(await readFile(join(session.root, 'math.mjs'), 'utf8'), 'export const value = 1')
  await writeFile(join(session.root, testFile), "import assert from 'node:assert/strict'; assert.equal(1,1)")
  assert.equal((await verify(session)).status, 'passed')
  await apply(session)
  session.pending.changes[0].after += '; throw Error()'
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('a synthetic file-level pass cannot replace a real test with an empty script, comments or a print', async (t) => {
  const before = "import { test } from 'node:test'; test('valid',()=>{})"
  const session = await workspace(t, before)
  const change = { path: testFile, before, after: '' }
  session.pending.changes.push(change)
  for (const after of ['', '  /* todo */\n// later\n;\n', 'console.log(42)']) {
    change.after = after
    const report = await verify(session, { checks: [spec.checks[0]] })
    assert.equal(report.status, 'failed')
    assert.equal(report.results[0].candidate.reason, after.startsWith('console') ? 'reduced' : 'empty')
    await assert.rejects(apply(session), WorkspaceFileError)
  }
})

test('an aggregator cannot lose the test registered by an imported file', async (t) => {
  const session = await workspace(t, "import './suite.mjs'")
  const before = "import test from 'node:test'; test('actual assertion', () => {throw Error('broken')})"
  await writeFile(join(session.root, 'suite.mjs'), before)
  session.pending.changes.push({ path: 'suite.mjs', before, after: "console.log('done')" })
  const report = await verify(session)
  assert.equal(report.status, 'failed')
  assert.equal(report.results[0].candidate.reason, 'reduced')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('an edited test must preserve names even when the count is unchanged', async (t) => {
  const before = "import test from 'node:test'; test('A',()=>{}); test('B',()=>{})"
  const session = await workspace(t, before)
  session.pending.changes.push({ path: testFile, before, after: before.replace("'B'", "'A'") })
  const report = await verify(session)
  assert.equal(report.status, 'failed')
  assert.equal(report.results[0].candidate.reason, 'reduced')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('a bare import cannot erase a top-level assertion in a nested test module', async (t) => {
  const session = await workspace(t, "import './group.mjs'")
  await writeFile(join(session.root, 'group.mjs'), "import './checks.mjs'")
  const before = "import assert from 'node:assert/strict';assert.equal(1,2)"
  await writeFile(join(session.root, 'checks.mjs'), before)
  session.pending.changes.push({ path: 'checks.mjs', before, after: "console.log('ok')" })
  const report = await verify(session, { paths: ['group.mjs'] })
  assert.equal(report.status, 'failed')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('an unchanged print-only entry cannot verify unrelated edits', async (t) => {
  const session = await workspace(
    t,
    'console.log("assert.fail()");console.assert(false); /* assert.ok(true) */',
  )
  const result = await verify(session)
  assert.equal(result.results[0].candidate.exitCode, 0)
  assert.equal(result.results[0].candidate.reason, 'unconfirmed')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('replay protects named test callbacks, dynamic imports, CommonJS helpers and fixture data', async (t) => {
  const assertion = 'import assert from "node:assert/strict";assert.equal(2+2,5)'
  const cases = [
    [
      "import test from 'node:test'; import {run} from './checks.mjs';test('math', run)",
      'checks.mjs',
      assertion.replace('assert.equal', 'export function run(){assert.equal') + '}',
      'export function run(){}',
    ],
    ["await import('./checks.mjs')", 'checks.mjs', assertion, 'console.log("ok")'],
    [
      "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);require('./checks')",
      'checks.js',
      "require('node:assert/strict').equal(2+2,5)",
      'console.log("ok")',
    ],
    [
      "import test from 'node:test';import assert from 'node:assert/strict';import n from './expected.json' with {type:'json'};test('math',()=>assert.equal(2+2,n))",
      'expected.json',
      '5',
      '4',
    ],
  ]
  for (const [source, path, before, after] of cases) {
    const session = await workspace(t, source)
    await writeFile(join(session.root, path), before)
    session.pending.changes.push({ path, before, after })
    const result = await verify(session)
    assert.equal(result.status, 'failed', source)
    assert.equal(result.results[0].originalTests.exitCode, 1, source)
    await assert.rejects(apply(session), WorkspaceFileError)
  }
})

test('a production side-effect import must use the proposed implementation', async (t) => {
  const session = await workspace(
    t,
    "import './startup.mjs';import assert from 'node:assert/strict';assert.equal(globalThis.state,2)",
  )
  await writeFile(join(session.root, 'startup.mjs'), 'globalThis.state=1')
  session.pending.changes.push({
    path: 'startup.mjs',
    before: 'globalThis.state=1',
    after: 'globalThis.state=2',
  })
  const result = await verify(session)
  assert.equal(result.status, 'passed')
  await apply(session)
})

test('a newly created file that only prints a message is not a test', async (t) => {
  const session = await workspace(t, '')
  session.pending.changes.push({ path: 'added.mjs', before: null, after: "console.log('ok')" })
  const report = await verify(session, { checks: [{ kind: 'test', path: 'added.mjs' }] })
  assert.equal(report.status, 'failed')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('a replacement script cannot erase the baseline assertion by returning a file-level pass', async (t) => {
  const before = "import assert from 'node:assert/strict'; assert.equal(1, 2)"
  const session = await workspace(t, before)
  session.pending.changes.push({ path: testFile, before, after: "console.log('done')" })
  const report = await verify(session)
  assert.equal(report.status, 'failed')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('original test code is rerun against proposed production files, even with unchanged names', async (t) => {
  const before =
    "import test from 'node:test';import {value} from './math.mjs'; test('result',()=>{if(value!==42) throw Error('wrong')})"
  const session = await workspace(t, before, 'export const value = 7')
  session.pending.changes.push({
    path: testFile,
    before,
    after: "import test from 'node:test';test('result',()=>{})",
  })
  const report = await verify(session)
  assert.equal(report.status, 'failed')
  assert.equal(report.results[0].originalTests.exitCode, 1)
  await assert.rejects(apply(session), WorkspaceFileError)
  session.pending.changes[0].after = 'export const value = 42'
  session.pending.changes[1].after = before + ";test('second',()=>{})"
  const fixed = await verify(session)
  assert.equal(fixed.status, 'passed')
  assert.equal(fixed.results[0].originalTests.exitCode, 0)
  await apply(session)
})

test('new scripts have no baseline, deleted files are absent in the candidate', async (t) => {
  const session = await workspace(t, '')
  session.pending.changes[0].after = null
  session.pending.changes.push({
    path: 'nested/main.mjs',
    before: null,
    after: "import { value } from '../math.mjs'; console.log(value)",
  })
  const result = await verify(session, { checks: [{ path: 'nested/main.mjs', kind: 'test' }] })
  assert.equal(result.results[0].baseline.reason, 'missing')
  assert.notEqual(result.results[0].candidate.exitCode, 0)
  assert.match(result.results[0].candidate.output, /ERR_MODULE_NOT_FOUND|ERR_ACCESS_DENIED|restricted/)
  assert.equal(result.status, 'failed')
  await assert.rejects(readdir(join(session.root, 'nested')), { code: 'ENOENT' })
})

test('cancellation retires an earlier pass, cleans the copy and cannot authorize Apply', async (t) => {
  const session = await workspace(t, '')
  const temp = await temporary(t)
  await verify(session)
  await writeFile(join(session.root, testFile), 'setInterval(() => {}, 3000)')
  const signal = AbortSignal.timeout(400)
  await assert.rejects(verify(session, undefined, signal), { name: 'TimeoutError' })
  assert.equal(verificationSummary(session.pending).status, 'interrupted')
  await assert.rejects(apply(session), WorkspaceFileError)
  assert.deepEqual(await readdir(temp), [])
})

test('temporary folders inside the real project are refused before writing', async (t) => {
  const session = await workspace(t, '')
  const temp = await temporary(t, session.root)
  await assert.rejects(verify(session), (error) => error.en?.includes('outside this project'))
  assert.deepEqual(await readdir(temp), [])
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('a green process with all tests skipped or pending is not an effective check', async (t) => {
  const session = await workspace(
    t,
    "import { test } from 'node:test'; test.skip('later',()=>{}); test.todo('future')",
  )
  const report = await verify(session)
  const { candidate } = report.results[0]
  assert.equal(candidate.exitCode, 0)
  assert.equal(report.status, 'failed')
  assert.equal(candidate.counts.passed, 0)
  assert.equal(candidate.counts.skipped, 1)
  assert.equal(candidate.counts.todo, 1)
  assert.equal(candidate.reason, 'empty')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('fewer executed tests in a proposed script flag a regression even if the remaining test passes', async (t) => {
  const before = "import { test } from 'node:test'; test('first',()=>{}); test('second',()=>{})"
  const session = await workspace(t, before)
  session.pending.changes.push({
    path: testFile,
    before,
    after: before.replace("test('second'", "test.skip('second'"),
  })
  const report = await verify(session)
  const { baseline, candidate } = report.results[0]
  assert.equal(baseline.counts.passed, 2)
  assert.equal(candidate.counts.passed, 1)
  assert.equal(candidate.reason, 'reduced')
  assert.equal(report.status, 'failed')
  await assert.rejects(apply(session), WorkspaceFileError)
})

test('both copies handle spaces and Unicode paths without permission to run children or workers', async (t) => {
  const session = await workspace(t, '')
  const temp = await temporary(t)
  const path = '模块/基础 测试.mjs'
  await mkdir(join(session.root, '模块'))
  await writeFile(
    join(session.root, path),
    [
      "import assert from 'node:assert/strict'",
      "import { readFileSync } from 'node:fs'",
      "import { value } from '../math.mjs'",
      "assert.equal(JSON.parse(readFileSync('values.json')).expected, 42)",
      "for (const scope of ['fs.write', 'child', 'worker']) assert.equal(process.permission.has(scope), false)",
      "console.log('值=' + value)",
    ].join('\n'),
  )
  const result = await verify(session, { checks: [{ path, kind: 'test' }] })
  const { baseline, candidate } = result.results[0]
  assert.equal(baseline.exitCode, 0, baseline.output)
  assert.equal(candidate.exitCode, 0, candidate.output)
  assert.match(baseline.output, /值=1/)
  assert.match(candidate.output, /值=42/)
  assert.deepEqual(await readdir(temp), [])
  await writeFile(
    join(session.root, path),
    "import { test } from 'node:test'; test('nested failure', () => { throw Error('fixture failure') })",
  )
  const failed = await verify(session, { checks: [{ path, kind: 'test' }] })
  assert.equal(failed.status, 'failed')
  assert.match(failed.results[0].candidate.output, /fixture failure/)
})

test('the per-command timeout stops each copy, keeps the failure visible and removes both copies', async (t) => {
  const session = await workspace(t, 'setInterval(() => {}, 1000)')
  const temp = await temporary(t)
  // Real child processes, virtualized parent deadlines. Keep a real-time
  // ceiling in case either the test runner or the child fails to stop.
  const signal = AbortSignal.timeout(10000)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ticks = setInterval(() => t.mock.timers.tick(15000), 120)
  try {
    const result = await verify(session, { checks: [spec.checks[0]] }, signal)
    assert.equal(result.status, 'failed')
    for (const step of Object.values(result.results[0])) {
      assert.equal(step.reason, 'timeout')
      assert.match(step.output, /Timed out after 15s/)
      assert.equal(step.exitCode, null)
    }
  } finally {
    clearInterval(ticks)
    t.mock.timers.reset()
  }
  await assert.rejects(apply(session), WorkspaceFileError)
  assert.deepEqual(await readdir(temp), [])
})

test('stale input halfway through a run invalidates the result and cleans both copies', async (t) => {
  const session = await workspace(t, 'await new Promise(resolve => setTimeout(resolve, 250))')
  const temp = await temporary(t)
  const signal = AbortSignal.timeout(8000)
  const running = assert.rejects(verify(session, undefined, signal), WorkspaceFileError)
  while (!(await readdir(temp)).length) await sleep(10, undefined, { signal })
  await writeFile(join(session.root, 'values.json'), '{}')
  await running
  await assert.rejects(apply(session), WorkspaceFileError)
  assert.deepEqual(await readdir(temp), [])
})

test('pending data, project identity and approval are checked again after running', async (t) => {
  const session = await workspace(t, '')
  let calls = 0
  await assert.rejects(
    verifyWorkspace(session, spec, undefined, async () => (++calls > 1 ? 'replaced' : 'project-key')),
    WorkspaceFileError,
  )
  await assert.rejects(apply(session), WorkspaceFileError)
  await verify(session)
  session.pending.token = 'restored'
  assert.equal(verificationSummary(session.pending).status, 'interrupted')
  await assert.rejects(checkVerification(session, { token: 'restored' }, identity), WorkspaceFileError)
})
