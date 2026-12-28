// Install this module on your own server. Never import it into the Pages bundle.
const encoder = new TextEncoder()
const paths = new Map([
  ['/v1/models', 'GET'],
  ['/v1/chat/completions', 'POST'],
])
const providers = [
  { name: 'deepseek', base: 'https://api.deepseek.com', budget: 'max_tokens' },
  { name: 'doubao', base: 'https://ark.cn-beijing.volces.com/api/v3', budget: 'max_completion_tokens' },
  { name: 'kimi', base: 'https://api.moonshot.cn/v1', budget: 'max_completion_tokens' },
]
class Rejected extends Error {
  constructor(status) {
    super()
    this.status = status
  }
}
function requireThat(ok, status = 400) {
  if (!ok) throw new Rejected(status)
}
function limit(value, fallback, max) {
  if (value == null) return fallback
  requireThat(/^[1-9]\d*$/.test(value) && Number(value) <= max, 503)
  return Number(value)
}
function serverURL(value) {
  requireThat(
    typeof value === 'string' && /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9_./-]*)?$/i.test(value),
    503,
  )
  try {
    return new URL(value)
  } catch {
    throw new Rejected(503)
  }
}
function configuration(env) {
  const { ALLOWED_ORIGIN: origin, GATEWAY_TOKEN: token } = env
  requireThat(serverURL(origin).origin === origin, 503)
  requireThat(typeof token === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(token), 503)

  // Bind an exact public ID to one destination and key before accepting any requests.
  // Never derive destinations or strip prefixes based on browser-supplied strings.
  const routes = new Map()
  const secrets = [token]
  const publicValues = [origin]
  function add({ name, base, budget }, key, list) {
    const url = serverURL(base).href.replace(/\/+$/, '') + '/chat/completions'
    requireThat(
      typeof key === 'string' &&
        /^[!-~]{8,4096}$/.test(key) &&
        !secrets.some((secret) => key.includes(secret) || secret.includes(key)),
      503,
    )
    secrets.push(key)
    publicValues.push(base)
    requireThat(typeof list === 'string', 503)
    const models = list.split(',').map((id) => id.trim())
    requireThat(models.length <= 32, 503)
    const mixed = !name && routes.size > 0
    for (const model of models) {
      const id = name ? name + '/' + model : model
      requireThat(/^[a-z0-9][a-z0-9._:/-]{0,255}$/i.test(model) && id.length <= 256 && !routes.has(id), 503)
      if (name) requireThat(!model.includes('/'), 503)
      if (mixed) requireThat(!providers.some((p) => model.toLowerCase().startsWith(p.name + '/')), 503)
      publicValues.push(id)
      routes.set(id, { url, key, model, budget })
    }
  }
  for (const provider of providers) {
    const prefix = provider.name.toUpperCase()
    const key = env[prefix + '_API_KEY']
    const models = env[prefix + '_MODELS']
    if (key != null || models != null) add(provider, key, models)
  }
  const { UPSTREAM_BASE_URL: base, UPSTREAM_API_KEY: key, MODELS: models } = env
  if (base != null || key != null || models != null) {
    add({ base, budget: 'max_tokens' }, key, models)
  }
  requireThat(routes.size && !secrets.some((part) => publicValues.some((value) => value.includes(part))), 503)
  return {
    origin,
    routes,
    token,
    secrets,
    input: limit(env.MAX_INPUT_BYTES, 131072, 1048576),
    output: limit(env.MAX_OUTPUT_TOKENS, 4096, 32768),
  }
}

