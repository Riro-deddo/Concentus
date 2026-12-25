import assert from 'node:assert/strict'
import fs, {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import test from 'node:test'
import {
  applyChanges,
  openFolder,
  snapshotFiles,
  validateChanges,
  WorkspaceFileError,
} from '../server/workspace-files.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'concentus-files-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'project')
  await mkdir(root)
  return realpath(root)
}

const rejected = (work) =>
  assert.rejects(work, (e) => e instanceof WorkspaceFileError && !!e.en && !!e.message)

test('a stopped auto-write compensates writes already completed in this batch', async (t) => {
  const root = await fixture(t)
  const path = 'selected.txt'
  await writeFile(join(root, path), 'original')
  const script = join(root, 'build.sh')
  const body = '#!/bin/sh\necho build\n'
  await writeFile(script, body)
  if (process.platform !== 'win32') await fs.chmod(script, 0o750)
  const controller = new AbortController()
  const rename = fs.rename
  const mock = t.mock.method(fs, 'rename', async (...args) => {
    await rename(...args)
    controller.abort()
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(
      applyChanges(
        root,
        [
          { path: 'build.sh', before: body, after: null },
          { path, before: 'original', after: 'auto' },
        ],
        controller.signal,
      ),
      { name: 'AbortError' },
    )
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(join(root, path), 'utf8'), 'original')
  assert.equal(await readFile(script, 'utf8'), body)
  if (process.platform !== 'win32') assert.equal((await fs.stat(script)).mode & 0o777, 0o750)
})

test('workspace lists only eligible UTF-8 project files and returns null for missing paths', async (t) => {
  const root = await fixture(t)
  await mkdir(join(root, 'src'))
  const example = '\uFEFF你好！\r\n'
  await writeFile(join(root, 'src/中文.ts'), example)
  await writeFile(join(root, 'README.md'), '')
  for (const dir of ['.git', 'node_modules', 'dist', 'secrets']) {
    await mkdir(join(root, dir))
    await writeFile(join(root, dir, 'secretless.js'), 'ignored')
  }
  for (const path of [
    '.env',
    '.env.local',
    'config.env.json',
    'credentials.json',
    'private-key.txt',
    'secret.yaml',
    'picture.png',
  ])
    await writeFile(join(root, path), 'ignored')
  await writeFile(join(root, 'bad.js'), Buffer.from([0xff]))
  await writeFile(join(root, 'binary.md'), Buffer.from([0, 1, 2]))
  await writeFile(join(root, 'hidden.txt'), '-----BEGIN OPENSSH PRIVATE KEY-----')
  await writeFile(join(root, 'large.py'), 'x'.repeat(128 * 1024 + 1))
  assert.deepEqual(await openFolder(root), { root, files: ['README.md', 'src/中文.ts'], truncated: false })
  assert.deepEqual(await snapshotFiles(root, ['src/中文.ts', 'README.md', 'tests/next.test.mjs']), [
    { path: 'src/中文.ts', content: example },
    { path: 'README.md', content: '' },
    { path: 'tests/next.test.mjs', content: null },
  ])
  for (const name of [
    'binary.md',
    'bad.js',
    'hidden.txt',
    'large.py',
    'credentials.json',
    'node_modules/secretless.js',
  ]) {
    await rejected(snapshotFiles(root, [name]))
    await rejected(applyChanges(root, [{ path: name, before: null, after: 'test' }]))
  }
})

test('workspace requires a specific absolute root and safe non-aliased project paths', async (t) => {
  const root = await fixture(t)
  for (const path of [parse(root).root, tmpdir(), homedir(), '.', 'relative', '', null, join(root, 'absent')])
    await rejected(openFolder(path))
  for (const path of [
    '../escape.txt',
    '/absolute.md',
    'C:/outside.txt',
    '../a/file.txt',
    'dir\\file.txt',
    'file.txt:ads.txt',
    'dir/./ok.md',
    'sub//item.md',
    'x./test.md',
    '.ssh/test.txt',
    'src/.env',
    'build/out.json',
    'x?.txt',
    'NUL.txt',
    'abc~1.txt',
    '\nfoo.md',
    'folder/../bar.md',
    'src/a.txt ',
    {},
    null,
  ]) {
    await rejected(snapshotFiles(root, [path]))
    await rejected(applyChanges(root, [{ path, before: null, after: 'hello' }]))
  }
  for (const paths of [
    ['A.md', 'a.md'],
    ['é.txt', 'e\u0301.txt'],
    ['file.md', 'file.md/sub.js'],
  ])
    await rejected(snapshotFiles(root, paths))
  assert.deepEqual(await readdir(root), [])
})

test('workspace edits can be applied, reversed and replayed without leaving staging files', async (t) => {
  const root = await fixture(t)
  await writeFile(join(root, 'old.txt'), 'before\r\n')
  await writeFile(join(root, 'remove.md'), 'old')
  const edits = [
    { path: 'old.txt', before: 'before\r\n', after: '更新' },
    { path: 'remove.md', before: 'old', after: null },
    { path: 'src/lib/new.js', before: null, after: '' },
  ]
  const inverse = edits.map(({ path, before, after }) => ({ path, before: after, after: before }))
  for (const batch of [edits, inverse, edits]) {
    await applyChanges(root, batch)
    assert.deepEqual(
      await snapshotFiles(
        root,
        batch.map((x) => x.path),
      ),
      batch.map((x) => ({ path: x.path, content: x.after })),
    )
    assert.ok(!(await readdir(root, { recursive: true })).some((path) => path.includes('.concentus-')))
  }
  await writeFile(join(root, 'old.txt'), 'external')
  await rejected(applyChanges(root, inverse))
  assert.equal(await readFile(join(root, 'old.txt'), 'utf8'), 'external')
})

test('workspace preflight prevents partial writes on stale plans or over-budget edits', async (t) => {
  const root = await fixture(t)
  const first = { path: 'new.js', before: null, after: 'new' }
  await writeFile(join(root, 'existing.txt'), 'actual')
  for (const before of ['stale', null]) {
    await rejected(applyChanges(root, [first, { path: 'existing.txt', before, after: 'changed' }]))
    assert.deepEqual(await readdir(root), ['existing.txt'])
  }
  for (const after of [123, '\0', '\ud800', '中'.repeat(50000), undefined])
    await rejected(applyChanges(root, [{ ...first, after }]))
  const files = Array.from({ length: 33 }, (_, i) => ({ path: i + '.md', before: null, after: 'x' }))
  await rejected(applyChanges(root, files))
  await rejected(
    snapshotFiles(
      root,
      files.map((f) => f.path),
    ),
  )
  const big = files.slice(0, 3).map((f) => ({ ...f, after: 'x'.repeat(128 * 1024) }))
  await rejected(applyChanges(root, big))
  assert.deepEqual(await readdir(root), ['existing.txt'])
  for (const { path, after } of big) await writeFile(join(root, path), after)
  await rejected(
    snapshotFiles(
      root,
      big.map((f) => f.path),
    ),
  )
  assert.equal((await snapshotFiles(root, ['0.md', '1.md'])).length, 2)
})

test('workspace compensates an earlier write if a later file cannot be published', async (t) => {
  const root = await fixture(t)
  const existing = join(root, 'message.md')
  await writeFile(existing, 'before')
  const plan = [
    { path: 'nested/new.js', before: null, after: 'new' },
    { path: 'message.md', before: 'before', after: 'changed' },
  ]
  assert.doesNotThrow(() => validateChanges(plan))
  assert.throws(() => validateChanges([...plan, ...plan]), WorkspaceFileError)
  let observed
  const mock = t.mock.method(fs, 'rename', async () => {
    observed = await readFile(join(root, 'nested/new.js'), 'utf8')
    throw new Error('Injected failure')
  })
  syncBuiltinESMExports()
  try {
    await rejected(applyChanges(root, plan))
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(observed, 'new')
  assert.equal(await readFile(existing, 'utf8'), 'before')
  assert.deepEqual(await readdir(root), ['message.md'])
})

for (const type of ['directory link', 'hard link']) {
  test('workspace refuses ' + type + ' inside a project', async (t) => {
    const root = await fixture(t)
    const outside = join(root, '..', 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'x.md'), 'original')
    const path = type === 'directory link' ? 'linked/x.md' : 'x.md'
    try {
      if (type === 'directory link')
        await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
      else await link(join(outside, 'x.md'), join(root, path))
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'ENOTSUP') return t.skip('Host does not allow creating this link')
      throw e
    }
    assert.deepEqual((await openFolder(root)).files, [])
    if (type === 'directory link') await rejected(openFolder(join(root, 'linked')))
    await rejected(snapshotFiles(root, [path]))
    await rejected(applyChanges(root, [{ path, before: 'original', after: 'overwrite' }]))
    assert.equal(await readFile(join(outside, 'x.md'), 'utf8'), 'original')
  })
}
