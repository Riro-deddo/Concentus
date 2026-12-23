// Maintainer command. Reads public metadata and byte ranges only. The installer
// checks the entire downloaded file against the published digest before unpacking.
import assert from 'node:assert/strict'
import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { npmEntries } from '../server/client-locations.mjs'

const file = new URL('../server/client-packages.json', import.meta.url)
const registry = 'https://registry.npmjs.org/'
const manifests = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/'
const storage = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/'
const github = 'https://github.com/ollama/ollama/releases/download/'
const targets = {
  'win32-x64': ['windows_amd64', 'windows-x64/cli_windows_x64.exe', 'ollama-windows-amd64.zip'],
  'darwin-arm64': ['darwin_arm64', 'darwin-arm/cli_mac_arm64.tar.gz', 'ollama-darwin.tgz'],
  'darwin-x64': ['darwin_amd64', 'darwin-x64/cli_mac_x64.tar.gz', 'ollama-darwin.tgz'],
}
const names = {
  codex: '@openai/codex',
  gemini: '@google/gemini-cli',
  qwencli: '@qwen-code/qwen-code',
  claude: '@anthropic-ai/claude-code',
}
const common = ['codex', 'gemini', 'qwencli']
const native = ['agy', 'codex', 'claude', 'ollama']
const ids = [...Object.keys(names), 'agy', 'ollama']
const semver = /^\d+\.\d+\.\d+$/
const groups = ['common', ...Object.keys(targets)]
const entries = (group) => (group === 'common' ? common : native)

function source(group, id, version) {
  if (id === 'agy') return storage + version + '/' + targets[group][1]
  if (id === 'ollama') return github + 'v' + version + '/' + targets[group][2]
  const name = names[id] + (id === 'claude' ? '-' + group : '')
  const suffix = id === 'codex' && group !== 'common' ? '-' + group : ''
  return registry + name + '/-/' + name.split('/')[1] + '-' + version + suffix + '.tgz'
}

function versionOf(group, id, url) {
  const version = url.match(id === 'agy' ? /\d+\.\d+\.\d+-\d+/ : /\d+\.\d+\.\d+/)?.[0]
  assert.ok(
    version && url === source(group, id, version),
    'Unexpected download source for ' + group + '/' + id,
  )
  return version
}

function validate(catalog) {
  const keys = (object, expected) => assert.deepEqual(Object.keys(object).sort(), [...expected].sort())
  const versions = {}
  keys(catalog, groups)
  for (const group of groups) {
    keys(catalog[group], entries(group))
    for (const id of entries(group)) {
      const asset = catalog[group][id]
      const algorithm = id === 'ollama' ? 'sha256' : 'sha512'
      keys(asset, ['url', 'bytes', algorithm])
      const version = versionOf(group, id, asset.url)
      versions[id] ??= version
      assert.equal(versions[id], version, 'Mixed platform versions for ' + id)
      assert.ok(
        Number.isSafeInteger(asset.bytes) && asset.bytes > 0 && asset.bytes <= 4 * 1024 ** 3,
        'Invalid size for ' + id,
      )
      assert.match(asset[algorithm], id === 'ollama' ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{128}$/)
    }
  }
  assert.deepEqual(
    catalog['darwin-arm64'].ollama,
    catalog['darwin-x64'].ollama,
    'Expected one universal Ollama archive',
  )
  return versions
}

async function request(url, range = false) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: range ? { 'accept-encoding': 'identity', range: 'bytes=0-0' } : {},
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error(url + ' returned HTTP ' + response.status)
  }
  if (!range) return response.json()
  await response.body?.cancel()
  const size =
    response.status === 206
      ? /^bytes 0-0\/(\d+)$/.exec(response.headers.get('content-range'))?.[1]
      : response.headers.get('content-length')
  assert.ok(size && !response.headers.get('content-encoding'), 'Missing archive size for ' + url)
  return Number(size)
}

async function npm(name, version = 'latest', target) {
  const pkg = await request(registry + name + '/' + version)
  assert.equal(pkg.name, name)
  if (version === 'latest') assert.match(pkg.version, semver)
  else assert.equal(pkg.version, version)
  if (target) {
    const [os, cpu] = target.split('-')
    assert.deepEqual(pkg.os, [os])
    assert.deepEqual(pkg.cpu, [cpu])
  }
  return pkg
}

async function archive(group, id, pkg) {
  const { tarball: url, integrity } = pkg.dist
  const version = versionOf(group, id, url)
  const nativeCodex = group !== 'common' && id === 'codex'
  assert.equal(pkg.version, nativeCodex ? version + '-' + group : version, 'Mismatched archive for ' + id)
  const hash = Buffer.from(integrity.slice(7), 'base64')
  assert.ok(
    hash.length === 64 && integrity === 'sha512-' + hash.toString('base64'),
    'Missing npm integrity for ' + id,
  )
  return { url, sha512: hash.toString('hex'), bytes: await request(url, true) }
}

