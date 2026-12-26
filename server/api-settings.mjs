import { randomUUID } from 'node:crypto'
import { networkProfile } from './network-profile.mjs'
import { isIP } from 'node:net'
import { translateSystem } from '../shared/language.mjs'
import { ConnectionError } from './errors.mjs'
import { containsPassword } from './api-privacy.mjs'
import { lookupLocation } from './ip-location.mjs'

const errors = {
  invalid: '模型 API 设置无效。',
  sensitive: '已在本机拦截，未发送此请求。请移除正文、附件或上下文中的密钥、密码或其他凭据。',
  directTest: '请先保存关闭代理的设置，再测试当前网络。',
  locationProxy: '请先启用并保存自定义代理，再查询出口 IP。',
  locationBusy: '出口 IP 查询正在进行，请稍候。',
  locationTimeout: '出口 IP 查询超时，请稍后手动重试。',
  locationInvalid: '出口 IP 查询服务返回了无效的数据。',
  locationUnavailable: '出口 IP 查询服务暂时不可用。',
  locationLimit: '出口 IP 查询过于频繁，请稍后手动重试。',
  locationCert: '无法验证出口 IP 查询服务的证书。',
  locationRedirect: '出口 IP 查询服务返回了重定向，已停止请求。',
  locationConnect: '无法连接到已保存的代理，已停止出口 IP 查询。',
  host: '请只填写代理主机名或 IP 地址。',
  port: '端口必须是 1 至 65535 的整数。',
  auth: '只有 HTTPS 代理可以使用身份验证。',
  credentials: '请为当前 HTTPS 代理重新输入独立的用户名和密码。',
  missing: '请先配置 API Key。',
  stale: '模型 API 连接已变化，请刷新后重新确认。',
  external: '其他服务更改了网络设置。请重新读取并核对后保存。',
  reviewing: '请核对并保存已重新读取的网络设置。',
  busy: '任务正在运行，请先暂停此 API 再修改设置。已发出的请求可能产生费用。',
  paused: '模型 API 已暂停。请在高级设置中恢复后重新确认任务。',
  cooldown: '模型 API 仍在等待期内，请在高级设置查看剩余时间。',
  corrupt: '无法读取模型 API 网络设置。请修复设置或手动关闭代理。',
  proxy: '无法连接到你配置的代理。任务已保留，请检查设置或关闭代理后重新发送。',
  proxyAuth: '代理认证失败，请核对代理用户名和密码。',
  proxyCert: '无法验证代理证书，任务未提交。',
  targetCert: '无法验证模型 API 证书，任务未提交。',
  redirect: '模型 API 返回了重定向，已停止请求。',
  network: '无法连接到模型 API。请先核对请求状态，再决定是否重试。',
  api401: 'API Key 验证失败，已移除本机密钥。',
  api402: '请核对 API 账单和账户额度，再手动恢复连接。',
  api403: '模型 API 拒绝了请求。请核对权限，再手动恢复连接。',
  api429: '请求过于频繁，模型 API 已限流。等待期结束后请手动重试。',
  spending: '模型 API 费用达到上限，请核对预算后手动恢复连接。',
  query: '未能查询模型列表。',
  save: '无法保存模型 API 网络设置，原配置仍然生效。',
  offline: '离线模式下无法连接模型 API。',
  interrupted: '模型 API 请求已中断，可能已计费。请核对已收到的内容再重试。',
}
export function apiError(code, language) {
  const message =
    code === 'sensitive' && language === 'en'
      ? 'Blocked locally. This request was not sent. Remove credentials from the task, attachments or context.'
      : translateSystem(errors[code] ?? errors.invalid, language)
  return Object.assign(new ConnectionError(message), {
    code,
    ...(/^api\d{3}$/.test(code) && { status: Number(code.slice(3)) }),
  })
}
const transportCodes = {
  API_TARGET: 'invalid',
  API_REDIRECT: 'redirect',
  PROXY_CONFIG: 'invalid',
  PROXY_AUTH: 'proxyAuth',
  PROXY_TLS: 'proxyCert',
  PROXY_UNAVAILABLE: 'proxy',
  API_TLS: 'targetCert',
  API_UNAVAILABLE: 'network',
  API_INTERRUPTED: 'interrupted',
}
export function transportError(error, proxy) {
  if (error instanceof ConnectionError && Object.hasOwn(errors, error.code)) return error
  return apiError(
    Object.hasOwn(transportCodes, error?.code) ? transportCodes[error.code] : proxy ? 'proxy' : 'network',
  )
}

