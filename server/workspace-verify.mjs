import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { snapshotFiles, validateChanges, WorkspaceFileError } from './workspace-files.mjs'
import { runTerminal, terminalCommand, terminalPath } from './workspace-terminal.mjs'

function stale() {
  throw new WorkspaceFileError(
    '项目、方案或依赖已变更，请重新检查。未写入项目。',
    'The project, proposal or a dependency changed. Review again. No project files were written.',
  )
}

function selection({ checks, paths = [], confirm }) {
  if (
    confirm !== true ||
    !Array.isArray(checks) ||
    !checks.length ||
    checks.length > 4 ||
    !Array.isArray(paths) ||
    paths.length > 32 ||
    checks.some((c) => !['check', 'test'].includes(c?.kind) || !terminalPath(c.path)) ||
    new Set(checks.map(({ kind, path }) => kind + ' ' + path)).size !== checks.length ||
    paths.some((p) => !terminalPath(p, true))
  )
    throw new WorkspaceFileError(
      '请确认 1 至 4 个 Node 语法检查或测试，依赖仅支持 JavaScript 和 JSON。',
      'Confirm one to four Node syntax checks or tests. Dependencies must be JavaScript or JSON.',
    )
  return { checks: checks.map(({ kind, path }) => ({ kind, path })), paths: [...paths] }
}

// Use server-owned originals and staged changes. The browser may authorize
// extra dependencies and test entries by name, never provide their contents.
async function snapshot(session, pending, plan, identity) {
  const { root, projectKey } = session
  if (session.pending !== pending || (await identity(root)) !== projectKey) stale()
  validateChanges(pending.changes)
  const originals = new Map(pending.inputs.map(({ path, content }) => [path, content]))
  const edits = new Map(pending.changes.map((c) => [c.path, c]))
  const names = new Set([
    ...originals.keys(),
    ...edits.keys(),
    ...plan.paths,
    ...plan.checks.map((c) => c.path),
  ])
  const current = await snapshotFiles(root, [...names])
  const files = current.map(({ path, content: before }) => {
    const edit = edits.get(path)
    if (originals.has(path) && originals.get(path) !== before) stale()
    if (edit ? edit.before !== before : before === null) stale()
    return { path, before, after: edit ? edit.after : before }
  })
  // The combined baseline and candidate must each fit the same limits as a review.
  validateChanges(files)
  if (plan.checks.some(({ path }) => edits.get(path)?.after === null)) stale()
  const digest = createHash('sha256')
    .update(JSON.stringify([projectKey, pending.token, plan, files]))
    .digest('hex')
  return { files, digest }
}

async function copyFiles(root, files, side, signal) {
  await mkdir(root, { mode: 0o700 })
  const readable = []
  for (const file of files) {
    signal?.throwIfAborted()
    if (file[side] === null) continue
    const target = join(root, file.path)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await writeFile(target, file[side], { flag: 'wx', mode: 0o600 })
    if (terminalPath(file.path, true)) readable.push(file.path)
  }
  return readable
}

async function runCopy(root, files, side, checks, language, signal, evidence) {
  const paths = await copyFiles(root, files, side, signal)
  const results = []
  for (const { kind, path } of checks) {
    signal?.throwIfAborted()
    const trace = {}
    evidence.push(trace)
    if (!paths.includes(path)) {
      // A new script has no original. Do not run candidate code as if it were the baseline.
      results.push({
        command: terminalCommand(kind, path).command,
        output: '',
        exitCode: null,
        reason: 'missing',
      })
      continue
    }
    results.push(await runTerminal(root, { kind, path, paths, confirm: true, language }, signal, trace))
  }
  return results
}

// The same count can hide a skipped, renamed or replaced test. Match the
// original multiset of source, parent names and test name in every copy.
function retainsTests(before, after) {
  const remaining = new Map()
  for (const name of after) remaining.set(name, (remaining.get(name) ?? 0) + 1)
  return before.every((name) => {
    const count = remaining.get(name)
    if (!count) return false
    remaining.set(name, count - 1)
    return true
  })
}

