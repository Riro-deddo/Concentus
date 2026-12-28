import { translator } from '../shared/language.mjs'
import { sensitiveText } from '../shared/privacy-review.mjs'
import { cipher, recordId, records, scope } from './device.mjs'

const router = 'https://openrouter.ai/api/v1'
const MiB = 1024 * 1024
// Keep only living connections here. Never put raw credentials in React state,
// model records, URL parameters, errors, browser storage, or exported settings.
const active = new Map()
const verified = new WeakMap()
export function containsConnectionKey(text) {
  for (const value of active.values()) if (text.includes(value)) return true
  return false
}
class PublicError extends Error {}
class Unauthorized extends PublicError {}
// Only a provider's 401 indicates rejected credentials. A single forbidden
// model (403), exhausted credit or a network failure must not erase consent.
export function isUnauthorized(error) {
  return error instanceof Unauthorized
}
const malformed = (t) =>
  new PublicError(
    t('服务返回了无效或不完整的内容。', 'The service returned an invalid or incomplete response.'),
  )
const stopped = (t) => new DOMException(t('请求已取消。', 'Request cancelled.'), 'AbortError')
function ensure(signal, t) {
  if (signal?.aborted) throw stopped(t)
}

function local(url) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
}

// Accept the actual OpenAI-compatible root (including /v1 when required).
// Plain HTTP is reserved for a loopback development server. The request target
// and bearer token remain bound to this single, immutable connection.
export function validateBaseURL(value, lang) {
  const t = translator(lang)
  const reject = () =>
    new PublicError(
      t(
        '请输入个人网关的 HTTPS 地址，不含账号、密钥、查询参数或片段。',
        'Enter an HTTPS personal gateway URL without credentials, queries or fragments.',
      ),
    )
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    !/^https?:\/\/[^/]/i.test(value) ||
    /[\s\\?#@%]|\/\.{1,2}(?:\/|$)/.test(value) ||
    sensitiveText(value, containsConnectionKey)
  )
    throw reject()
  let url
  try {
    url = new URL(value)
  } catch {
    throw reject()
  }
  if (
    (url.protocol !== 'https:' && !local(url)) ||
    url.username ||
    url.password ||
    !/^\/[a-z0-9._/-]*$/i.test(url.pathname)
  )
    throw reject()
  if (
    /(^|\.)(openrouter\.ai|openai\.com|anthropic\.com|generativelanguage\.googleapis\.com)\.?$/i.test(
      url.hostname,
    )
  )
    throw new PublicError(
      t(
        '请使用 OpenRouter 入口或个人网关，官网密钥应留在服务端。',
        'Use the OpenRouter option or a personal gateway. Keep provider keys on the server.',
      ),
    )
  return url.href.replace(/\/+$/, '')
}

// Only dedicated gateway credentials are eligible. OpenRouter's browser PKCE
// keys, known vendor key formats and plain HTTP connections stay transient.
export function canRemember(baseURL, key) {
  if (
    typeof key !== 'string' ||
    !/^[A-Za-z0-9_-]{32,256}$/.test(key) ||
    /^(?:sk-|AIza|gh[pousr]_|github_pat_|hf_)/i.test(key)
  )
    return false
  try {
    const url = new URL(validateBaseURL(baseURL))
    return (
      url.protocol === 'https:' &&
      !url.href.includes(key) &&
      !/(^|\.)(deepseek\.com|moonshot\.(cn|ai)|kimi\.com|doubao\.com|volces\.com|volcengine\.com)\.?$/i.test(
        url.hostname,
      )
    )
  } catch {
    return false
  }
}

