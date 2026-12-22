import { createHash, createPrivateKey, sign } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  feed,
  project,
  signingBytes,
  targets,
  validVersion,
  verifiedManifest,
} from '../server/update-manifest.mjs'

export function signManifest(folder, version, notesText, privateKey) {
  if (!validVersion(version) || privateKey.asymmetricKeyType !== 'ed25519')
    throw Error('Invalid update signing inputs')
  const files = {}
  for (const name of Object.values(targets)) {
    const path = join(folder, name)
    const info = lstatSync(path)
    if (!info.isFile() || !info.size) throw Error('Missing update package')
    files[name] = { size: info.size, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') }
  }
  // Desktop release notes are plain text. Never render release Markdown inside the client.
  const sections = notesText
    .split(/^## /m)
    .map((s) => s.trim())
    .filter(Boolean)
  const clean = (s) =>
    s
      ?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replaceAll('**', '')
      .replaceAll('`', '')
      .slice(0, 4000) ?? ''
  const manifest = {
    schema: 1,
    project,
    version,
    notes: clean(sections[0]),
    notesEn: clean(sections[1]),
    files,
  }
  const signature = sign(null, signingBytes(manifest), privateKey).toString('base64')
  return JSON.stringify({ manifest, signature }, null, 2) + '\n'
}

function main() {
  const secret = process.env.CONCENTUS_UPDATE_KEY
  delete process.env.CONCENTUS_UPDATE_KEY
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  if (
    !secret ||
    process.env.GITHUB_REPOSITORY !== project ||
    process.env.GITHUB_EVENT_NAME !== 'push' ||
    process.env.GITHUB_REF !== 'refs/tags/v' + version
  )
    throw Error('Update signing requires a trusted release tag and key')
  let notes = ''
  try {
    notes = readFileSync('docs/releases/v' + version + '.md', 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const document = signManifest('release', version, notes, createPrivateKey(secret))
  verifiedManifest(document)
  writeFileSync(join('release', feed), document, { flag: 'wx' })
  console.log('Verified desktop update signature for v' + version)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
