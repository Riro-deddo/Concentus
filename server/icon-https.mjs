import dns from 'node:dns'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const special =
  /\.(?:localhost|local|localdomain|internal|lan|corp|home|arpa|onion|invalid|test|example|alt)$/
const reserved = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '168.63.129.16/32',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '2620:4f:8000::/48',
  '3fff::/20',
]) {
  const [ip, prefix] = cidr.split('/')
  reserved.addSubnet(ip, Number(prefix), isIP(ip) === 4 ? 'ipv4' : 'ipv6')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

function isPublic({ address, family }) {
  if (isIP(address) !== family || address.includes('%')) return false
  if (family === 4) return !reserved.check(address)
  return family === 6 && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
}

// Resolve inside the actual TLS connection. The socket receives only checked addresses
// and does no second lookup. Host, SNI and certificate verification retain the DNS name.
function publicLookup(host, options, done) {
  dns.lookup(host + '.', { all: true }, (error, records) => {
    if (error || !records.length || !records.every(isPublic))
      return done(Error('无法确认图标来源的公网地址。'))
    if (options.all) done(null, records)
    else done(null, records[0].address, records[0].family)
  })
}

async function readResponse(response, limit) {
  const { headers, statusCode } = response
  const length = headers['content-length']
  const encoding = headers['content-encoding']?.toLowerCase()
  const transfer = headers['transfer-encoding']?.toLowerCase()
  try {
    if (statusCode !== 200 || (encoding && encoding !== 'identity') || (transfer && transfer !== 'chunked'))
      throw Error('图标来源响应无效。')
    if (length != null && (!/^\d+$/.test(length) || Number(length) > limit)) throw Error('响应长度无效。')
    const chunks = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > limit) throw Error('响应超过大小限制。')
      chunks.push(chunk)
    }
    if (length != null && Number(length) !== size) throw Error('响应不完整。')
    const type = headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
    return { bytes: Buffer.concat(chunks, size), type }
  } finally {
    response.destroy()
  }
}

export async function readPublic(url, { signal, limit = 512 * 1024, accept = '*/*' } = {}) {
  const target = new URL(url)
  const { hostname } = target
  if (
    target.protocol !== 'https:' ||
    target.port ||
    target.username ||
    target.password ||
    hostname.length > 253 ||
    !domain.test(hostname) ||
    special.test(hostname) ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  )
    throw Error('无效的图标来源或大小限制。')
  const timeout = AbortSignal.timeout(8000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  deadline.throwIfAborted()
  return new Promise((resolve, reject) => {
    const request = https.get(
      target,
      {
        agent: false,
        lookup: publicLookup,
        servername: hostname,
        rejectUnauthorized: true,
        signal: deadline,
        headers: { Accept: accept, 'Accept-Encoding': 'identity' },
      },
      (res) => readResponse(res, limit).then(resolve, reject),
    )
    request.on('error', reject)
    request.on('upgrade', (_, socket) => {
      socket.destroy()
      reject(Error('图标来源协议无效。'))
    })
  })
}