// Read the actual bytes as well as checking a declared Content-Length.
async function* chunks(source, max) {
  requireThat(source.body, 400)
  requireThat(Number(source.headers.get('Content-Length') || 0) <= max, 413)
  const reader = source.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      max -= value.byteLength
      requireThat(max >= 0, 413)
      yield decoder.decode(value, { stream: true })
    }
    yield decoder.decode()
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
function fields(obj, names) {
  return (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Object.keys(obj).length === names.length &&
    names.every((name) => Object.hasOwn(obj, name))
  )
}
async function message(request, config) {
  requireThat(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type')), 415)
  let raw = ''
  for await (const part of chunks(request, config.input)) raw += part
  const data = JSON.parse(raw)
  requireThat(fields(data, ['model', 'messages', 'max_tokens', 'stream', 'stream_options']))
  const { model, messages, max_tokens: cap, stream, stream_options: options } = data
  const route = config.routes.get(model)
  requireThat(
    route &&
      Number.isSafeInteger(cap) &&
      cap >= 1 &&
      cap <= config.output &&
      stream === true &&
      fields(options, ['include_usage']) &&
      options.include_usage === true,
  )
  requireThat(Array.isArray(messages) && messages.length === 1 && fields(messages[0], ['role', 'content']))
  const { role, content } = messages[0]
  requireThat(
    role === 'user' &&
      typeof content === 'string' &&
      content.trim() &&
      !content.includes('\0') &&
      !config.secrets.some((s) => content.includes(s)),
  )
  const body = JSON.stringify({
    model: route.model,
    messages: [{ role: 'user', content }],
    [route.budget]: cap,
    stream: true,
    stream_options: { include_usage: true },
  })
  return { route, body }
}

async function* events(response) {
  let line = '',
    data = ''
  for await (const chunk of chunks(response, 8 * 1024 * 1024)) {
    const rows = (line + chunk).split('\n')
    line = rows.pop()
    for (const row of rows) {
      if (row.startsWith('data:')) data += row.slice(5).trimStart() + '\n'
      if ((!row || row === '\r') && data) {
        yield data.trim()
        data = ''
      }
    }
    requireThat(line.length + data.length <= 512 * 1024)
  }
  if (line.startsWith('data:')) data += line.slice(5)
  if (data) yield data.trim()
}

const frame = (data) => encoder.encode('data: ' + JSON.stringify(data) + '\n\n')
const delta = (content, reason = null) =>
  frame({ choices: [{ index: 0, delta: { content }, finish_reason: reason }] })

// Do not forward upstream headers, diagnostics, tool calls, private reasoning,
// or a credential echoed in pieces across several text events.
function safeBoundary(text, secrets) {
  let cut = text.length
  for (const secret of secrets) {
    requireThat(!text.includes(secret))
    let start = text.indexOf(secret[0], Math.max(0, text.length - secret.length + 1))
    while (start >= 0 && start < cut) {
      if (secret.startsWith(text.slice(start))) {
        cut = start
        break
      }
      start = text.indexOf(secret[0], start + 1)
    }
  }
  return cut
}
async function* normalized(response, config, cleanup) {
  let pending = '',
    reason = null,
    remaining = 64000
  const usage = {}
  try {
    for await (const event of events(response)) {
      if (event === '[DONE]') {
        requireThat(reason && remaining < 64000)
        yield delta(pending, reason)
        if (Object.keys(usage).length) yield frame({ choices: [], usage })
        yield encoder.encode('data: [DONE]\n\n')
        return
      }
      const row = JSON.parse(event)
      requireThat(row && !row.error)
      if (row.usage) {
        for (const field of ['prompt_tokens', 'completion_tokens', 'cost']) {
          const value = row.usage[field]
          if (Number.isFinite(value) && value >= 0 && (field === 'cost' || Number.isSafeInteger(value)))
            usage[field] = value
        }
        if (!row.choices?.length) continue
      }
      const choice = row.choices?.[0]
      requireThat(!reason && choice && !choice.error && (choice.index == null || choice.index === 0))
      reason = choice.finish_reason ?? null
      requireThat([null, 'stop', 'length', 'max_tokens'].includes(reason))
      const text = choice.delta?.content ?? ''
      requireThat(typeof text === 'string' && !text.includes('\0') && text.length <= remaining)
      remaining -= text.length
      pending += text
      const cut = safeBoundary(pending, config.secrets)
      if (cut) yield delta(pending.slice(0, cut))
      pending = pending.slice(cut)
    }
    throw new Rejected(502)
  } catch {
    yield frame({ error: { message: 'Incomplete response' } })
  } finally {
    cleanup()
  }
}

async function complete(request, config, { route, body }, headers) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  request.signal?.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, 120000)
  const cleanup = () => {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', stop)
    stop()
  }
  try {
    requireThat(!request.signal?.aborted, 400)
    const response = await fetch(route.url, {
      method: 'POST',
      body,
      headers: {
        Authorization: 'Bearer ' + route.key,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      signal: controller.signal,
      redirect: 'error',
    })
    if (
      !response.ok ||
      response.redirected ||
      !/^text\/event-stream(?:;|$)/i.test(response.headers.get('Content-Type'))
    ) {
      void response.body?.cancel().catch(() => {})
      throw new Rejected([402, 429].includes(response.status) ? response.status : 502)
    }
    const iterator = normalized(response, config, cleanup)
    const stream = new ReadableStream({
      async pull(output) {
        const next = await iterator.next()
        if (next.done) output.close()
        else output.enqueue(next.value)
      },
      cancel() {
        cleanup()
        return iterator.return()
      },
    })
    return new Response(stream, {
      headers: { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' },
    })
  } catch (error) {
    cleanup()
    throw error instanceof Rejected ? error : new Rejected(502)
  }
}

export default {
  async fetch(request, env) {
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin', 'X-Content-Type-Options': 'nosniff' }
    try {
      const config = configuration(env)
      const url = new URL(request.url)
      requireThat(url.protocol === 'https:' && request.headers.get('Origin') === config.origin, 403)
      headers['Access-Control-Allow-Origin'] = config.origin
      const method = paths.get(url.pathname)
      requireThat(method && !url.search && !url.hash, 404)
      if (request.method === 'OPTIONS') {
        const requested = (request.headers.get('Access-Control-Request-Headers') || '')
          .toLowerCase()
          .split(',')
          .map((h) => h.trim())
        requireThat(
          request.headers.get('Access-Control-Request-Method') === method &&
            requested.every((h) => ['', 'authorization', 'content-type'].includes(h)),
          403,
        )
        return new Response(null, {
          status: 204,
          headers: {
            ...headers,
            'Access-Control-Allow-Methods': method,
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          },
        })
      }
      requireThat(request.method === method, 405)
      requireThat(request.headers.get('Authorization') === 'Bearer ' + config.token, 401)
      if (method === 'GET') {
        requireThat(!request.body)
        return Response.json({ data: Array.from(config.routes.keys(), (id) => ({ id })) }, { headers })
      }
      const job = await message(request, config)
      return await complete(request, config, job, headers)
    } catch (error) {
      return Response.json(
        { error: { message: 'Gateway request rejected' } },
        { status: error instanceof Rejected ? error.status : 400, headers },
      )
    }
  },
}