// Only the original live, immutable connection can access its credential.
// Neither a copied id nor a user-provided encryption key or callback suffices.
export async function persistConnection(connection) {
  const signal = verified.get(connection)
  if (!signal || signal.aborted) throw Error('unavailable')
  const { id, baseURL, label } = connection
  const token = active.get(id)
  if (!canRemember(baseURL, token)) throw Error('unsupported')
  const name = scope()
  const record = {
    id: await recordId(name, baseURL),
    savedAt: Date.now(),
    iv: crypto.getRandomValues(new Uint8Array(12)),
    deviceKey: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]),
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ baseURL, label, token }))
  try {
    record.data = await crypto.subtle.encrypt(cipher(name, record), record.deviceKey, bytes)
  } finally {
    bytes.fill(0)
  }
  if (name !== scope() || !verified.has(connection)) throw Error('unavailable')
  await records(name, 'create', (store) => store.put(record), signal)
}

function httpError(status, t) {
  if (status === 401)
    return new Unauthorized(
      t('授权无效或已过期，请重新连接。', 'Authorization is invalid or expired. Please reconnect.'),
    )
  if (status === 403)
    return new PublicError(
      t('未获授权，请检查连接和模型权限。', 'Access denied. Check your connection and model permissions.'),
    )
  if (status === 402)
    return new PublicError(
      t('额度不足，请在服务商处核对余额。', 'Insufficient credits. Check the balance with your provider.'),
    )
  if (status === 429)
    return new PublicError(t('触发服务商限流，请稍后再试。', 'Rate limit reached. Try again later.'))
  return new PublicError(
    t('服务拒绝了请求，请核对地址、模型及预算。', 'Request rejected. Check the endpoint, model and budget.'),
  )
}

// Keep browser-controlled request headers to a minimum. A denied request
// must never be redirected, retried, or forwarded to a different connection.
async function request(url, { key, body, signal, t, chat }) {
  const timer = AbortSignal.timeout(chat ? 300000 : 20000)
  const lifetime = signal ? AbortSignal.any([signal, timer]) : timer
  let stream
  try {
    ensure(lifetime, t)
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: {
        ...(key && { Authorization: 'Bearer ' + key }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: lifetime,
    })
    stream = response.body
    if (!response.ok) throw httpError(response.status, t)
    const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    const sse = chat && mime === 'text/event-stream'
    if (!stream || response.redirected || (!sse && mime !== 'application/json' && !mime.endsWith('+json')))
      throw malformed(t)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const limit = chat ? 8 * MiB : body ? 64 * 1024 : 12 * MiB
    let size = 0
    let text = ''
    const reader = stream.getReader()
    const stop = () => void reader.cancel().catch(() => {})
    lifetime.addEventListener('abort', stop, { once: true })
    try {
      while (true) {
        ensure(lifetime, t)
        const { value, done } = await reader.read()
        ensure(lifetime, t)
        size += value?.byteLength ?? 0
        if (size > limit) throw malformed(t)
        const part = decoder.decode(value, { stream: !done })
        if (sse) {
          if (chat.push(part, done)) return chat.finish()
        } else text += part
        if (done) break
      }
      if (sse) throw malformed(t)
      const data = JSON.parse(text)
      if (data?.error) throw malformed(t)
      if (!chat) return data
      chat.receive(data, false)
      return chat.finish()
    } finally {
      lifetime.removeEventListener('abort', stop)
      reader.releaseLock()
    }
  } catch (error) {
    if (signal?.aborted) throw stopped(t)
    if (timer.aborted)
      throw new PublicError(
        t(
          '请求超时，请先到服务商核对调用记录。',
          'Request timed out. Check the provider activity before trying again.',
        ),
      )
    if (error instanceof PublicError) throw error
    if (error instanceof SyntaxError) throw malformed(t)
    throw new PublicError(
      t(
        '无法连接，请检查网络、地址及跨域授权。',
        'Connection failed. Check the network, URL and browser cross-origin permissions.',
      ),
    )
  } finally {
    if (stream && !stream.locked) void stream.cancel().catch(() => {})
  }
}

