import { createHmac } from 'node:crypto'
import { request } from 'node:http'
import { Readable } from 'node:stream'
import { ConnectionError } from './errors.mjs'
import { apiAnswer } from './protocols.mjs'
import { modelDenied, rateLimited } from './answer-stream.mjs'
import { createNetworkActivity } from './network-activity.mjs'

const modelId = /^[a-z0-9][a-z0-9_.:/-]{0,127}(?:\[1m\])?$/i
const maxAge = 15 * 60_000
const refreshInterval = 30_000
const signIn = '/api/v1/auths/signin'
const signOut = '/api/v1/auths/signout'
class WebUIError extends ConnectionError {}

// Detect exact echoes on later list requests without retaining login inputs.
function fingerprint(token, value) {
  return createHmac('sha256', token).update(value).digest('hex')
}

// Node fetch adds Sec-Fetch-Mode. Open WebUI treats those requests as browser
// sessions (cookie only). Use the native HTTP client without redirects or cookies.
function nativeRequest(url, { method, headers, signal, body }) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers, signal, agent: false }, (res) => {
      resolve({ status: res.statusCode, body: Readable.toWeb(res) })
    })
    req.on('error', reject)
    req.end(body)
  })
}

async function readJson(body, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > limit) throw new WebUIError('Open WebUI 响应过大。')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new WebUIError('Open WebUI 响应格式无效，请检查本机服务。')
  }
}

