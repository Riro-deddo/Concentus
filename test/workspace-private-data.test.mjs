import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import cloud from '../shared/cloud.json' with { type: 'json' }
import {
  applyChanges,
  openFolder,
  snapshotFiles,
  validatePaths,
  WorkspaceFileError,
} from '../server/workspace-files.mjs'

async function fixture(t, paths) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'concentus-privacy-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of paths) {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'fixture')
  }
  return root
}

test('the workspace cannot index, explicitly read or edit Concentus profile and update files', async (t) => {
  const protectedPaths = [
    '.concentus/api-network/openai.json',
    'AppData/Local/Concentus/Data/WebView2/Default/session.txt',
    'AppData/Local/Concentus/Data/updates/temp/index.html',
    'AppData/Local/Concentus/Updater/stage/app/package.json',
    'Library/Application Support/Concentus/Data/updates/temp/volume/readme.md',
    'Library/Application Support/Concentus/Data/update-health-v1.json',
    'backup/API-network/OPENAI.json',
    'backup/project-boards/' + 'a'.repeat(64) + '/board.json',
  ]
  const ordinary = [
    'Concentus/Data/schema.json',
    'api-network/README.md',
    'api-network/package.json',
    'components/Updater/version.json',
    'config/openai.json',
    'project-boards/example/board.json',
    'src/updates/test.js',
    'updates/config.yaml',
  ]
  const root = await fixture(t, [...protectedPaths, ...ordinary])
  const inspected = []
  const { files } = await openFolder(root, (path) => inspected.push(path))
  assert.deepEqual(files, ordinary.sort())
  assert.deepEqual(inspected.sort(), ordinary)
  for (const path of protectedPaths) {
    await assert.rejects(snapshotFiles(root, [path]), WorkspaceFileError)
    const parent = dirname(join(root, path))
    await assert.rejects(snapshotFiles(parent, [path.split('/').at(-1)]), WorkspaceFileError)
    await assert.rejects(
      applyChanges(root, [{ path, before: 'fixture', after: 'other' }]),
      WorkspaceFileError,
    )
  }
  for (const path of protectedPaths.slice(0, 6))
    await assert.rejects(openFolder(dirname(join(root, path))), WorkspaceFileError)
  for (const id of Object.keys(cloud))
    assert.throws(() => validatePaths(['backup/api-network/' + id + '.json']), WorkspaceFileError)
})

test('redirected desktop storage stays private even when an ancestor is opened as a project', async (t) => {
  const root = await fixture(t, [
    'redirected/Concentus/Data/cache.json',
    'redirected/Concentus/Updater/app.json',
    'README.md',
  ])
  const previous = process.env.CONCENTUS_DESKTOP_DATA
  let workspace
  try {
    process.env.CONCENTUS_DESKTOP_DATA = join(root, 'redirected', 'Concentus', 'Data')
    workspace = await import('../server/workspace-files.mjs?desktop-privacy-test')
  } finally {
    if (previous === undefined) delete process.env.CONCENTUS_DESKTOP_DATA
    else process.env.CONCENTUS_DESKTOP_DATA = previous
  }
  assert.deepEqual((await workspace.openFolder(root)).files, ['README.md'])
  await assert.rejects(
    workspace.snapshotFiles(root, ['redirected/Concentus/Data/cache.json']),
    workspace.WorkspaceFileError,
  )
  await assert.rejects(
    workspace.openFolder(join(root, 'redirected/Concentus/Updater')),
    workspace.WorkspaceFileError,
  )
})
