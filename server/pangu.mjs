import { ConnectionError } from './errors.mjs'
import { apiAnswer } from './protocols.mjs'
import { modelDenied, rateLimited } from './answer-stream.mjs'
import { createNetworkActivity } from './network-activity.mjs'

const region = 'cn-southwest-2'
const iam = 'https://iam.cn-southwest-2.myhuaweicloud.com/v3/auth/tokens'
const studio = 'https://mastudio.cn-southwest-2.myhuaweicloud.com/v1/'
const maxAge = 15 * 60_000
const maxBytes = 1024 * 1024
const deployment = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const fields = ['domain', 'username', 'password', 'model']
class PanguError extends ConnectionError {}

async function readJson(body) {
  const chunks = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > maxBytes) throw new PanguError('华为云响应过大，请缩短任务。')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new PanguError('华为云响应格式无效。')
  }
}

export function createPangu({ fetchImpl = globalThis.fetch, activity = createNetworkActivity() } = {}) {
  let session
  let pending

  function forget() {
    if (!session) return
    clearTimeout(session.timer)
    session.controller.abort()
    session = undefined
  }

  async function disconnect() {
    pending?.abort()
    pending = undefined
    forget()
  }

  function current() {
    if (session && session.until <= Date.now()) forget()
    return session
  }

  function info() {
    const active = current()
    return {
      id: 'pangu',
      name: '华为云盘古',
      status: active ? 'ready' : 'login',
      detail: active?.verified
        ? '本次会话已成功调用该部署。'
        : active
          ? 'IAM 已登录，调用时验证部署权限。'
          : '使用西南-贵阳一的专用 IAM 子用户和盘古部署 ID。',
      models: active ? [active.model] : [],
      verifiedModels: active?.verified ? [active.model] : [],
      ...(active?.denied && { deniedModels: [active.model] }),
      expiresAt: active?.until,
    }
  }

  async function post(url, payload, signal, active) {
    const login = url === iam
    const deadline = AbortSignal.timeout(login ? 15_000 : 300_000)
    const combined = AbortSignal.any([signal, deadline])
    try {
      combined.throwIfAborted()
      const send = () =>
        fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          signal: combined,
          headers: {
            'Content-Type': 'application/json',
            ...(active && { 'X-Auth-Token': active.token }),
          },
          body: JSON.stringify(payload),
        })
      const response = login
        ? await activity.run('login', 'pangu', 'independent', 'manual', send)
        : await send()
      const { status, headers, body } = response
      if (response.redirected || status !== (login ? 201 : 200)) {
        await body?.cancel()
        if (response.redirected || (status >= 300 && status < 400))
          throw new PanguError('已拒绝华为云重定向。')
        if (status === 429)
          throw Object.assign(new PanguError('华为云请求过于频繁，请稍后再试。'), { status })
        if (login)
          throw new PanguError('IAM 登录失败，请核对账号名、子用户名和密码。暂不支持需要 MFA 的 API 登录。')
        if (status === 401) {
          if (session === active) forget()
          throw new PanguError('华为云会话已失效，请重新登录。')
        }
        if (status === 403 || status === 404) {
          active.verified = false
          active.denied = true
        }
        throw Object.assign(new PanguError('盘古调用失败，请检查部署 ID、推理权限和任务长度。'), { status })
      }
      const data = await readJson(body)
      combined.throwIfAborted()
      return { data, token: login ? headers.get('X-Subject-Token') : undefined }
    } catch (error) {
      if (error instanceof PanguError) throw error
      if (signal.aborted) throw new PanguError('华为云请求已取消。')
      if (deadline.aborted)
        throw Object.assign(new PanguError('华为云请求超时，请稍后再试。'), { code: 'ETIMEDOUT' })
      throw new PanguError('无法连接华为云，请检查网络。')
    }
  }

  async function connect(credentials) {
    const { domain, username, password, model } = credentials ?? {}
    if (
      ![domain, username].every((v) => typeof v === 'string' && v.trim() && v.length <= 128) ||
      domain.trim().toLowerCase() === username.trim().toLowerCase() ||
      typeof password !== 'string' ||
      !password.trim() ||
      password.length > 4096 ||
      Object.keys(credentials).some((key) => !fields.includes(key))
    ) {
      throw new PanguError('请使用专用的低权限 IAM 子用户，填写所属账号名、子用户名和密码。')
    }
    if (typeof model !== 'string' || !deployment.test(model) || model.includes(password.trim()))
      throw new PanguError('请填写盘古部署 ID，仅支持字母、数字、下划线和连字符，以字母或数字开头。')

    pending?.abort()
    forget()
    const controller = new AbortController()
    pending = controller
    try {
      const { data, token } = await post(
        iam,
        {
          auth: {
            identity: {
              methods: ['password'],
              password: { user: { name: username.trim(), password, domain: { name: domain.trim() } } },
            },
            scope: { project: { name: region } },
          },
        },
        controller.signal,
      )
      if (controller.signal.aborted) throw new PanguError('华为云登录已取消。')
      const { project, expires_at, user, mfa_required } = data?.token ?? {}
      if (data?.mfa_required || data?.challenge || mfa_required)
        throw new PanguError('暂不支持需要 MFA 的 API 登录。')
      if (
        data?.error ||
        typeof token !== 'string' ||
        !/^[a-zA-Z0-9._~+/=-]{1,32768}$/.test(token) ||
        model.includes(token) ||
        project?.name !== region ||
        typeof project.id !== 'string' ||
        !/^[a-f0-9]{32}$/i.test(project.id) ||
        (user?.id && user.id === user.domain?.id)
      ) {
        throw new PanguError('IAM 未返回有效的项目令牌，请检查子用户和西南-贵阳一的项目权限。')
      }
      const now = Date.now()
      const until = typeof expires_at === 'string' ? Math.min(now + maxAge, Date.parse(expires_at)) : NaN
      if (!Number.isFinite(until) || until <= now) throw new PanguError('华为云令牌已过期，请重新登录。')
      const timer = setTimeout(forget, until - now).unref()
      session = { token, projectId: project.id, model, until, timer, controller: new AbortController() }
    } finally {
      if (pending === controller) pending = undefined
    }
  }

  async function invoke({ model, prompt, signal, tokenLimit, onUsage }) {
    const active = current()
    if (!active) throw new PanguError('请先登录华为云盘古。')
    if (model !== active.model) throw new PanguError('请选择当前会话绑定的盘古部署 ID。')
    if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > maxBytes)
      throw new PanguError('盘古任务不能为空或超过 1 MiB。')
    const url = studio + active.projectId + '/deployments/' + active.model + '/chat/completions'
    const { data } = await post(
      url,
      {
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        ...(tokenLimit && { max_tokens: tokenLimit }),
      },
      signal ? AbortSignal.any([signal, active.controller.signal]) : active.controller.signal,
      active,
    )
    if (data?.error || data?.error_code) {
      if (rateLimited(data))
        throw Object.assign(new PanguError('华为云请求过于频繁，请稍后再试。'), { status: 429 })
      if (modelDenied(data)) {
        active.verified = false
        active.denied = true
      }
      throw new PanguError('盘古未返回有效文本，请检查模型和任务内容。')
    }
    const answer = apiAnswer('pangu', data, active.token, tokenLimit, onUsage)
    if (current() === active && (!tokenLimit || answer.text.trim())) {
      active.verified = true
      active.denied = false
    }
    return answer
  }

  return { info, connect, disconnect, invoke }
}
