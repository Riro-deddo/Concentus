import { createPublicKey, verify } from 'node:crypto'
import trust from '../shared/update-key.json' with { type: 'json' }

export const project = 'Riro-deddo/Concentus'
export const feed = 'Concentus-update.json'
export const targets = Object.freeze({
  'windows-installer': 'Concentus-Setup-x64.exe',
  'windows-portable': 'Concentus-Windows-x64.zip',
  macos: 'Concentus-macOS.dmg',
})
export const publisher = createPublicKey({
  key: Buffer.from(trust.ed25519, 'base64'),
  format: 'der',
  type: 'spki',
})

// Stable desktop versions only. Do not let a release supply a URL or a local path.
const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/
export function validVersion(value) {
  return typeof value === 'string' && stable.test(value)
}

export function newer(version, current) {
  if (!validVersion(version) || !validVersion(current)) return false
  const a = version.split('.').map(Number)
  const b = current.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

export function signingBytes(manifest) {
  return Buffer.from('Concentus desktop update v1\n' + JSON.stringify(manifest))
}

export function verifiedManifest(document, key = publisher) {
  const { manifest, signature } = JSON.parse(document)
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    typeof signature !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
    !verify(null, signingBytes(manifest), key, Buffer.from(signature, 'base64'))
  )
    throw Error('Invalid update signature')
  if (
    manifest?.schema !== 1 ||
    manifest.project !== project ||
    !validVersion(manifest.version) ||
    [manifest.notes, manifest.notesEn].some((n) => typeof n !== 'string' || n.length > 4000)
  )
    throw Error('Invalid release metadata')
  for (const name of Object.values(targets)) {
    const asset = manifest.files?.[name]
    if (
      !Number.isSafeInteger(asset?.size) ||
      asset.size < 1 ||
      asset.size > 512 * 1024 * 1024 ||
      typeof asset.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(asset.sha256)
    )
      throw Error('Invalid update asset')
  }
  return manifest
}
