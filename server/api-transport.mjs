import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import tls from 'node:tls'
import cloud from '../shared/cloud.json' with { type: 'json' }
import { endpoints } from './discovery.mjs'

const failures = {
  API_TARGET: '仅允许访问当前模型服务的模型列表和消息接口。',
  API_REDIRECT: '模型 API 返回重定向，已停止请求。',
  PROXY_CONFIG: '请检查代理类型、主机和端口。仅 HTTPS 代理支持身份验证。',
  PROXY_AUTH: '代理身份验证失败，请核对代理用户名和密码。',
  PROXY_TLS: '无法验证代理的安全证书，本次未提交任务。',
  PROXY_UNAVAILABLE: '无法连接到你配置的代理。任务已保留。请检查设置，或关闭代理后重新发送。',
  API_TLS: '无法验证模型服务的安全证书，本次未提交任务。',
  API_UNAVAILABLE: '无法连接到模型服务，请检查网络。',
  API_INTERRUPTED: '模型 API 连接中断，已提交的请求可能已计费。',
}

export class ApiTransportError extends Error {
  constructor(code) {
    super(failures[code])
    this.code = code
  }
}

// Never surface socket errors, request headers, connection names or proxy responses.
function failure(error, signal, proxy = false) {
  if (signal?.aborted) return new DOMException('操作已取消。', 'AbortError')
  if (error instanceof ApiTransportError) return error
  if (error?.cause?.message === 'unexpected redirect') return new ApiTransportError('API_REDIRECT')
  const code = error?.cause?.code ?? error?.code
  if (/CERT|SELF_SIGNED|ISSUER|SIGNATURE|ERR_TLS_|ERR_SSL_|UNABLE_TO_VERIFY/.test(code))
    return new ApiTransportError(proxy ? 'PROXY_TLS' : 'API_TLS')
  return new ApiTransportError(proxy ? 'PROXY_UNAVAILABLE' : 'API_UNAVAILABLE')
}

function endpoint(provider) {
  if (typeof provider !== 'string' || !Object.hasOwn(cloud, provider))
    throw new ApiTransportError('API_TARGET')
  const target = new URL(cloud[provider].endpoint)
  if (target.protocol !== 'https:' || target.port || target.username || target.password || target.hash)
    throw new ApiTransportError('API_TARGET')
  return target
}

// Copy only the fields used by our protocols. Do not forward browser, adapter
// or proxy metadata. Both transports must send the exact snapshot we validate.
const apiHeaders = new Map(
  ['x-api-key', 'anthropic-version', 'x-goog-api-key', 'Authorization', 'Content-Type', 'Accept'].map(
    (name) => [name.toLowerCase(), name],
  ),
)
const routerCatalog = 'https://openrouter.ai/api/v1/models'
function prepare(url, init, provider) {
  const api = endpoint(provider)
  try {
    const target = new URL(url)
    const catalog = provider === 'openrouter' && target.href === routerCatalog
    const { method = 'GET', body, signal } = init
    const headers = {}
    for (const [name, value] of new Headers(init.headers)) {
      if (!apiHeaders.has(name) || (catalog && name !== 'accept')) throw new ApiTransportError('API_TARGET')
      headers[apiHeaders.get(name)] = value
    }
    const request = { target, init: { method, headers, body, signal } }
    if (method === 'POST' && target.href === api.href) return request
    if (method === 'GET' && body == null && Object.hasOwn(endpoints, provider)) {
      if (catalog && target.origin === api.origin) return request
      const list = new URL(endpoints[provider])
      const cursor = provider === 'google' ? 'pageToken' : provider === 'anthropic' ? 'after_id' : null
      if (cursor && target.searchParams.has(cursor))
        list.searchParams.set(cursor, target.searchParams.get(cursor))
      if (list.origin === api.origin && target.href === list.href) return request
    }
  } catch {}
  throw new ApiTransportError('API_TARGET')
}

function tunnel(host, proxy, signal) {
  const authority = host + ':443'
  const { type, host: hostname, port, auth, username, password } = proxy
  const secure = type === 'https'
  if (
    (!secure && type !== 'http') ||
    typeof hostname !== 'string' ||
    !hostname ||
    hostname.length > 253 ||
    (!isIP(hostname) && !/^[a-z0-9.-]+$/i.test(hostname)) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (auth && !secure)
  )
    throw new ApiTransportError('PROXY_CONFIG')
  const headers = { Host: authority }
  if (auth) {
    if (
      typeof username !== 'string' ||
      !username ||
      /[:\r\n]/.test(username) ||
      typeof password !== 'string' ||
      !password ||
      /[\r\n]/.test(password)
    )
      throw new ApiTransportError('PROXY_AUTH')
    headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  }
  return new Promise((resolve, reject) => {
    const request = (secure ? https : http).request({
      hostname,
      port,
      headers,
      signal,
      method: 'CONNECT',
      path: authority,
      agent: false,
      ...(secure && {
        // The CONNECT Host identifies the destination, not the proxy TLS peer.
        servername: isIP(hostname) ? '' : hostname,
        checkServerIdentity: (_, cert) => tls.checkServerIdentity(hostname, cert),
        rejectUnauthorized: true,
      }),
    })
    request.on('error', reject)
    request.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200 || head.length) {
        socket.destroy()
        reject(new ApiTransportError(response.statusCode === 407 ? 'PROXY_AUTH' : 'PROXY_UNAVAILABLE'))
      } else {
        resolve(socket)
      }
    })
    request.end()
  })
}

