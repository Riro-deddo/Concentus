import { BlockList, isIP } from 'node:net'

const maxBytes = 16 * 1024
const invalid = { error: 'locationInvalid' }
const transportErrors = {
  PROXY_AUTH: 'proxyAuth',
  PROXY_CONFIG: 'locationProxy',
  PROXY_TLS: 'proxyCert',
  PROXY_UNAVAILABLE: 'locationConnect',
  API_TLS: 'locationCert',
  API_REDIRECT: 'locationRedirect',
}

// A private or scoped address is not the public exit seen by GeoJS.
const local = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
])
  local.addSubnet(address, prefix, isIP(address) === 6 ? 'ipv6' : 'ipv4')

function parse(data) {
  const ip = data?.ip
  if (typeof ip !== 'string' || ip.includes('%') || !isIP(ip)) return invalid
  if (local.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')) return invalid
  const countryCode = data.country_code ?? ''
  if (typeof countryCode !== 'string' || (countryCode && !/^[A-Z]{2}$/.test(countryCode))) return invalid
  const location = { ip, countryCode }
  for (const key of ['country', 'region', 'city']) {
    const value = data[key] ?? ''
    if (typeof value !== 'string' || !/^[\p{L}\p{M}\p{N} .,'’()&-]{0,100}$/u.test(value)) return invalid
    location[key] = value.trim() === 'Unknown' ? '' : value.trim()
  }
  return { location }
}

// Keep lookup failures independent of model credentials, billing and cooldowns.
// Only the five validated fields above can reach the UI, even on an upstream error.
export async function lookupLocation(transport, proxy, signal) {
  const chunks = []
  let bytes = 0
  try {
    const response = await transport(proxy, signal)
    const { status, body } = response
    const json = /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type'))
    if (signal.aborted || status !== 200 || !json) {
      await body?.cancel().catch(() => {})
      if (status >= 300 && status < 400) return { error: 'locationRedirect' }
      if (status === 429) return { error: 'locationLimit' }
      return status === 200 ? invalid : { error: 'locationUnavailable' }
    }
    if (!body) return invalid
    for await (const chunk of body) {
      bytes += chunk.byteLength
      if (bytes > maxBytes || signal.aborted) return invalid
      chunks.push(chunk)
    }
  } catch (error) {
    return {
      error: Object.hasOwn(transportErrors, error?.code)
        ? transportErrors[error.code]
        : 'locationUnavailable',
    }
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    return parse(JSON.parse(text))
  } catch {
    return invalid
  }
}