const defaults = { enabled: false, type: 'http', host: '', port: 8080, auth: false, autoRefresh: false }
const keys = [...Object.keys(defaults), 'maxCalls', 'maxOutput']
const record = (value, fields) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((k) => fields.includes(k))
const check = (ok, code = 'invalid') => {
  if (!ok) throw apiError(code)
}
const integer = (v, end) => Number.isSafeInteger(v) && v > 0 && v <= end
function address(raw) {
  check(typeof raw === 'string' && raw.length <= 255, 'host')
  const host = raw.trim()
  if (host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6 && !host.includes('%'))
    return host.slice(1, -1).toLowerCase()
  if (isIP(host) && !host.includes('%')) return host.toLowerCase()
  check(
    host.length <= 253 &&
      !/^[0-9.]+$/.test(host) &&
      host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)),
    'host',
  )
  return host.toLowerCase()
}
function parse(input, saved, disk = false) {
  check(record(input, disk ? keys : [...keys, 'username', 'password']))
  check(typeof input.enabled === 'boolean' && typeof input.autoRefresh === 'boolean')
  const settings = { ...defaults, autoRefresh: input.autoRefresh }
  for (const [field, end] of [
    ['maxCalls', 10000],
    ['maxOutput', 65536],
  ]) {
    if (input[field] !== undefined) {
      check(integer(input[field], end))
      settings[field] = input[field]
    }
  }
  if (input.enabled || disk) {
    check(['http', 'https'].includes(input.type))
    check(integer(input.port, 65535), 'port')
    check(
      typeof input.auth === 'boolean' && (!input.auth || (input.enabled && input.type === 'https')),
      'auth',
    )
    const host = !input.enabled && input.host === '' ? '' : address(input.host)
    Object.assign(settings, {
      enabled: input.enabled,
      type: input.type,
      host,
      port: input.port,
      auth: input.auth,
    })
  } else {
    // A disabled form may have incomplete edits. Remember only the last saved address.
    Object.assign(settings, { type: saved.type, host: saved.host, port: saved.port })
  }
  return settings
}
function load(profile) {
  if (!profile.missing()) {
    try {
      const data = profile.read()
      check(
        record(data, ['version', 'settings', 'paused', 'retryAt', 'refusal']) &&
          data.version === 1 &&
          typeof data.paused === 'boolean',
      )
      check(data.retryAt === undefined || (Number.isSafeInteger(data.retryAt) && data.retryAt >= 0))
      check(
        data.refusal === undefined ||
          (data.paused && ['api402', 'api403', 'spending'].includes(data.refusal)),
      )
      return {
        settings: parse(data.settings, defaults, true),
        paused: data.paused,
        corrupt: false,
        retryAt: data.retryAt,
        refusal: data.refusal,
      }
    } catch {
      return { settings: defaults, paused: false, corrupt: true }
    }
  }
  return { settings: defaults, paused: false, corrupt: false }
}
function persist(profile, settings, paused, retryAt, refusal) {
  try {
    profile.write({ version: 1, settings, paused, refusal, ...(retryAt > Date.now() && { retryAt }) })
  } catch {
    throw apiError(profile.changed() ? 'external' : 'save')
  }
}
const sameRoute = (a, b) =>
  a.enabled === b.enabled &&
  (!a.enabled || (a.type === b.type && a.host === b.host && a.port === b.port && a.auth === b.auth))
function validSecret(input) {
  return (
    typeof input === 'string' && input.length > 0 && input.length <= 1024 && !/[\x00-\x1f\x7f]/.test(input)
  )
}
const includesKey = (key, ...fields) => !!key && fields.some((field) => field?.includes(key))