function safeName(value, limit) {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    value.trim() === value &&
    !!value &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value) &&
    !sensitiveText(value, containsConnectionKey)
  )
}
function price(value, factor = 1) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value)))
    return
  const amount = Number(value) * factor
  if (Number.isFinite(amount) && amount >= 0) return amount
}
function modelsFrom(data, t) {
  if (!Array.isArray(data) || data.length > 10000) throw malformed(t)
  const models = new Map()
  for (const row of data) {
    const id = row?.id
    const arch = row?.architecture
    if (!safeName(id, 256) || models.has(id) || /\s/.test(id)) continue
    if (
      [arch?.input_modalities, arch?.output_modalities].some((m) => Array.isArray(m) && !m.includes('text'))
    )
      continue
    const model = { id, name: safeName(row.name, 256) ? row.name : id }
    const context = row.context_length ?? row.context
    if (Number.isSafeInteger(context) && context > 0) model.context = context
    const input = price(row.pricing?.prompt, 1e6) ?? price(row.inputPrice)
    const output = price(row.pricing?.completion, 1e6) ?? price(row.outputPrice)
    if (input !== undefined) model.inputPrice = input
    if (output !== undefined) model.outputPrice = output
    models.set(id, Object.freeze(model))
  }
  if (!models.size)
    throw new PublicError(
      t('未找到可用的文本模型，请检查模型列表。', 'No text models found. Check the model list.'),
    )
  return Object.freeze([...models.values()])
}
// Withhold a suffix that might begin a key. Even an echoed token split
// across SSE frames must not be passed on to the UI or the next model.
function heldSuffix(text) {
  let held = 0
  for (const key of active.values()) {
    let start = text.indexOf(key[0], Math.max(0, text.length - key.length + 1))
    while (start >= 0 && start < text.length - held) {
      if (key.startsWith(text.slice(start))) {
        held = text.length - start
        break
      }
      start = text.indexOf(key[0], start + 1)
    }
  }
  return held
}

function completion(t, signal, onDelta) {
  const answer = { text: '' }
  let line = '',
    data = '',
    pending = '',
    ended = false
  function send(fragment, final = false) {
    ensure(signal, t)
    if (typeof fragment !== 'string' || fragment.includes('\0') || answer.text.length + fragment.length > MiB)
      throw malformed(t)
    pending += fragment
    if (containsConnectionKey(pending)) throw malformed(t)
    const boundary = pending.length - (final ? 0 : heldSuffix(pending))
    answer.text += fragment
    if (boundary) onDelta?.(pending.slice(0, boundary))
    pending = pending.slice(boundary)
    ensure(signal, t)
  }
  function receive(row, sse) {
    if (!row || row.error) throw malformed(t)
    const usage = row.usage
    if (usage) {
      for (const [field, value] of [
        ['inputTokens', usage.prompt_tokens],
        ['outputTokens', usage.completion_tokens],
      ]) {
        if (Number.isSafeInteger(value) && value >= 0) answer[field] = value
      }
      const cost = price(usage.cost)
      if (cost !== undefined) answer.cost = cost
    }
    const choice = row.choices?.[0]
    if (!choice) {
      if (sse && usage) return
      throw malformed(t)
    }
    if (choice.error || (choice.index !== undefined && choice.index !== 0)) throw malformed(t)
    const reason = choice.finish_reason
    if (reason != null) {
      if (reason === 'length' || reason === 'max_tokens') answer.limited = true
      else if (reason !== 'stop') throw malformed(t)
    }
    const content = sse ? choice.delta?.content : choice.message?.content
    if (content != null) {
      if (ended && content) throw malformed(t)
      send(content)
    }
    if (reason != null) ended = true
  }
  function consume(frame) {
    if (frame.startsWith('data:')) data += frame.slice(5).trimStart() + '\n'
    if (frame || !data) return false
    const content = data.trim()
    data = ''
    if (content === '[DONE]') return true
    if (content) receive(JSON.parse(content), true)
    return false
  }
  return {
    receive,
    push(piece, done) {
      const rows = (line + piece).split('\n')
      line = rows.pop()
      for (const row of rows) if (consume(row.replace(/\r$/, ''))) return true
      // A provider may omit the final newline but never the terminal marker.
      return done && (consume(line.replace(/\r$/, '')) || consume(''))
    },
    finish() {
      if (!answer.text.trim() || sensitiveText(answer.text, containsConnectionKey)) throw malformed(t)
      send('', true)
      return answer
    },
  }
}

