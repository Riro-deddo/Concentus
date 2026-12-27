import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { feed, targets, verifiedManifest } from '../server/update-manifest.mjs'

const manifest = 'SHA256SUMS.txt'
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
function requireThat(valid, message) {
  if (!valid) throw new Error(message)
}

export function planRelease(env, version, lock) {
  const tag = 'v' + version
  requireThat(
    stable.test(tag) && lock.version === version && lock.packages[''].version === version,
    'Expected the same stable version in package.json and package-lock.json',
  )
  const preview = env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  requireThat(
    preview || (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/tags/' + tag),
    'Only a matching version tag can publish',
  )
  const windows = preview ? 'unsigned' : env.CONCENTUS_WINDOWS_SIGNING || 'unsigned'
  const macos = preview ? 'adhoc' : env.CONCENTUS_MACOS_SIGNING || 'adhoc'
  requireThat(['unsigned', 'authenticode'].includes(windows), 'Invalid Windows signing mode')
  requireThat(['adhoc', 'developer-id'].includes(macos), 'Invalid macOS signing mode')
  return { version, windows, macos }
}

export function releaseFiles(version) {
  return [
    'Concentus-macOS.dmg',
    'Concentus-Setup-x64.exe',
    'Concentus-Windows-x64.zip',
    'Concentus-' + version + '.zip',
  ]
}

export function stage(folder, version, key) {
  const names = [...releaseFiles(version), feed]
  const entries = readdirSync(folder)
  requireThat(
    entries.length === names.length && entries.every((name) => names.includes(name)),
    'Unexpected or missing release file',
  )
  const assets = new Map()
  function inspect(name) {
    const path = join(folder, name)
    const file = lstatSync(path)
    requireThat(file.isFile() && file.size > 0, 'Empty or invalid file ' + name)
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
    assets.set(name, { size: file.size, digest: 'sha256:' + digest })
    return digest + '  ' + name
  }
  const hashes = names.map(inspect)
  const signed = verifiedManifest(readFileSync(join(folder, feed), 'utf8'), key)
  requireThat(signed.version === version, 'Signed update version mismatch')
  for (const name of Object.values(targets)) {
    const actual = assets.get(name)
    const expected = signed.files[name]
    requireThat(
      actual.size === expected.size && actual.digest === 'sha256:' + expected.sha256,
      'Signed update package mismatch',
    )
  }
  writeFileSync(join(folder, manifest), hashes.join('\n') + '\n', { flag: 'wx' })
  inspect(manifest)
  return assets
}

export function checkAssets(actual, expected) {
  const seen = new Set()
  for (const item of actual) {
    const wanted = expected.get(item.name)
    requireThat(
      wanted &&
        !seen.has(item.name) &&
        item.state === 'uploaded' &&
        wanted.size === item.size &&
        wanted.digest === item.digest,
      'Release verification failed for ' + item.name,
    )
    seen.add(item.name)
  }
  requireThat(seen.size === expected.size, 'Incomplete GitHub release')
}

export function notes({ version, windows, macos }, repo, sha, extra) {
  const url = 'https://github.com/' + repo + '/releases/download/v' + version + '/'
  const files = [...releaseFiles(version), manifest]
  const links = (labels) => files.map((file, i) => '[' + labels[i] + '](' + url + file + ')').join(' · ')
  const sections = extra.trim().split(/(?=^## )/m)
  requireThat(
    !extra.trim() || sections.length === 2,
    'Release notes need a Chinese section followed by English',
  )
  const zh = sections[0]?.trim() || '## 中文'
  const en = sections[1]?.trim() || '## English'
  // Keep each heading and its copy intact. Desktop consumes the same two
  // sections, while GitHub also includes the actual build and download details.
  return (
    [
      '[English](#english)',
      zh,
      links(['macOS 通用版', 'Windows 安装版', 'Windows 免安装版', '浏览器版', 'SHA-256 校验值']),
      windows === 'unsigned' ? 'Windows x64 客户端未签名。' : 'Windows x64 客户端已通过签名验证。',
      macos === 'adhoc'
        ? 'macOS 14+ 通用版仅做临时签名，未经 Apple 公证。'
        : 'macOS 14+ 通用版已签名并通过 Apple 公证。',
      '浏览器版需要 Node.js 22.12 或更高版本。',
      '---',
      ...(en.startsWith('## English\n') || en === '## English' ? [] : ['<a id="english"></a>']),
      en,
      links([
        'Universal Mac',
        'Windows installer',
        'Windows portable ZIP',
        'Browser edition',
        'SHA-256 checksums',
      ]),
      windows === 'unsigned'
        ? 'Windows x64 builds are unsigned.'
        : 'Windows x64 builds have verified Authenticode signatures.',
      macos === 'adhoc'
        ? 'The universal app for macOS 14+ is ad hoc signed and has not been notarized by Apple.'
        : 'The universal app for macOS 14+ is Developer ID signed and notarized.',
      'The browser edition requires Node.js 22.12 or later.',
      '<!-- concentus-release ' + sha + ' -->',
    ].join('\n\n') + '\n'
  )
}

// Keep the write token out of every job that installs dependencies or runs the app.
export async function publish(plan, env, assets, gh, notesFile, wait = delay) {
  const tag = 'v' + plan.version
  const repo = env.GITHUB_REPOSITORY
  const sha = env.GITHUB_SHA
  const title = 'Concentus · 和声 ' + tag
  requireThat(
    env.GITHUB_EVENT_NAME === 'push' &&
      env.GITHUB_REF === 'refs/tags/' + tag &&
      /^[0-9a-f]{40}$/.test(sha) &&
      stable.test(tag),
    'Expected a tag push and full commit SHA',
  )
  const api = (path, ...args) => JSON.parse(gh('api', 'repos/' + repo + '/' + path, ...args))
  function checkRef() {
    requireThat(
      api('commits/refs/tags/' + tag, '--jq', '{sha:.sha}').sha === sha,
      'Tag changed during release',
    )
  }
  function checkDraft(draft) {
    requireThat(
      draft.draft &&
        draft.tag_name === tag &&
        !draft.prerelease &&
        draft.name === title &&
        draft.author.login === 'github-actions[bot]' &&
        draft.body?.includes('<!-- concentus-release ' + sha + ' -->'),
      'Refusing to change an existing release or an unrelated draft',
    )
    requireThat(
      draft.assets.every((file) => assets.has(file.name)),
      'Unexpected assets in draft',
    )
  }
  checkRef()
  const findRelease = () => api('releases?per_page=100').find((r) => r.tag_name === tag)
  let existing = findRelease()
  if (existing) {
    // Resume only our own draft after an interrupted upload. Never replace published files.
    checkDraft(existing)
    gh('release', 'edit', tag, '--draft', '--notes-file', notesFile)
  } else {
    gh(
      'release',
      'create',
      tag,
      '--draft',
      '--verify-tag',
      '--target',
      sha,
      '--title',
      title,
      '--notes-file',
      notesFile,
    )
    // The list endpoint can lag behind a successful create. Retry only the read,
    // never create a duplicate draft or upload before confirming ownership.
    for (const ms of [1000, 2000, 4000, 8000, 16000]) {
      await wait(ms)
      existing = findRelease()
      if (existing) break
    }
  }
  const id = existing?.id
  requireThat(Number.isSafeInteger(id), 'Cannot find the release draft')
  const path = 'releases/' + id
  const draft = api(path)
  checkDraft(draft)
  gh('release', 'upload', tag, ...Array.from(assets.keys(), (name) => join('release', name)), '--clobber')
  const uploaded = api(path)
  checkDraft(uploaded)
  checkAssets(uploaded.assets, assets)
  checkRef()
  const live = api(path, '--method', 'PATCH', '-F', 'draft=false', '-f', 'make_latest=legacy')
  requireThat(!live.draft && live.tag_name === tag && live.published_at, 'Draft was not published')
  checkAssets(live.assets, assets)
  return live.html_url
}

async function main(mode, env) {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const plan = planRelease(env, read('package.json').version, read('package-lock.json'))
  const { version, windows } = plan
  requireThat(
    execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() === env.GITHUB_SHA,
    'Wrong checkout',
  )
  if (mode === 'prepare') {
    if (windows === 'authenticode') {
      requireThat(
        /^[a-fA-F0-9]{40}$/.test(env.CONCENTUS_WINDOWS_THUMBPRINT || '') &&
          /^[a-zA-Z0-9_.-]+$/.test(env.CONCENTUS_WINDOWS_RUNNER || ''),
        'Configure the dedicated Windows signer and certificate thumbprint before enabling Authenticode',
      )
    }
    for (const [key, value] of Object.entries(plan))
      appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n')
    return
  }
  requireThat(mode === 'publish', 'Unknown release command')
  const assets = stage('release', version)
  console.log(readFileSync(join('release', manifest), 'utf8'))
  const notesFile = join(env.RUNNER_TEMP || tmpdir(), 'concentus-release.md')
  let extra = ''
  try {
    extra = readFileSync('docs/releases/v' + version + '.md', 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  writeFileSync(notesFile, notes(plan, env.GITHUB_REPOSITORY, env.GITHUB_SHA, extra))
  const gh = (...args) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      env: { ...env, GH_REPO: env.GITHUB_REPOSITORY },
    })
  const url = await publish(plan, env, assets, gh, notesFile)
  console.log(url)
  appendFileSync(env.GITHUB_STEP_SUMMARY, '[Concentus v' + version + '](' + url + ')\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv[2], process.env)