export function createApiSettings({
  file,
  offline,
  invalidate,
  key,
  containsApiKey,
  testTransport,
  locationTransport,
}) {
  let profile = networkProfile(file)
  let { settings, paused, corrupt, refusal, retryAt = 0 } = load(profile)
  let external = false,
    reviewing = false
  let revision = randomUUID(),
    credentials,
    pendingLocation
  let epoch = new AbortController()
  function revoke(kind) {
    revision = randomUUID()
    pendingLocation?.abort()
    const old = epoch
    if (kind === 'route') epoch = new AbortController()
    invalidate(kind)
    if (kind === 'route') old.abort(apiError('stale'))
  }
  function staleProfile() {
    if (!external && profile.changed()) {
      external = true
      revoke('route')
    }
    return external
  }
  // Hostnames and account labels are hints, never authentication secrets.
  // Ignore generic loopback names and short, frequently occurring usernames.
  function identifiers() {
    const host = settings.host
    const name = credentials?.username?.trim()
    return [
      host && host.length >= 6 && !['localhost', '127.0.0.1', '::1'].includes(host) ? host : '',
      name && name.length >= 8 && !/^(?:username|administrator|anonymous|password)$/i.test(name)
        ? name.toLowerCase()
        : '',
    ].filter(Boolean)
  }
  function reason() {
    if (offline) return 'offline'
    if (staleProfile()) return 'external'
    if (corrupt) return 'corrupt'
    if (reviewing) return 'reviewing'
    if (refusal) return refusal
    if (Date.now() < retryAt) return 'cooldown'
    if (paused) return 'paused'
    if (settings.auth && !credentials) return 'credentials'
  }
  function status() {
    // Checking the file can invalidate the in-memory revision.
    const blocked = reason()
    const { enabled, maxCalls, maxOutput, autoRefresh } = settings
    return {
      enabled,
      autoRefresh,
      maxCalls,
      maxOutput,
      paused,
      revision,
      retryAt: retryAt > Date.now() ? retryAt : 0,
      reason: blocked,
    }
  }
  function snapshot() {
    return { ...settings, ...status(), corrupt, hasCredentials: !!credentials }
  }
  function limits(language) {
    const blocked = reason()
    if (blocked) throw apiError(blocked, language)
    return { calls: settings.maxCalls, outputTokens: settings.maxOutput }
  }
  function proxyFor(next, input) {
    if (!next.enabled) return null
    const { type, host, port, auth } = next
    const proxy = { type, host, port, auth }
    if (auth) {
      let { username, password } = input
      if (!username && !password && sameRoute(settings, next) && credentials)
        ({ username, password } = credentials)
      check(
        validSecret(username) && !!username.trim() && !username.includes(':') && validSecret(password),
        'credentials',
      )
      check(!containsApiKey(username) && !containsApiKey(password), 'credentials')
      Object.assign(proxy, { username, password })
    }
    check(!containsApiKey(host, true), 'host')
    return proxy
  }
  function begin(signal) {
    limits()
    return {
      proxy: proxyFor(settings, {}),
      signal: signal ? AbortSignal.any([signal, epoch.signal]) : epoch.signal,
    }
  }
  function refuse(code, wait) {
    if (code === 'api429') {
      const raw = wait?.trim()
      const seconds = raw && /^\d+(?:\.\d+)?$/.test(raw)
      const until = seconds ? Date.now() + Math.ceil(Number(raw) * 1000) : Date.parse(raw)
      retryAt = Math.max(
        retryAt,
        Number.isSafeInteger(until) && until >= Date.now() ? until : Date.now() + 60_000,
      )
    } else if (['api402', 'api403', 'spending'].includes(code)) {
      refusal = code
      paused = true
    }
    // Never persist a key, a raw response, or a request body. A read-only
    // profile must still honor the provider's refusal for this session.
    if (!corrupt && (paused || retryAt > Date.now())) {
      try {
        persist(profile, settings, paused, retryAt, refusal)
      } catch {
        /* Keep the in-memory block. */
      }
    }
    throw apiError(code)
  }
  async function action(body, busy, query, signal) {
    check(record(body, ['action', 'settings', 'revision']))
    const { action, settings: input } = body
    check(['save', 'test', 'clear', 'query', 'pause', 'resume', 'location', 'reload'].includes(action))
    if (action === 'reload') {
      check(!busy, 'busy')
      check(!input && staleProfile() && body.revision === revision, 'stale')
      profile = networkProfile(file)
      ;({ settings, paused, corrupt, refusal, retryAt = 0 } = load(profile))
      // If the file vanished, require an explicit repair or clear. Never
      // treat a missing proxy profile as consent to direct requests.
      corrupt ||= profile.missing()
      external = false
      reviewing = true
      credentials = undefined
      revoke('route')
      return
    }
    check(!staleProfile(), 'external')
    check(body.revision === revision, 'stale')
    if (action === 'location') {
      // Use only the saved route. No API key or live model session is needed.
      check(!Object.hasOwn(body, 'settings'))
      const route = begin(signal)
      check(route.proxy, 'locationProxy')
      check(!route.signal.aborted, 'stale')
      check(!pendingLocation, 'locationBusy')
      pendingLocation = new AbortController()
      const timeout = AbortSignal.timeout(12_000)
      const stop = AbortSignal.any([route.signal, pendingLocation.signal, timeout])
      try {
        const result = await lookupLocation(locationTransport, route.proxy, stop)
        check(!staleProfile() && body.revision === revision && !route.signal.aborted, 'stale')
        check(!timeout.aborted, 'locationTimeout')
        check(!result.error, result.error)
        return result
      } finally {
        pendingLocation = undefined
      }
    }
    if (action === 'query') {
      limits()
      check(key(), 'missing')
      await query()
      check(!staleProfile() && body.revision === revision, 'stale')
      return
    }
    if (action === 'test') {
      check(!reviewing, 'reviewing')
      check(!offline, 'offline')
      check(!corrupt || input?.enabled, 'corrupt')
      check(!settings.enabled || input?.enabled === true, 'directTest')
      const draft = parse(
        { ...input, autoRefresh: false, maxCalls: undefined, maxOutput: undefined },
        settings,
      )
      const proxy = proxyFor(draft, input)
      try {
        await testTransport(proxy, AbortSignal.any([AbortSignal.timeout(12_000), epoch.signal]))
      } catch (error) {
        throw transportError(error, proxy)
      }
      check(!staleProfile() && body.revision === revision, 'stale')
      return
    }
    if (action === 'pause' || action === 'resume') {
      const stop = action === 'pause'
      check(stop || !reviewing, 'reviewing')
      if (paused === stop) return
      check(!corrupt || stop, 'corrupt')
      if (!stop) {
        check(Date.now() >= retryAt, 'cooldown')
        persist(profile, settings, false)
        refusal = undefined
      }
      paused = stop
      revoke('route')
      // Even a disk failure must not prevent a user from stopping in-flight work.
      if (stop && !corrupt) persist(profile, settings, true, retryAt, refusal)
      return
    }
    check(!busy || paused, 'busy')
    check(!corrupt || action === 'clear' || input?.enabled, 'corrupt')
    const next = action === 'clear' ? { ...settings, ...defaults } : parse(input, settings)
    // Consent to background requests over a proxy never authorizes direct requests.
    if (settings.enabled && !next.enabled) next.autoRefresh = false
    const proxy = proxyFor(next, input)
    const nextAuth = proxy?.auth ? { username: proxy.username, password: proxy.password } : undefined
    const changed =
      corrupt ||
      reviewing ||
      !sameRoute(next, settings) ||
      nextAuth?.username !== credentials?.username ||
      nextAuth?.password !== credentials?.password
    const limitsChanged = settings.maxCalls !== next.maxCalls || settings.maxOutput !== next.maxOutput
    const discoveryChanged = settings.autoRefresh !== next.autoRefresh
    const erasedAddress = action === 'clear' && !!settings.host
    persist(profile, next, paused, retryAt, refusal)
    settings = next
    credentials = nextAuth
    corrupt = false
    reviewing = false
    if (changed || limitsChanged || discoveryChanged || erasedAddress) revoke(changed ? 'route' : 'policy')
  }
  return {
    staleProfile,
    limits,
    begin,
    action,
    status,
    snapshot,
    refuse,
    hasPrivateValues: () => !!credentials?.password || identifiers().length > 0,
    containsIdentity: (lowercase) => identifiers().some((value) => lowercase.includes(value)),
    containsSecret(text) {
      return containsPassword(text, credentials?.password)
    },
    conflictsWithKey(next) {
      return (
        includesKey(next, credentials?.username, credentials?.password) ||
        includesKey(next.toLowerCase(), settings.host)
      )
    },
    changeKey(next) {
      if (next !== key() || (!next && credentials)) {
        revoke('route')
        // A replacement key must not clear a provider's wait period.
        if (!next) credentials = undefined
      }
    },
    close() {
      credentials = undefined
      epoch.abort()
    },
  }
}