export function createConnection({ kind, key, lang, baseURL, label, models }) {
  const t = translator(lang)
  const openrouter = kind === 'openrouter'
  const root = openrouter ? router : validateBaseURL(baseURL, lang)
  if ((!openrouter && kind !== 'gateway') || typeof key !== 'string' || !/^[!-~]{8,4096}$/.test(key))
    throw new PublicError(t('请输入有效的连接密钥。', 'Enter a valid connection key.'))
  if (
    openrouter
      ? !key.startsWith('sk-or-')
      : /^(?:sk-(?:or-|proj-|ant-)|AIza|gh[pousr]_|github_pat_|hf_)/i.test(key)
  )
    throw new PublicError(t('请为此服务使用专属密钥。', 'Use a key specific to this service.'))
  const display = label?.trim() || (openrouter ? 'OpenRouter' : new URL(root).host)
  if (!safeName(display, 80) || display.includes(key) || root.includes(key))
    throw new PublicError(
      t('检查连接名称和地址，移除敏感内容。', 'Check the connection name and URL for sensitive details.'),
    )
  const id = crypto.randomUUID()
  const controller = new AbortController()
  active.set(id, key)
  let catalog = Object.freeze([])
  const manual = !openrouter && !!models?.length
  try {
    if (manual) {
      if (!Array.isArray(models)) throw malformed(t)
      catalog = modelsFrom(
        models.map((id) => ({ id })),
        t,
      )
      if (catalog.length !== models.length) throw malformed(t)
    }
  } catch (error) {
    active.delete(id)
    throw error
  }
  function link(signal) {
    const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    ensure(lifetime, t)
    return lifetime
  }
  async function authorized(url, options) {
    try {
      return await request(url, options)
    } catch (error) {
      if (isUnauthorized(error)) verified.delete(connection)
      throw error
    }
  }
  let revision = 0
  const connection = Object.freeze({
    id,
    kind,
    manual,
    label: display,
    baseURL: root,
    get models() {
      return catalog
    },
    toJSON() {
      return { id, kind }
    },
    async refresh(signal) {
      const lifetime = link(signal)
      if (manual) return catalog
      const ticket = ++revision
      // Apply account routing, privacy and access rules before exposing candidates.
      const result = await authorized(root + (openrouter ? '/models/user' : '/models'), {
        key,
        signal: lifetime,
        t,
      })
      ensure(lifetime, t)
      if (ticket === revision) {
        catalog = modelsFrom(result?.data, t)
        if (!openrouter) verified.set(connection, controller.signal)
      }
      return catalog
    },
    async chat({ model, prompt, maxTokens, signal, onDelta }) {
      const lifetime = link(signal)
      if (
        !catalog.some((item) => item.id === model) ||
        typeof prompt !== 'string' ||
        !prompt.trim() ||
        prompt.length > MiB ||
        prompt.includes('\0') ||
        sensitiveText(prompt, containsConnectionKey) ||
        containsConnectionKey(model) ||
        !Number.isSafeInteger(maxTokens) ||
        maxTokens < 1 ||
        maxTokens > 131072
      )
        throw new PublicError(
          t(
            '请核对模型、预算和任务，移除敏感凭据。',
            'Check the selected model, budget and prompt. Remove any credentials.',
          ),
        )
      const body = {
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokens,
        stream: true,
      }
      if (!openrouter) body.stream_options = { include_usage: true }
      const answer = await authorized(root + '/chat/completions', {
        key,
        body,
        signal: lifetime,
        t,
        chat: completion(t, lifetime, onDelta),
      })
      ensure(lifetime, t)
      return answer
    },
    dispose() {
      controller.abort()
      verified.delete(connection)
      active.delete(id)
      key = ''
      catalog = Object.freeze([])
    },
  })
  return connection
}