// Only CONNECT receives a hostname to resolve on the proxy. If an HTTP or TLS
// implementation tries to look up the API locally, fail before sending anything.
function denyTargetLookup(_host, _options, callback) {
  callback(new ApiTransportError('API_TARGET'))
}

// Each tunnel is owned by one operation, including a single model-list page.
// Never reuse a TLS socket across changes of route, identity or consent.
async function handshake(host, proxy, signal) {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), 15_000)
  const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
  let socket
  try {
    stop.throwIfAborted()
    if (proxy !== null) socket = await tunnel(host, proxy, stop)
    stop.throwIfAborted()
    return await new Promise((resolve, reject) => {
      const secure = tls.connect({
        ...(proxy === null ? { host, port: 443 } : { socket, lookup: denyTargetLookup }),
        servername: host,
        rejectUnauthorized: true,
      })
      const abort = () => secure.destroy(new Error())
      stop.addEventListener('abort', abort, { once: true })
      secure.once('secureConnect', () => {
        stop.removeEventListener('abort', abort)
        resolve(secure)
      })
      secure.on('error', (error) => {
        stop.removeEventListener('abort', abort)
        reject(error)
      })
    })
  } catch (error) {
    socket?.destroy()
    throw failure(error, signal, proxy !== null && !socket)
  } finally {
    clearTimeout(timer)
  }
}

export async function testApiTransport(proxy = null, signal, provider) {
  const socket = await handshake(endpoint(provider).hostname, proxy, signal)
  // Flush TLS Finished/close_notify without sending an HTTP request.
  socket.setTimeout(1000, () => socket.destroy())
  socket.end()
}

function responseStream(response, signal) {
  const source = response[Symbol.asyncIterator]()
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await source.next()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch {
        controller.error(failure(new ApiTransportError('API_INTERRUPTED'), signal))
      }
    },
    cancel() {
      response.destroy()
    },
  })
}

async function send(target, init, proxy) {
  const { signal, method, body } = init
  const headers = { ...init.headers, 'Accept-Encoding': 'identity' }
  const socket = await handshake(target.hostname, proxy, signal)
  try {
    signal?.throwIfAborted()
    return await new Promise((resolve, reject) => {
      // Supplying createConnection without an Agent binds this request exclusively
      // to the already verified tunnel. No direct dial is possible on failure.
      const request = https.request(target, {
        createConnection: () => socket,
        lookup: denyTargetLookup,
        // No Agent means ClientRequest otherwise assumes port 80 in Host.
        defaultPort: 443,
        port: 443,
        signal,
        method,
        headers,
      })
      request.on('error', () => reject(new ApiTransportError('API_INTERRUPTED')))
      request.once('upgrade', (_, upgraded) => {
        upgraded.destroy()
        reject(new ApiTransportError('API_INTERRUPTED'))
      })
      request.once('response', (response) => {
        try {
          const status = response.statusCode
          if (status >= 300 && status < 400) throw new ApiTransportError('API_REDIRECT')
          const headers = new Headers()
          for (const name of ['content-type', 'retry-after', 'request-id', 'x-request-id']) {
            if (response.headers[name]) headers.set(name, response.headers[name])
          }
          const empty = status === 204 || status === 205
          if (empty) response.destroy()
          resolve(new Response(empty ? null : responseStream(response, signal), { status, headers }))
        } catch (error) {
          response.destroy()
          reject(error)
        }
      })
      request.end(body)
    })
  } catch (error) {
    socket.destroy()
    throw failure(error, signal)
  }
}

// A separate, credential-free request. Never accept a caller's target, headers,
// body or direct transport, and keep GeoJS out of the model API allowlist.
export async function fetchProxyLocation(proxy, signal) {
  if (!proxy || typeof proxy.auth !== 'boolean') throw new ApiTransportError('PROXY_CONFIG')
  return send(
    new URL('https://get.geojs.io/v1/ip/geo.json'),
    { method: 'GET', headers: { Accept: 'application/json' }, signal },
    proxy,
  )
}

export async function apiFetch(url, options = {}, proxy = null, directFetch = fetch, provider) {
  const { target, init } = prepare(url, options, provider)
  if (proxy !== null) return send(target, init, proxy)
  try {
    const response = await directFetch(target.href, { ...init, redirect: 'error' })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {})
      throw new ApiTransportError('API_REDIRECT')
    }
    return response
  } catch (error) {
    throw failure(error, init.signal)
  }
}