export function createWebUI({
  activity = createNetworkActivity(),
  fetchImpl = nativeRequest,
  port = process.env.CONCENTUS_WEBUI_PORT || '3000',
} = {}) {
  if (!/^[1-9]\d{0,4}$/.test(String(port)) || Number(port) > 65535) {
    throw new WebUIError('CONCENTUS_WEBUI_PORT 必须是 1 到 65535 的端口号。')
  }
  const origin = 'http://127.0.0.1:' + Number(port)
  let session
  let pending

  async function call(path, { token, payload, signal, timeout = 15_000, limit = 64 * 1024 } = {}) {
    const deadline = AbortSignal.timeout(timeout)
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
    try {
      combined.throwIfAborted()
      const response = await fetchImpl(origin + path, {
        method: payload || path === signOut ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json',
          ...(payload && { 'Content-Type': 'application/json' }),
          ...(token && { Authorization: 'Bearer ' + token }),
        },
        body: payload ? JSON.stringify(payload) : undefined,
        redirect: 'error',
        signal: combined,
      })
      const { status, body } = response
      if (status < 200 || status >= 300 || path === signOut) {
        await body?.cancel()
        if (path === signOut) return
        if (status >= 300 && status < 400) throw new WebUIError('已拒绝 Open WebUI 的重定向。')
        if (path === signIn && status === 403)
          throw new WebUIError('登录被拒绝，请确认本机 Open WebUI 允许密码登录和 Bearer 会话。')
        if (path === signIn && [400, 401, 422].includes(status))
          throw new WebUIError('Open WebUI 登录失败，请检查邮箱和密码。')
        if (status === 401) {
          if (!combined.aborted && session?.token === token) forget()
          throw new WebUIError('Open WebUI 会话已失效，请重新登录。')
        }
        if (
          (status === 403 || status === 404) &&
          payload?.model &&
          !combined.aborted &&
          session?.token === token
        )
          session.denied.add(payload.model)
        throw Object.assign(new WebUIError('Open WebUI 请求失败，请检查本机服务和账号权限。'), { status })
      }
      const data = await readJson(body, limit)
      combined.throwIfAborted()
      return data
    } catch (error) {
      if (error instanceof WebUIError) throw error
      if (signal?.aborted) throw new WebUIError('Open WebUI 请求已取消。')
      if (deadline.aborted)
        throw Object.assign(new WebUIError('Open WebUI 请求超时。'), { code: 'ETIMEDOUT' })
      throw new WebUIError('无法连接本机 Open WebUI，请检查服务和端口。')
    }
  }

  function forget() {
    if (!session) return
    clearTimeout(session.timer)
    session.controller.abort()
    const token = session.token
    session = undefined
    return token
  }

  async function revoke(token, manual = false) {
    // Forgetting a local session must also work when the server has stopped.
    if (token)
      await activity
        .run('logout', 'openwebui', 'device', manual ? 'manual' : 'background', () =>
          call(signOut, { token, timeout: 3000 }),
        )
        .catch(() => {})
  }

  async function disconnect(manual = true) {
    pending?.abort()
    pending = undefined
    await revoke(forget(), manual)
  }

  function current() {
    if (session && session.until <= Date.now()) void revoke(forget())
    return session
  }

  function info() {
    const active = current()
    return {
      id: 'openwebui',
      name: 'Open WebUI',
      status: active ? 'ready' : 'login',
      detail: active
        ? '已连接本机 Open WebUI，短期会话到期后需重新登录。'
        : '使用本机 Open WebUI 的邮箱和密码登录。',
      models: active ? [...active.models] : [],
      verifiedModels:
        active && !active.discoveryError ? active.models.filter((id) => !active.denied.has(id)) : [],
      ...(active?.denied.size && { deniedModels: [...active.denied] }),
      ...(active?.discoveryError && { discoveryError: active.discoveryError }),
      origin,
      expiresAt: active?.until,
    }
  }

  function activate(token, models, until, blocked) {
    if (until <= Date.now()) throw new WebUIError('Open WebUI 会话已过期，请重新登录。')
    const timer = setTimeout(() => void revoke(forget()), until - Date.now()).unref()
    session = {
      token,
      models,
      until,
      timer,
      blocked,
      controller: new AbortController(),
      denied: new Set(),
      lastCheck: Date.now(),
    }
  }

  async function listModels(token, blocked, signal, manual = true) {
    const result = await activity.run('list', 'openwebui', 'device', manual ? 'manual' : 'background', () =>
      call('/api/models', { token, signal, limit: 4 * 1024 * 1024 }),
    )
    if (result?.error || !Array.isArray(result?.data)) throw new WebUIError('Open WebUI 模型列表格式无效。')
    const models = new Set()
    for (const item of result.data) {
      const id = item?.id
      if (
        typeof id === 'string' &&
        modelId.test(id) &&
        !id.includes(token) &&
        !blocked.has(fingerprint(token, id)) &&
        item.is_active !== false &&
        item.info?.is_active !== false
      )
        models.add(id)
    }
    return [...models]
  }

  async function refreshModels(force = false, manual = false) {
    const active = current()
    if (!active) return
    if (active.refreshing) return active.refreshing
    if (!force && Date.now() - active.lastCheck < refreshInterval) return
    active.lastCheck = Date.now()
    active.refreshing = listModels(active.token, active.blocked, active.controller.signal, manual)
      .then((models) => {
        if (current() !== active) return
        active.models = models
        delete active.discoveryError
      })
      .catch(() => {
        if (current() === active)
          active.discoveryError = '无法刷新 Open WebUI 模型列表，请检查服务和账号权限。'
      })
      .finally(() => {
        delete active.refreshing
      })
    return active.refreshing
  }

  async function connect(credentials) {
    const { email, password } = credentials ?? {}
    if (
      typeof email !== 'string' ||
      !email.trim() ||
      email.length > 320 ||
      typeof password !== 'string' ||
      !password ||
      password.length > 4096 ||
      Object.keys(credentials).some((key) => !['email', 'password'].includes(key))
    ) {
      throw new WebUIError('请仅填写 Open WebUI 邮箱和密码。')
    }
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    const { signal } = controller
    let token
    try {
      await revoke(forget(), true)
      if (signal.aborted) throw new WebUIError('Open WebUI 登录已取消。')
      const login = await activity.run('login', 'openwebui', 'device', 'manual', () =>
        call(signIn, { payload: { email: email.trim(), password }, signal }),
      )
      if (login?.mfa_required || login?.challenge || login?.challenge_id || login?.two_factor_required)
        throw new WebUIError('此账号需要双因素认证，暂不支持直接登录。')
      if (typeof login?.token !== 'string' || !/^[A-Za-z0-9._~+/=-]+$/.test(login.token))
        throw new WebUIError(
          'Open WebUI 未返回有效的会话令牌，请确认已允许 Bearer 会话。暂不支持双因素认证。',
        )
      token = login.token
      const until = Math.min(
        Date.now() + maxAge,
        login.expires_at == null ? Infinity : Number(login.expires_at) * 1000,
      )
      if (!Number.isFinite(until) || until <= Date.now())
        throw new WebUIError('Open WebUI 会话已过期，请重新登录。')
      const blocked = new Set(
        [password, login.refresh_token]
          .filter((value) => typeof value === 'string' && modelId.test(value))
          .map((value) => fingerprint(token, value)),
      )
      const models = await listModels(token, blocked, signal)
      if (!models.length) throw new WebUIError('没有可用模型，请先在 Open WebUI 配置模型并检查账号权限。')
      if (signal.aborted) throw new WebUIError('Open WebUI 登录已取消。')
      activate(token, models, until, blocked)
    } catch (error) {
      await revoke(token, true)
      if (error instanceof WebUIError) throw error
      throw new WebUIError('Open WebUI 登录失败，请检查本机服务。')
    } finally {
      if (pending === controller) pending = undefined
    }
  }

  async function invoke({ model, prompt, signal, tokenLimit, onUsage }) {
    const active = current()
    if (!active) throw new WebUIError('请先登录本机 Open WebUI。')
    if (!active.models.includes(model)) throw new WebUIError('请选择 Open WebUI 列表中的可用模型。')
    const data = await call('/api/chat/completions', {
      token: active.token,
      payload: {
        model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        ...(tokenLimit && { max_tokens: tokenLimit }),
      },
      signal: signal ? AbortSignal.any([signal, active.controller.signal]) : active.controller.signal,
      timeout: 300_000,
      limit: 1024 * 1024,
    })
    if (modelDenied(data) && !rateLimited(data)) active.denied.add(model)
    const answer = apiAnswer('openwebui', data, active.token, tokenLimit, onUsage)
    if (!tokenLimit || answer.text.trim()) active.denied.delete(model)
    return answer
  }

  return { info, connect, disconnect, invoke, refreshModels, canRefresh: () => !!session && session.until > Date.now() }
}