function assess(before, after, baseline, trace, source, edited) {
  if (after.exitCode !== 0) return
  const stats = before.counts
  if (!after.counts || !trace.names || (before.reason !== 'missing' && (!stats || !baseline.names)))
    after.reason = 'unconfirmed'
  else if (!after.counts.passed || noStatements(source)) after.reason = 'empty'
  else if (stats && !stats.fileOnly && !retainsTests(baseline.names, trace.names)) after.reason = 'reduced'
  else if (after.counts.fileOnly && (edited || !hasCheck(source)))
    // A file-level pass only proves that the script exited successfully.
    after.reason = 'unconfirmed'
}

// File-only checks are a compatibility path for existing assertion scripts.
// Ignore comments and literals, and require an actual check in the entry.
function hasCheck(source) {
  const code = source.replace(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(["'\x60])(?:\\[\s\S]|(?!\1)[^\\])*\1/g, ' ')
  // console.assert only logs a warning and cannot fail a Node script.
  return (
    /\bassert(?:\s*\.\s*\w+)*\s*\(/.test(code.replace(/\bconsole\s*\.\s*assert\b/g, ' ')) ||
    /\bif\s*\([^;]{1,1024}\)\s*\{?\s*throw\b/.test(code)
  )
}

function originalTestFiles(files, checks, traces) {
  const tests = new Set(checks.filter((c) => c.kind === 'test').map((c) => c.path))
  for (const trace of traces) for (const source of trace.files ?? []) tests.add(source)
  const sources = new Map(files.map((file) => [file.path, file.before]))
  // A named test can delegate its assertions to a helper. Follow only local
  // imports in the approved snapshot, including CommonJS and import().
  // An unrelated side-effect import may be the very code being fixed.
  const reachable = new Set(tests)
  const links = new Map()
  for (const path of reachable) {
    const source = sources.get(path)
    if (!source) continue
    const imports = /\b(?:from|import|require)\s*(?:\(\s*)?['"](\.{1,2}\/[^'"\r\n]+)['"]/g
    const imported = new Set()
    links.set(path, imported)
    for (const [, name] of source.matchAll(imports)) {
      const base = posix.join(posix.dirname(path), name)
      const dependency = [base, base + '.js', base + '.json', base + '/index.js', base + '/index.json'].find(
        (id) => sources.get(id) != null,
      )
      if (!dependency) continue
      reachable.add(dependency)
      imported.add(dependency)
    }
    if (
      /\b(?:from|require\s*\()\s*['"](?:node:)?(?:assert(?:\/strict)?|test)['"]/.test(source) ||
      /(?:^|\/)(?:test[s]?|fixtures?|__tests__|__fixtures__)\/|(?:^|\/)(?:checks?|assertions?|expected)(?:[.-]|$)|\.(?:test|spec)\.[cm]?js$/i.test(
        path,
      )
    )
      tests.add(path)
  }
  // Keep forwarding modules and fixture data from the original suite.
  // Production modules without a link to a test stay at candidate versions.
  for (let previous = -1; previous !== tests.size; ) {
    previous = tests.size
    for (const [path, imports] of links) {
      for (const dep of imports) {
        if (tests.has(dep) && !dep.endsWith('.json')) tests.add(path)
        if (tests.has(path) && dep.endsWith('.json')) tests.add(dep)
      }
    }
  }
  return tests
}

export function verificationSummary(pending) {
  const record = pending?.verification
  if (!record) return
  return { status: record.token === pending.token ? record.status : 'interrupted' }
}

// Node gives an empty script one synthetic file-level pass. Keep genuine
// top-level assertion scripts, but refuse scripts containing only trivia.
function noStatements(text) {
  const trivia = /(?:[\s;]+|(?:\/\/|#!)[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/)/y
  let at = 0
  while (trivia.test(text)) at = trivia.lastIndex
  return at === text.length
}

export async function verifyWorkspace(session, body, signal, identity, begin) {
  const pending = session.pending
  if (!pending || pending.token !== body.token) stale()
  const plan = selection(body)
  const prior = pending.verification
  const previous = prior?.plan
  if (previous?.checks.some(({ kind, path }) => !plan.checks.some((c) => c.path === path && c.kind === kind)))
    throw new WorkspaceFileError(
      '请保留之前的检查项目。可以补充检查或调整依赖。',
      'Keep the previous checks. You can add checks or adjust dependencies.',
    )
  // Both the baseline and candidate have to fit, including unchanged
  // dependencies. An impossible plan must not become a mandatory check.
  let snapshotData
  try {
    snapshotData = await snapshot(session, pending, plan, identity)
  } catch (error) {
    if (body.reportPreflight === true && error instanceof WorkspaceFileError)
      return { status: 'not-started', message: body.language === 'en' ? error.en : error.message }
    throw error
  }
  if (session.pending !== pending || pending.verification !== prior) stale()
  // As soon as a viable attempt starts, revoke any earlier authorization
  // even if the new request is cancelled or cannot launch its commands.
  const record = { token: pending.token, status: 'interrupted', plan }
  pending.verification = record
  if (begin) await begin(record)
  signal?.throwIfAborted()
  const { files, digest } = snapshotData
  async function current() {
    signal?.throwIfAborted()
    if (
      pending.verification !== record ||
      (await snapshot(session, pending, plan, identity)).digest !== digest
    )
      stale()
    signal?.throwIfAborted()
  }
  // A custom TMPDIR must not put either copy back inside the user's project.
  const temp = await realpath(tmpdir())
  const fromProject = relative(session.root, temp)
  if (!isAbsolute(fromProject) && fromProject !== '..' && !fromProject.startsWith('..' + sep))
    throw new WorkspaceFileError(
      '临时目录位于项目内，请先更换系统临时目录。',
      'Choose a system temporary folder outside this project.',
    )
  const dir = await mkdtemp(join(temp, 'concentus-verify-'))
  let results
  try {
    const originals = [],
      proposals = [],
      replays = []
    const baseline = await runCopy(
      join(dir, 'baseline'),
      files,
      'before',
      plan.checks,
      body.language,
      signal,
      originals,
    )
    await current()
    const candidate = await runCopy(
      join(dir, 'candidate'),
      files,
      'after',
      plan.checks,
      body.language,
      signal,
      proposals,
    )
    // If the proposal edits tests, also run the unmodified tests against
    // proposed production code. Only already-approved files can be copied.
    const testFiles = originalTestFiles(files, plan.checks, originals)
    let changedTests = false
    const protectedFiles = files.map((file) => {
      if (
        file.before === null ||
        file.before === file.after ||
        (!testFiles.has(file.path) &&
          !/(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?js$/i.test(file.path))
      )
        return file
      changedTests = true
      return { ...file, after: file.before }
    })
    const replayChecks = plan.checks.filter(
      (c) => c.kind === 'test' && files.some((f) => f.path === c.path && f.before !== null),
    )
    let rerun = []
    if (changedTests && replayChecks.length) {
      await current()
      rerun = await runCopy(
        join(dir, 'original-tests'),
        protectedFiles,
        'after',
        replayChecks,
        body.language,
        signal,
        replays,
      )
    }
    results = plan.checks.map(({ kind, path }, i) => {
      const before = baseline[i]
      const after = candidate[i]
      if (kind === 'test') {
        const file = files.find((f) => f.path === path)
        assess(before, after, originals[i], proposals[i], file.after, file.before !== file.after)
        const index = replayChecks.indexOf(plan.checks[i])
        const originalTests = rerun[index]
        if (originalTests) {
          assess(before, originalTests, originals[i], replays[index], file.before, false)
          if (!after.reason && after.exitCode === 0 && (originalTests.reason || originalTests.exitCode !== 0))
            after.reason = 'regression'
          return { baseline: before, candidate: after, originalTests }
        }
      }
      return { baseline: before, candidate: after }
    })
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  }
  await current()
  const status = results.every((r) => r.candidate.exitCode === 0 && !r.candidate.reason) ? 'passed' : 'failed'
  // Output stays in this response only. The in-memory receipt covers the
  // proposal, project identity, exact commands and every dependency's bytes.
  Object.assign(record, { status, plan, digest })
  return { status, results }
}

export async function checkVerification(session, body, identity) {
  const pending = session.pending
  if (!pending || pending.token !== body.token) stale()
  const record = pending.verification
  if (!record) return
  if (record.status !== 'passed' || record.token !== pending.token || !record.plan)
    throw new WorkspaceFileError(
      '验证未通过或已中断。请重新验证通过后再应用，或放弃方案。',
      'Verification failed or was interrupted. Verify successfully before applying, or discard the proposal.',
    )
  try {
    const { digest } = await snapshot(session, pending, record.plan, identity)
    if (record !== pending.verification || digest !== record.digest) stale()
  } catch (error) {
    record.status = 'interrupted'
    throw error
  }
}