async function refresh(pins) {
  const releaseURL = 'https://api.github.com/repos/ollama/ollama/releases/'
  const [release, ...packages] = await Promise.all([
    request(releaseURL + (pins.ollama ? 'tags/v' + pins.ollama : 'latest')),
    ...Object.entries(names).map(([id, name]) => npm(name, pins[id])),
  ])
  assert.ok(
    !release.prerelease && !release.draft && /^v\d+\.\d+\.\d+$/.test(release.tag_name),
    'Unexpected Ollama release',
  )
  if (pins.ollama) assert.equal(release.tag_name, 'v' + pins.ollama)
  const pkg = Object.fromEntries(Object.keys(names).map((id, i) => [id, packages[i]]))
  const shared = await Promise.all(
    common.map(async (id) => {
      const entry = pkg[id].bin[id === 'qwencli' ? 'qwen' : id]
      assert.equal(names[id] + '/' + entry, npmEntries[id][0], 'Review changed CLI entry point for ' + id)
      assert.equal(
        Object.keys(pkg[id].dependencies ?? {}).length,
        0,
        'Review new runtime dependencies for ' + id,
      )
      return [id, await archive('common', id, pkg[id])]
    }),
  )
  const platforms = await Promise.all(
    Object.entries(targets).map(async ([group, [manifest, , filename]]) => {
      const codex = pkg.codex.version + '-' + group
      const claude = names.claude + '-' + group
      assert.equal(
        pkg.codex.optionalDependencies[names.codex + '-' + group],
        'npm:' + names.codex + '@' + codex,
      )
      assert.equal(pkg.claude.optionalDependencies[claude], pkg.claude.version)
      const [agy, openai, anthropic] = await Promise.all([
        request(manifests + manifest + '.json'),
        npm(names.codex, codex, group),
        npm(claude, pkg.claude.version, group),
      ])
      assert.equal(versionOf(group, 'agy', agy.url).split('-')[0], agy.version)
      if (pins.agy) assert.equal(agy.version, pins.agy, 'Antigravity publishes only the current manifest')
      const asset = release.assets.find((a) => a.name === filename)
      assert.equal(asset?.browser_download_url, source(group, 'ollama', release.tag_name.slice(1)))
      assert.match(asset.digest, /^sha256:[0-9a-f]{64}$/)
      const [bytes, codexAsset, claudeAsset] = await Promise.all([
        request(agy.url, true),
        archive(group, 'codex', openai),
        archive(group, 'claude', anthropic),
      ])
      return [
        group,
        {
          agy: { url: agy.url, sha512: agy.sha512, bytes },
          codex: codexAsset,
          claude: claudeAsset,
          ollama: { url: asset.browser_download_url, sha256: asset.digest.slice(7), bytes: asset.size },
        },
      ]
    }),
  )
  const next = { common: Object.fromEntries(shared), ...Object.fromEntries(platforms) }
  validate(next)
  return next
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      ...Object.fromEntries(ids.map((id) => [id, { type: 'string' }])),
      write: { type: 'boolean' },
      offline: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (options.help) {
    console.log('node scripts/refresh-client-packages.mjs [--offline | --write] [--<client>=x.y.z]')
    console.log('Clients: ' + ids.join(', ') + '. Antigravity checks the current release only.')
    console.log('Default: compare with official metadata. Exit 0 if current, 1 for updates, 2 for errors.')
    return
  }
  for (const id of ids) if (options[id] !== undefined) assert.match(options[id], semver)
  const original = await readFile(file, 'utf8')
  const current = JSON.parse(original)
  const versions = validate(current)
  if (options.offline) {
    assert.equal(Object.keys(options).length, 1, '--offline only checks the existing lock')
    console.log('Validated local package records for all three platforms.', versions)
    return
  }
  const next = await refresh(options)
  let changes = 0
  for (const group of groups)
    for (const id of entries(group)) {
      const before = current[group][id],
        after = next[group][id]
      if (before.url === after.url) {
        assert.deepEqual(before, after, 'Size or digest changed at the same URL for ' + group + '/' + id)
        continue
      }
      changes++
      console.log(
        group + '/' + id,
        versions[id],
        '->',
        versionOf(group, id, after.url),
        before.bytes,
        '->',
        after.bytes,
        'bytes',
        after.sha512 ?? after.sha256,
      )
    }
  if (!changes) return console.log('All 15 package records match official metadata.')
  if (!options.write) {
    console.log(changes + ' changes available. Review the package layouts before using --write.')
    process.exitCode = 1
    return
  }
  const temp = new URL(file.href + '.' + process.pid + '.tmp')
  assert.equal(await readFile(file, 'utf8'), original, 'Lock file changed during the check')
  await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx' })
  try {
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
  console.log('Updated ' + changes + ' records in server/client-packages.json.')
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 2
})