// OpenRouter's OAuth PKCE flow, https://openrouter.ai/docs/guides/overview/auth/oauth.
// The page initiating the login retains the verifier in memory. A disowned
// popup returns only the one-use code via a state-specific same-origin channel.
// No account session or key is copied between tabs. Denied or stale callbacks
// cannot start a new connection by loading a link.
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}
const token = () => base64url(crypto.getRandomValues(new Uint8Array(32)))
const responseChannel = (state) => new BroadcastChannel('concentus:openrouter:v1:' + state)
const authFailure = (t) =>
  new PublicError(
    t(
      '授权已取消或过期，请回到原页面重试。',
      'Authorization cancelled or expired. Retry from the original tab.',
    ),
  )
function callbackPath() {
  const url = new URL(window.location.href)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local(url))) throw Error()
  return url.origin + url.pathname
}
function waitForCode(auth, state, popup, signal, t) {
  const lifetime = AbortSignal.timeout(300000)
  const deadline = signal ? AbortSignal.any([signal, lifetime]) : lifetime
  return new Promise((resolve, reject) => {
    const channel = responseChannel(state)
    const close = () => {
      deadline.removeEventListener('abort', cancel)
      channel.close()
    }
    const cancel = () => {
      close()
      reject(signal?.aborted ? stopped(t) : authFailure(t))
    }
    if (deadline.aborted) return cancel()
    deadline.addEventListener('abort', cancel, { once: true })
    channel.onmessage = (event) => {
      const data = event.data
      if (data?.state !== state || data?.callback !== auth.searchParams.get('callback_url')) return
      if (deadline.aborted || typeof data.code !== 'string' || !/^[!-~]{1,4096}$/.test(data.code))
        return cancel()
      channel.postMessage({ received: state })
      close()
      resolve(data.code)
    }
    try {
      popup.location.replace(auth.href)
    } catch {
      cancel()
    }
  })
}

export async function beginOpenRouterLogin(lang, signal) {
  const t = translator(lang)
  let popup
  try {
    ensure(signal, t)
    const callback = callbackPath()
    // Open synchronously within the user's click, before the first await.
    popup = window.open('about:blank', '_blank', 'popup,width=600,height=760')
    if (!popup)
      throw new PublicError(t('请允许此页面打开授权窗口。', 'Allow popups for this site to sign in.'))
    popup.opener = null
    const state = token()
    const verifier = token()
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    const auth = new URL('https://openrouter.ai/auth')
    auth.search = new URLSearchParams({
      callback_url: callback,
      state,
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: 'S256',
      key_label: 'Concentus Web',
      expiration: '1-hour',
      limit: '1',
    }).toString()
    const code = await waitForCode(auth, state, popup, signal, t)
    ensure(signal, t)
    const result = await request(router + '/auth/keys', {
      body: { code, code_verifier: verifier, code_challenge_method: 'S256' },
      signal,
      t,
    })
    ensure(signal, t)
    return createConnection({ kind: 'openrouter', key: result?.key, lang })
  } catch (error) {
    try {
      popup?.close()
    } catch {}
    if (signal?.aborted) throw stopped(t)
    if (error instanceof PublicError) throw error
    throw authFailure(t)
  }
}

export async function consumeOpenRouterLogin(lang) {
  const t = translator(lang)
  try {
    const query = new URL(window.location.href).searchParams
    if (!query.has('code') && !query.has('error') && !query.has('state')) return
    const callback = callbackPath()
    window.history.replaceState(null, '', callback)
    const state = query.get('state')
    const code = query.get('code')
    if (
      query.getAll('state').length !== 1 ||
      !/^[A-Za-z0-9_-]{43}$/.test(state) ||
      query.getAll('code').length !== 1 ||
      !/^[!-~]{1,4096}$/.test(code) ||
      query.has('error')
    )
      throw authFailure(t)
    const channel = responseChannel(state)
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(authFailure(t)), 4000)
        channel.onmessage = (event) => {
          if (event.data?.received !== state) return
          clearTimeout(timeout)
          resolve()
        }
        channel.postMessage({ callback, state, code })
      })
    } finally {
      channel.close()
    }
    window.close()
    return true
  } catch {
    throw authFailure(t)
  }
}
