import test from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import { signManifest } from '../scripts/update-feed.mjs'
import { feed } from '../server/update-manifest.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planRelease, releaseFiles, stage, checkAssets, publish, notes } from '../scripts/release.mjs'

const version = '1.2.3'
const lock = { version, packages: { '': { version } } }
const env = {
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF: 'refs/tags/v1.2.3',
  GITHUB_SHA: 'f'.repeat(40),
  GITHUB_REPOSITORY: 'owner/repo',
}
const plan = planRelease(env, version, lock)

test('GitHub and desktop release notes keep Chinese and English in two complete sections', () => {
  const { version: current } = JSON.parse(readFileSync('package.json', 'utf8'))
  const source = readFileSync('docs/releases/v' + current + '.md', 'utf8')
    .replaceAll('\r', '')
    .trim()
  const parts = source.split(/^## /m).filter(Boolean)
  assert.equal(parts.length, 2)
  assert.ok(parts.every((part) => part.length <= 4000))
  assert.match(parts[0], /[\u4e00-\u9fff]/)
  assert.doesNotMatch(parts[1], /[\u4e00-\u9fff]/)
  const body = notes(plan, env.GITHUB_REPOSITORY, env.GITHUB_SHA, source)
  const [zh, en] = body.split(/^## English$/m)
  assert.match(zh, /Windows 安装版/)
  assert.doesNotMatch(zh, /Windows installer/)
  assert.match(zh, /未签名/)
  assert.match(en, /Windows installer/)
  assert.match(en, /unsigned/)
  assert.doesNotMatch(en, /[\u4e00-\u9fff]/)
  for (const file of releaseFiles(version)) assert.ok(zh.includes(file) && en.includes(file))
  assert.ok(body.endsWith('<!-- concentus-release ' + env.GITHUB_SHA + ' -->\n'))
})

test('release policy defaults to certificate-free builds and validates both mode flags', () => {
  assert.deepEqual(plan, { version, windows: 'unsigned', macos: 'adhoc' })
  const signed = {
    ...env,
    CONCENTUS_MACOS_SIGNING: 'developer-id',
    CONCENTUS_WINDOWS_SIGNING: 'authenticode',
  }
  assert.deepEqual(planRelease(signed, version, lock), {
    version,
    windows: 'authenticode',
    macos: 'developer-id',
  })
  assert.deepEqual(planRelease({ ...signed, GITHUB_EVENT_NAME: 'workflow_dispatch' }, version, lock), plan)
  for (const change of [{ CONCENTUS_MACOS_SIGNING: 'typo' }, { CONCENTUS_WINDOWS_SIGNING: 'true' }])
    assert.throws(() => planRelease({ ...env, ...change }, version, lock), /signing mode/)
})

test('wrong tags, unexpected triggers, lockfile drift and manual publishing are refused', async () => {
  for (const change of [
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/main' },
    { GITHUB_REF: 'refs/tags/v1.2.4' },
  ])
    assert.throws(() => planRelease({ ...env, ...change }, version, lock), /version tag/)
  assert.throws(() => planRelease(env, version, { ...lock, version: '1.2.0' }), /same stable/)
  assert.throws(
    () => planRelease(env, version, { ...lock, packages: { '': { version: '1.0.0' } } }),
    /same stable/,
  )
  await assert.rejects(
    () => publish(plan, { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' }, null, () => assert.fail()),
    /tag push/,
  )
})

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
function fixtures(t) {
  const dir = mkdtempSync(join(tmpdir(), 'concentus-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const names = releaseFiles(version)
  for (const name of names) writeFileSync(join(dir, name), name)
  writeFileSync(join(dir, feed), signManifest(dir, version, '', privateKey))
  return { dir, names: [...names, feed] }
}

test('checksums cover all four packages and the signed desktop update manifest', (t) => {
  const { dir, names } = fixtures(t)
  const assets = stage(dir, version, publicKey)
  assert.deepEqual([...assets.keys()], [...names, 'SHA256SUMS.txt'])
  const entries = readFileSync(join(dir, 'SHA256SUMS.txt'), 'utf8').trim().split('\n')
  assert.deepEqual(
    entries,
    names.map((name) => assets.get(name).digest.slice(7) + '  ' + name),
  )
  const actual = Array.from(assets, ([name, item]) => ({ name, ...item, state: 'uploaded' }))
  checkAssets([...actual].reverse(), assets)
  for (const change of [{ digest: 'wrong' }, { size: 0 }, { state: 'new' }, { name: actual[1].name }]) {
    assert.throws(
      () => checkAssets([{ ...actual[0], ...change }, ...actual.slice(1)], assets),
      /verification failed/,
    )
  }
  assert.throws(() => checkAssets(actual.slice(1), assets), /Incomplete/)
})

test('empty installers, partial builds and extra files cannot be staged', (t) => {
  const { dir, names } = fixtures(t)
  writeFileSync(join(dir, names[0]), '')
  assert.throws(() => stage(dir, version), /Empty/)
  rmSync(join(dir, names[0]))
  assert.throws(() => stage(dir, version), /missing/)
  writeFileSync(join(dir, 'secret.p12'), 'not for publication')
  assert.throws(() => stage(dir, version), /Unexpected/)
})

test('a signed update list must match the embedded key, version and exact package bytes', (t) => {
  const { dir, names } = fixtures(t)
  assert.throws(() => stage(dir, version), /signature/)
  writeFileSync(join(dir, feed), signManifest(dir, '2.0.0', '', privateKey))
  assert.throws(() => stage(dir, version, publicKey), /version mismatch/)
  writeFileSync(join(dir, feed), signManifest(dir, version, '', privateKey))
  writeFileSync(join(dir, names[0]), 'modified')
  assert.throws(() => stage(dir, version, publicKey), /package mismatch/)
})

test('only a verified draft owned by this run can become public', async (t) => {
  const assets = stage(fixtures(t).dir, version, publicKey)
  for (const scenario of [
    'clean',
    'delayed',
    'timeout',
    'resume',
    'existing',
    'unrelated',
    'extra',
    'changed tag',
    'corrupt',
  ]) {
    const waits = []
    const isNew = ['clean', 'delayed', 'timeout'].includes(scenario)
    let approved = false,
      created = false,
      uploads = 0,
      checked = 0
    const record = {
      name: 'Concentus · 和声 v1.2.3',
      tag_name: 'v1.2.3',
      draft: scenario !== 'existing',
      prerelease: false,
      id: 17,
      author: { login: scenario === 'unrelated' ? 'someone' : 'github-actions[bot]' },
      body: '<!-- concentus-release ' + env.GITHUB_SHA + ' -->',
      assets: scenario === 'extra' ? [{ name: 'unexpected' }] : [],
    }
    function gh(...args) {
      const [command, path] = args
      if (command === 'release') {
        if (path === 'create') {
          assert.equal(created, false)
          assert.ok(args.includes('--verify-tag') && args.includes('--draft'))
          created = true
        } else if (path === 'upload') {
          uploads++
          record.assets = Array.from(assets, ([name, item]) => ({ name, ...item, state: 'uploaded' }))
          if (scenario === 'corrupt') record.assets[0].digest = 'changed'
        } else assert.equal(path, 'edit')
        return ''
      }
      assert.equal(command, 'api')
      if (path.endsWith('/commits/refs/tags/v1.2.3'))
        return JSON.stringify({
          sha: ++checked === 2 && scenario === 'changed tag' ? 'other' : env.GITHUB_SHA,
        })
      if (path.includes('/releases?')) {
        const missing =
          (isNew && !created) || scenario === 'timeout' || (scenario === 'delayed' && waits.length < 3)
        return JSON.stringify(missing ? [] : [record])
      }
      assert.ok(path.endsWith('/releases/17'))
      if (args.includes('PATCH')) {
        approved = true
        return JSON.stringify({ ...record, draft: false, published_at: 'now', html_url: 'published' })
      }
      return JSON.stringify(record)
    }
    const run = () => publish(plan, env, assets, gh, 'notes.md', (ms) => waits.push(ms))
    const ok = ['clean', 'delayed', 'resume'].includes(scenario)
    if (ok) assert.equal(await run(), 'published')
    else if (scenario === 'timeout') {
      await assert.rejects(run, /Cannot find the release draft/)
      assert.equal(waits.length, 5)
      assert.equal(uploads, 0)
    } else await assert.rejects(run, /Refusing|Unexpected|changed|verification failed/)
    if (scenario === 'delayed') assert.deepEqual(waits, [1000, 2000, 4000])
    assert.equal(approved, ok)
    assert.equal(created, isNew)
    if (['existing', 'unrelated', 'extra'].includes(scenario)) assert.equal(uploads, 0)
  }
})
