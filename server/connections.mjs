import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createApiSettings, apiError, transportError } from './api-settings.mjs'
import { apiFetch, fetchProxyLocation, testApiTransport } from './api-transport.mjs'
import { sensitiveText } from './api-privacy.mjs'
import catalog from '../shared/cloud.json' with { type: 'json' }
import routes from '../shared/routes.json' with { type: 'json' }
import { canDiscover, refreshAccount } from './discovery.mjs'
import { requestParts, apiAnswer, relayResult } from './protocols.mjs'
import { modelDenied, rateLimited, readCloudStream } from './answer-stream.mjs'
import * as providers from './providers.mjs'
import { createWebUI } from './openwebui.mjs'
import { createPangu } from './pangu.mjs'
import { validModel } from './engine.mjs'
import { ConnectionError } from './errors.mjs'
import { createModelWatch } from './model-watch.mjs'
import { createNetworkActivity } from './network-activity.mjs'

const apiErrors = {
  400: '请求未被接受，请检查模型 ID 和文本长度。',
  401: 'API Key 未通过验证，已移除。请检查密钥和所属地域。',
  402: '账户额度不足，请检查服务商的余额和计费设置。',
  403: '没有调用权限，请检查模型授权、地域和套餐。',
  404: '找不到模型，请检查模型 ID 或推理接入点。',
  429: '请求过于频繁或额度已用完，请在服务商控制台查看。',
}

async function readJson(response) {
  const chunks = []
  let size = 0
  try {
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 1024 * 1024) break
      chunks.push(chunk)
    }
  } catch {
    throw Error('读取模型回复时连接中断。')
  }
  if (size > 1024 * 1024) throw Error('模型回复超过 1 MiB，请缩短任务。')
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw Error('模型服务返回了无效的数据。')
  }
}

async function readAnswer(response, key, provider, tokenLimit, onDelta, signal, onUsage, onCost) {
  if (!response.ok) {
    const { status } = response
    let data
    if (status === 400) {
      // Never infer token exhaustion from free-form error text, rate or billing limits.
      data = await readJson(response).catch(() => null)
      if (rateLimited(data)) throw Object.assign(Error(apiErrors[429]), { status: 429 })
      if (tokenLimit && data?.error?.code === 'context_length_exceeded')
        return relayResult('', true, undefined, false)
    } else await response.body?.cancel().catch(() => {})
    throw Object.assign(Error(apiErrors[status] || '模型服务请求失败，状态码 ' + status + '。'), {
      status,
      modelDenied: status === 403 || status === 404 || modelDenied(data),
    })
  }
  // Some compatible endpoints accept stream=true but return their ordinary JSON response.
  if (onDelta && !response.headers.get('content-type')?.includes('application/json'))
    return readCloudStream(response.body, provider, key, onDelta, signal, onUsage, onCost)
  const data = await readJson(response)
  onCost?.(data?.usage?.cost)
  if (rateLimited(data)) throw Object.assign(Error(apiErrors[429]), { status: 429 })
  if (modelDenied(data))
    throw Object.assign(Error('模型服务未能完成请求，请检查权限和额度。'), { modelDenied: true })
  return apiAnswer(provider, data, key, tokenLimit, onUsage)
}

// Each local service owns a separate set of credentials. No provider accepts a client-supplied URL.
export function createConnections({
  native = providers,
  activity = createNetworkActivity(),
  browserLogin,
  qwenLogin,
  webui = createWebUI({ activity }),
  pangu = createPangu({ activity }),
  fetchImpl = globalThis.fetch,
  quote,
  routerModels = () => [],
  retiredRouterModels = () => [],
  discoverAccounts = () => true,
  networkDir,
  cancelIconSync,
  offline = false,
  transport = apiFetch,
  testTransport = testApiTransport,
  locationTransport = fetchProxyLocation,
} = {}) {
  const sessions = new Map()
  const keyReviews = new Map()
  let ratingKey = () => false
  let hasRatingKey = () => false
  let ratingRevision = () => ''
  let privateGeneration = randomUUID()
  function containsApiKey(text, host = false) {
    for (const { key } of sessions.values()) {
      if (text.includes(host ? key.toLowerCase() : key)) return true
    }
    return ratingKey(text, host)
  }
  function containsKnownSecret(text) {
    if (containsApiKey(text)) return true
    for (const network of networks.values()) if (network.containsSecret(text)) return true
    return false
  }
  function privacyIdentity(text) {
    if (typeof text !== 'string') return false
    const lower = text.toLowerCase()
    for (const network of networks.values()) if (network.containsIdentity(lower)) return true
    return false
  }
  // Check actual output, including late additions from relay, review and board
  // turns. Keep the authentication headers separate from the text to be sent.
  const privacyRisk = (text) => sensitiveText(text, containsKnownSecret)
  function checkApiPayload({ model, prompt, language }) {
    if (sensitiveText(prompt, containsKnownSecret) || sensitiveText(model, containsKnownSecret))
      throw apiError('sensitive', language)
  }
  // Opaque generations bind approvals to a particular in-memory connection.
  // A discovery refresh or temporary transport outage is not a new account.
  const revisions = new Map()
  const changed = (id) => revisions.set(id, randomUUID())
  const networks = new Map(
    Object.keys(catalog).map((id) => [
      id,
      createApiSettings({
        file: networkDir && join(networkDir, id + '.json'),
        offline,
        testTransport: (proxy, signal) =>
          activity.run('test', id, proxy ? 'proxy' : 'current', 'manual', () =>
            testTransport(proxy, signal, id),
          ),
        locationTransport: (...args) =>
          activity.run('location', 'geojs', 'proxy', 'manual', () => locationTransport(...args)),
        key: () => sessions.get(id)?.key,
        containsApiKey,
        invalidate(kind) {
          const session = sessions.get(id)
          if (kind === 'route') {
            privateGeneration = randomUUID()
            changed(id)
            const route = networks.get(id).status()
            if (route.enabled || ['external', 'reviewing', 'corrupt'].includes(route.reason))
              cancelIconSync?.()
          }
          if (!session) return
          session.controller?.abort()
          // Late discovery must never write into the new connection, even if
          // fetch ignores cancellation or has already started parsing a page.
          const { controller, refreshing, lastCheck, discoveryError, discoveryCode, ...retained } = session
          sessions.set(id, retained)
        },
      }),
    ]),
  )
  function apiStatus(id) {
    const status = networks.get(id).status()
    const accountLabel = sessions.get(id)?.accountLabel
    return {
      apiStatus: accountLabel ? { ...status, accountLabel } : status,
      ...(status.reason && status.reason !== 'cooldown' && { apiBlocked: true }),
      ...(status.retryAt && { retryAfter: status.retryAt }),
    }
  }
  async function networkRequest(id, url, init, session, route, initiator = 'manual') {
    const network = networks.get(id)
    const { proxy, signal } = route ?? network.begin(init.signal)
    signal.throwIfAborted()
    let response
    try {
      response = await activity.run(
        init.method === 'GET' ? 'list' : 'model',
        id,
        proxy ? 'proxy' : 'current',
        initiator,
        () => transport(url, { ...init, signal }, proxy, fetchImpl, id),
      )
    } catch (error) {
      signal.throwIfAborted()
      throw transportError(error, proxy)
    }
    if (network.staleProfile() || signal.aborted || sessions.get(id) !== session) {
      await response.body?.cancel().catch(() => {})
      throw apiError('stale')
    }
    const status = response.status
    if (status === 400 || (status === 429 && !response.headers.get('retry-after'))) {
      const data = await readJson(response).catch(() => null)
      signal.throwIfAborted()
      if (sessions.get(id) !== session) throw apiError('stale')
      const err = data?.error
      const billing =
        /credit balance|(?:spend(?:ing)?|cost|billing|usage) (?:cap|limit)|insufficient_quota|billing_error|余额不足|费用超限/i
      if (
        [err?.code, err?.type, err?.message].some((value) => typeof value === 'string' && billing.test(value))
      )
        network.refuse('spending')
      if (status === 429 || rateLimited(data)) network.refuse('api429', response.headers.get('retry-after'))
      return Response.json(data, { status })
    }
    if ((status >= 300 && status < 400) || [401, 402, 403, 429].includes(status)) {
      void response.body?.cancel().catch(() => {})
      if (status < 400) throw apiError('redirect')
      if (status === 401) forget(id)
      if (status === 403 && init.method === 'GET') {
        session.confirmed.clear()
        session.verified = false
        delete session.accountModels
        delete session.discoveredAt
      }
      network.refuse('api' + status, response.headers.get('retry-after'))
    }
    return response
  }
  let subscriptionModel
  function connectionRevision(id) {
    // A read-only subscription check can replace the default recipient even
    // if the executable itself stayed put. Ignore temporary probe failures.
    if (id === 'qwencli' && qwenLogin) {
      const model = qwenLogin.model()
      if (model && model !== subscriptionModel) {
        subscriptionModel = model
        changed(id)
      }
    }
    if (!revisions.has(id)) changed(id)
    return revisions.get(id)
  }
  // Warm at most one local model. No background polling or automatic retries.
  let warming, lastWarm
  let localCalls = 0
  let closed = false
  async function warmOllama(model, signal) {
    if (closed || localCalls || signal?.aborted || !native.warmOllama) return false
    if (typeof model !== 'string' || !validModel.test(model)) return false
    if (lastWarm?.model === model && lastWarm.until > Date.now()) return lastWarm.ok
    if (!warming || warming.signal.aborted) {
      lastWarm = undefined
      const controller = new AbortController()
      const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
      const job = { model, controller, signal: deadline, users: 0 }
      warming = job
      job.result = Promise.resolve()
        .then(() => !deadline.aborted && native.warmOllama(model, deadline))
        .catch(() => false)
        .then((ok) => {
          if (warming === job) warming = undefined
          if (deadline.aborted) return false
          lastWarm = { model, ok, until: Date.now() + (ok ? 240_000 : 5_000) }
          return ok
        })
    }
    const job = warming
    if (job.model !== model) return false
    // Cancelling a picker request must not cancel a second tab's identical request.
    const caller = signal ? AbortSignal.any([signal, job.signal]) : job.signal
    const cancelled = Promise.withResolvers()
    const abort = () => cancelled.resolve(false)
    caller.addEventListener('abort', abort, { once: true })
    job.users++
    try {
      return await Promise.race([job.result, cancelled.promise])
    } finally {
      caller.removeEventListener('abort', abort)
      if (--job.users === 0 && warming === job) job.controller.abort()
    }
  }
  // These CLIs have no login or model probe. Keep only the exact routes that
  // returned text in this service session. '' confirms the CLI default alone.
  const cliConfirmed = new Map([
    ['gemini', new Set()],
    ['qwencli', new Set()],
  ])
  // Discovery can switch commands even without an explicit setup request.
  // Compare opaque identities, not display versions or probe duration.
  const programs = new Map()
  let scanNumber = 0
  let latestScan = { number: 0, rows: [] }
  let accountScan = 'pending'
  let observedFullScan = false
  let accountCheckedAt
  function differentProgram(row) {
    const prior = programs.get(row.id)
    return prior && (prior.source !== row.cliSource || prior.identity !== row.cliIdentity)
  }
  function observePrograms(local, only) {
    if ((!only || only === 'qwencli') && qwenLogin && !local.some((row) => row.id === 'qwencli'))
      void qwenLogin.unavailable()
    const installed = new Map()
    for (const row of local) {
      const { id, status } = row
      if (only && only !== id) continue
      if (id === 'ollama' || status === 'missing' || row.cliInstalled === false) continue
      installed.set(id, status)
      const prior = programs.get(id)
      const replaced = differentProgram(row)
      // A probe timeout is not an explicit sign-out.
      const login = status === 'login' || status === 'ready' ? status : replaced ? undefined : prior?.login
      if (replaced || (prior?.login && prior.login !== login)) {
        changed(id)
        if (cliConfirmed.has(id)) cliConfirmed.set(id, new Set())
        if (replaced) {
          if (id === 'qwencli') void qwenLogin?.unavailable()
          void browserLogin?.cancel(id)
        }
      }
      programs.set(id, { source: row.cliSource, identity: row.cliIdentity, login })
    }
    for (const id of programs.keys()) {
      if (only && only !== id) continue
      if (installed.has(id)) continue
      programs.delete(id)
      changed(id)
      void browserLogin?.cancel(id)
    }
    // Replace the set so a late answer cannot restore a previous session.
    for (const [id, confirmed] of cliConfirmed) {
      if (only && only !== id) continue
      if (installed.get(id) !== 'installed') cliConfirmed.set(id, undefined)
      else if (!confirmed) cliConfirmed.set(id, new Set())
    }
  }
  // Keep discovery eligibility local. The panel only receives the total.
  function decorateLocal({ canDiscover: _eligible, ...row }) {
    const client =
      row.id === 'qwencli' && qwenLogin ? qwenLogin.decorate(row) : (browserLogin?.decorate(row) ?? row)
    if (client.id !== 'ollama' && (!discoverAccounts() || differentProgram(row))) {
      const { workspaceDefault, ...hidden } = client
      return { ...hidden, verifiedModels: [] }
    }
    if (client.qwenLogin === 'connected' || client.qwenBlocked) return client
    const confirmed = client.status === 'installed' && cliConfirmed.get(client.id)
    if (!confirmed) return client
    return {
      ...client,
      verifiedModels: [...confirmed].filter(Boolean),
      ...(confirmed.has('') && { workspaceDefault: true }),
    }
  }
  async function invokeNative(step) {
    const { provider, model = '', signal } = step
    if (watch?.failures().includes(provider))
      throw new ConnectionError(
        step.language === 'en'
          ? 'The local client check was interrupted. Refresh this client before continuing.'
          : '本机客户端扫描未完成，请先单独刷新该客户端。',
      )
    // The adapter checks the resolved command again immediately before use.
    const identity = programs.get(provider)?.identity
    if (identity) step = { ...step, cliIdentity: identity }
    const subscription = provider === 'qwencli' && qwenLogin?.model()
    if (provider === 'qwencli' && qwenLogin?.blocked())
      throw new ConnectionError('请重新验证 Qwen 订阅，或在客户端里明确选用已有配置。')
    if (subscription) {
      if (model && model !== subscription) throw new ConnectionError('请重新选择当前 Qwen 账号已验证的模型。')
      try {
        return await native.invoke({ ...step, model: subscription, qwenSubscription: true })
      } catch (error) {
        if (!signal?.aborted && error?.code === 'ECLIEXIT' && qwenLogin.model() === subscription)
          await qwenLogin.revalidate()
        throw error
      }
    }
    if (provider === 'ollama') {
      if (warming && warming.model !== model) warming.controller.abort()
      if (lastWarm?.model !== model) lastWarm = undefined
      localCalls++
      try {
        return await native.invoke(step)
      } finally {
        localCalls--
      }
    }
    const confirmed = cliConfirmed.get(provider)
    if (!confirmed || typeof model !== 'string' || (model && !validModel.test(model)))
      return native.invoke(step)
    try {
      const answer = await native.invoke(step)
      const text = typeof answer === 'string' ? answer : answer?.text
      if (!signal?.aborted && typeof text === 'string' && text.trim()) confirmed.add(model)
      return answer
    } catch (error) {
      if (!signal?.aborted && error?.name !== 'AbortError') confirmed.delete(model)
      throw error
    }
  }
  const watch =
    native.probeClients &&
    native.probeOllama &&
    createModelWatch({
      probeClients: (force, report, manual = false, only) =>
        native.probeClients(discoverAccounts(), report, force, discoverAccounts, activity, manual, only),
      probeOllama: native.probeOllama,
    })
  const accounts = new Map([
    ['openwebui', webui],
    ['pangu', pangu],
  ])
  function info(id) {
    const { name, models: presets } = catalog[id]
    const session = sessions.get(id)
    // Only the user-scoped OpenRouter endpoint filters by account guardrails.
    // An ordinary /models listing or a configured default is not an entitlement.
    const verified = new Set(session?.confirmed)
    for (const [model, until] of session?.limited ?? [])
      if (Date.now() >= until) session.limited.delete(model)
    if (id === 'openrouter' && session?.accountModels && !session.discoveryError && discoverAccounts()) {
      for (const model of session.accountModels) if (!session.denied.has(model)) verified.add(model)
    }
    const retiredModels = id === 'openrouter' ? retiredRouterModels() : []
    for (const model of retiredModels) verified.delete(model)
    const models = new Set(session ? [session.model, ...(session.accountModels ?? []), ...verified] : [])
    for (const model of presets) models.add(model)
    if (id === 'openrouter') {
      for (const route of routes.models) if (route.router) models.add(route.router)
      for (const model of routerModels()) models.add(model)
    }
    return {
      id,
      name,
      models: [...models],
      verifiedModels: [...verified],
      ...(retiredModels.length && { retiredModels }),
      ...(session?.denied.size && { deniedModels: [...session.denied] }),
      ...(session?.limited.size && { limitedModels: [...session.limited.keys()] }),
      canDiscover: canDiscover(id),
      ...apiStatus(id),
      ...(session?.accountModels && {
        accountModels: [...session.accountModels],
        discoveredAt: session.discoveredAt,
      }),
      ...(session?.discoveryError && { discoveryError: session.discoveryError }),
      status: !session ? 'missing' : session.verified ? 'ready' : 'configured',
      detail: !session ? '需要 API Key' : session.verified ? '已成功调用' : '首次执行时验证密钥',
    }
  }
  // The panel and the scheduler share the same eligibility decision. This
  // inspects local state only and never starts or refreshes a connection.
  function automaticLists() {
    if (closed || offline || !discoverAccounts()) return []
    return [...sessions.keys()].filter((id) => {
      if (!canDiscover(id)) return false
      const status = networks.get(id).status()
      return status.autoRefresh && !status.reason
    })
  }
  // The caller decides when catalog discovery is enabled. Never probe while
  // rendering the client list, and keep the result on the exact key's session.
  async function refreshModels(provider, force = false) {
    if (provider !== undefined && !canDiscover(provider))
      throw new ConnectionError('此来源不支持查询模型列表。')
    const ids = provider ? [provider] : automaticLists()
    const batch = activity?.accountBatch?.()
    try {
      await Promise.all(
        ids.map((id) => {
          const session = sessions.get(id)
          if (session && !networks.get(id).status().reason)
            return refreshAccount(
              id,
              session,
              (url, init) => {
                if (!provider && !discoverAccounts()) throw apiError('stale')
                return networkRequest(
                  id,
                  url,
                  init,
                  session,
                  undefined,
                  provider || force ? 'manual' : 'background',
                )
              },
              force,
              batch ?? activity,
            )
        }),
      )
    } finally {
      batch?.finish()
    }
    return ids.map(info)
  }
  function forget(provider) {
    keyReviews.clear()
    networks.get(provider).changeKey(undefined)
    sessions.get(provider)?.controller?.abort()
    sessions.delete(provider)
  }
  async function connect(input) {
    const { provider, apiKey, model } = input ?? {}
    if (typeof provider !== 'string') throw new ConnectionError('请选择模型来源。')
    const account = accounts.get(provider)
    const fields =
      provider === 'openwebui'
        ? ['email', 'password']
        : provider === 'pangu'
          ? ['domain', 'username', 'password', 'model']
          : ['apiKey', 'model', 'reviewKey']
    if (Object.keys(input).some((k) => k !== 'provider' && !fields.includes(k)))
      throw new ConnectionError('连接参数不正确，请选择对应的认证方式。')
    if (account) {
      if (fields.some((field) => typeof input[field] === 'string' && containsKnownSecret(input[field])))
        throw new ConnectionError('此处不能使用模型或评分服务的密钥。请核对接收方。')
      privateGeneration = randomUUID()
      changed(provider)
      await account.connect(Object.fromEntries(fields.map((k) => [k, input[k]])))
      privateGeneration = randomUUID()
      changed(provider)
      return account.info()
    }
    if (!Object.hasOwn(catalog, provider)) throw new ConnectionError('此来源不支持密钥连接。')
    if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{8,4096}$/.test(apiKey.trim()))
      throw new ConnectionError('请输入完整的 API Key，不能包含空格或换行。')
    const selected = model ?? catalog[provider].models[0]
    if (typeof selected !== 'string' || !validModel.test(selected) || selected.includes(apiKey.trim()))
      throw new ConnectionError('请指定有效的模型 ID 或接入点 ID。')
    if (containsKnownSecret(selected)) throw apiError('credentials')
    if (ratingKey(apiKey.trim())) throw new ConnectionError('此处不能使用评分服务的密钥。请核对接收方。')
    for (const network of networks.values())
      if (network.conflictsWithKey(apiKey.trim()) || network.containsSecret(apiKey.trim()))
        throw apiError('credentials')
    if (sessions.get(provider)?.key === apiKey.trim()) {
      sessions.get(provider).model = selected
      return info(provider)
    }
    // A shared gateway can use one key intentionally. Require a second entry
    // bound to the same destination and existing source session. Never retain
    // the submitted value while awaiting that user's confirmation.
    const review = keyReviews.get(provider)
    keyReviews.delete(provider)
    for (const [source, session] of sessions) {
      if (source === provider || !apiKey.trim().includes(session.key)) continue
      if (session.key !== apiKey.trim())
        throw new ConnectionError('此处不能使用模型或评分服务的密钥。请核对接收方。')
      if (review?.source === source && review.id === input.reviewKey && review.until > Date.now()) break
      const id = randomUUID()
      keyReviews.set(provider, { id, source, until: Date.now() + 120000 })
      throw Object.assign(new ConnectionError('此密钥已用于其他模型连接。请核对目标服务并重新输入。'), {
        reviewKey: id,
      })
    }
    keyReviews.clear()
    networks.get(provider).changeKey(apiKey.trim())
    // Disposable labels distinguish active accounts without encoding part of a key.
    let accountLabel
    do accountLabel = randomUUID().slice(0, 6)
    while ([...sessions.values()].some((s) => s.accountLabel === accountLabel))
    sessions.set(provider, {
      accountLabel,
      key: apiKey.trim(),
      model: selected,
      verified: false,
      confirmed: new Set(),
      denied: new Set(),
      limited: new Map(),
    })
    return info(provider)
  }
  async function disconnect(provider) {
    const account = accounts.get(provider)
    if (account) {
      privateGeneration = randomUUID()
      changed(provider)
      await account.disconnect()
      return account.info()
    }
    if (typeof provider !== 'string' || !Object.hasOwn(catalog, provider))
      throw new ConnectionError('此来源不支持断开连接。')
    forget(provider)
    return info(provider)
  }
  async function invoke(step) {
    const { provider, model, prompt, signal, tokenLimit, onUsage } = step
    const onDelta = !tokenLimit && typeof step.onDelta === 'function' ? step.onDelta : undefined
    // Recheck the assembled prompt, including replies produced after approval.
    // Account routes and CLIs must not inherit another connection's credentials.
    checkApiPayload(step)
    const account = accounts.get(provider)
    if (account)
      return activity.run(
        'model',
        provider,
        provider === 'openwebui' ? 'device' : 'independent',
        'manual',
        () =>
          account.invoke({
            model,
            prompt,
            signal,
            ...(tokenLimit && { tokenLimit }),
            ...(onUsage && { onUsage }),
          }),
      )
    if (!Object.hasOwn(catalog, provider))
      return activity.run('model', provider, provider === 'ollama' ? 'device' : 'client', 'manual', () =>
        invokeNative(step),
      )
    const session = sessions.get(provider)
    if (!session) throw Error('请先到「模型连接」配置 API Key。')
    const network = networks.get(provider)
    const route = network.begin(signal)
    let response
    try {
      const { headers, body } = requestParts(
        provider,
        model,
        prompt,
        session.key,
        tokenLimit ?? step.outputLimit,
        !!onDelta,
      )
      if (provider === 'openrouter' && step.outputLimit)
        body.provider = {
          require_parameters: true,
          ...(step.maxPrice && { allow_fallbacks: false, max_price: step.maxPrice }),
        }
      const max = network.status().maxOutput
      if (max) {
        const field =
          provider === 'openai'
            ? 'max_output_tokens'
            : provider === 'bedrock'
              ? 'max_completion_tokens'
              : 'max_tokens'
        body[field] = Math.min(body[field] ?? max, max)
        if (provider === 'openrouter') body.provider = { ...body.provider, require_parameters: true }
      }
      response = await networkRequest(
        provider,
        catalog[provider].endpoint,
        {
          method: 'POST',
          redirect: 'error',
          signal,
          headers,
          body: JSON.stringify(body),
        },
        session,
        route,
      )
    } catch (error) {
      signal?.throwIfAborted()
      if (error?.code === 'api403' && typeof model === 'string') {
        session.confirmed.delete(model)
        if (validModel.test(model) && !model.includes(session.key)) session.denied.add(model)
      }
      throw transportError(error, route.proxy)
    }
    let answer
    try {
      const report =
        provider === 'openrouter' && step.onCost
          ? (cost) => {
              if (
                typeof cost === 'number' &&
                Number.isFinite(cost) &&
                cost >= 0 &&
                !String(cost).includes(session.key)
              )
                step.onCost(cost)
            }
          : undefined
      answer = await readAnswer(
        response,
        session.key,
        provider,
        tokenLimit,
        onDelta,
        route.signal,
        onUsage,
        report,
      )
      route.signal.throwIfAborted()
    } catch (error) {
      signal?.throwIfAborted()
      if (route.signal.aborted) throw apiError('interrupted')
      // A cutoff, a filtered answer or a broken stream says nothing about model access.
      const safeId = typeof model === 'string' && validModel.test(model) && !model.includes(session.key)
      if (safeId && error.status === 429) {
        session.limited.set(model, Date.now() + 60000)
        network.refuse('api429', response.headers.get('retry-after'))
      } else if (safeId && error.modelDenied) {
        session.confirmed.delete(model)
        session.limited.delete(model)
        session.denied.add(model)
      }
      if (error.message?.includes('中断')) throw apiError('interrupted')
      throw error
    }
    if (tokenLimit && !answer.text.trim()) return answer
    session.verified = true
    if (typeof model === 'string' && validModel.test(model) && !model.includes(session.key)) {
      session.confirmed.add(model)
      session.limited.delete(model)
      session.denied.delete(model)
    }
    return answer
  }
  return {
    connectionRevision,
    activity,
    privacyIdentity,
    privacyRevision: () => privateGeneration + ':' + ratingRevision(),
    checkApiPayload,
    privacyRisk,
    hasPrivateValues: () =>
      sessions.size > 0 || hasRatingKey() || Array.from(networks.values()).some((n) => n.hasPrivateValues()),
    bindRatings(library) {
      if (!library?.containsRatingKey) return
      ratingKey = library.containsRatingKey
      hasRatingKey = library.hasRatingKey ?? (() => true)
      ratingRevision = library.ratingRevision ?? (() => '')
      library.checkRatingKey((candidate) => {
        for (const { key } of sessions.values()) if (candidate.includes(key)) return true
        for (const network of networks.values())
          if (network.conflictsWithKey(candidate) || network.containsSecret(candidate)) return true
        return false
      })
    },
    // The public catalog shares a host with a model API. It follows the same
    // route even before sign-in, with no model key, task data or billing state.
    async fetchDirectory(url, init, manual = false) {
      const { proxy, signal } = networks.get('openrouter').begin(init.signal)
      signal.throwIfAborted()
      return activity.run(
        'catalog',
        'openrouter',
        proxy ? 'proxy' : 'current',
        manual ? 'manual' : 'background',
        () => transport(url, { ...init, signal }, proxy, fetchImpl, 'openrouter'),
      )
    },
    localIcons() {
      for (const network of networks.values()) {
        const state = network.status()
        if (state.enabled || ['external', 'reviewing', 'corrupt'].includes(state.reason)) return true
      }
      return false
    },
    apiLimits(id, language) {
      if (!networks.has(id)) return
      if (!sessions.has(id)) throw apiError('missing', language)
      return networks.get(id).limits(language)
    },
    apiSettings(id) {
      if (networks.has(id)) return { settings: networks.get(id).snapshot(), client: info(id) }
    },
    async configureApi(id, body, busy = false, signal) {
      const network = networks.get(id)
      if (!network || (!canDiscover(id) && (body?.action === 'query' || body?.settings?.autoRefresh)))
        throw apiError('invalid')
      const query = async () => {
        const session = sessions.get(id)
        if (!session) throw apiError('missing')
        await refreshModels(id, true)
        if (session.discoveryCode) throw apiError(session.discoveryCode)
        if (session.discoveryError) throw apiError('query')
      }
      const result = await network.action(body, busy, query, signal)
      return result ?? { settings: network.snapshot(), client: info(id) }
    },
    supportsScanProgress: true,
    scanFailures: () => watch?.failures() ?? [],
    scanTimes: () => watch?.checked(),
    accountScan: () => accountScan,
    accountCheckedAt: () => (watch ? watch.lastFull() : accountCheckedAt),
    eligibleAccounts() {
      if (closed || offline || !discoverAccounts()) return 0
      return (
        automaticLists().length +
        Number(!!webui.canRefresh?.()) +
        latestScan.rows.filter((c) => c.canDiscover && c.status === 'ready').length
      )
    },
    loginPending: () => !!(browserLogin?.busy?.() || qwenLogin?.busy?.()),
    async clientChanged(id) {
      changed(id)
      programs.delete(id)
      latestScan = { number: ++scanNumber, rows: latestScan.rows.filter((row) => row.id !== id) }
      if (id !== 'ollama' && observedFullScan) accountScan = 'partial'
      if (cliConfirmed.has(id)) cliConfirmed.set(id, new Set())
      if (id === 'qwencli') await qwenLogin?.unavailable()
      await browserLogin?.cancel(id)
      if (watch) await watch.verifyClients()
    },
    retryLogin: () => !closed && discoverAccounts() && qwenLogin?.retryIfDue?.(),
    ...(browserLogin && {
      browserLogin: async (body) => {
        const code = await browserLogin.request(body, () =>
          watch ? watch.verifyClients() : native.discover(),
        )
        if (code === 200 && ['start', 'open'].includes(body.action)) changed(body.provider)
        return code
      },
    }),
    ...(qwenLogin && {
      qwenLogin: async (body) => {
        const result = await qwenLogin.request(body)
        if (result === 200 && ['start', 'default', 'cancel'].includes(body.action)) {
          changed('qwencli')
          cliConfirmed.set('qwencli', new Set())
        }
        return result
      },
    }),
    async clear() {
      closed = true
      const closingLogin = qwenLogin?.cancel()
      const closingBrowser = browserLogin?.close()
      warming?.controller.abort()
      warming = lastWarm = undefined
      watch?.close()
      cliConfirmed.clear()
      programs.clear()
      latestScan = { number: ++scanNumber, rows: [] }
      for (const id of sessions.keys()) forget(id)
      for (const network of networks.values()) network.close()
      await Promise.allSettled([
        closingLogin,
        closingBrowser,
        ...Array.from(accounts.values(), (a) => a.disconnect(false)),
      ])
    },
    async discover(force = false, manual = false, report, refreshAccounts, only) {
      const number = ++scanNumber
      const progress =
        report &&
        ((row) => {
          if (number > latestScan.number && (row.id !== 'qwencli' || !qwenLogin)) report(decorateLocal(row))
        })
      // Register changes as soon as the local scan finishes. A slower account
      // query in another window cannot restore an earlier program or session.
      const observe = async () => {
        if (only && !watch) throw new ConnectionError('当前服务不支持单独刷新。')
        let rows
        try {
          // A card is always user-initiated. An active task can still defer
          // subscription revalidation below without changing the scan source.
          rows = await (watch ? watch.read(force, progress, manual || !!only, only) : native.discover())
        } catch (error) {
          if (number > latestScan.number && only !== 'ollama') accountScan = 'partial'
          if (only && number > latestScan.number) {
            latestScan = { number, rows: latestScan.rows.filter((row) => row.id !== only) }
            observePrograms([], only)
          }
          throw error
        }
        if (number <= latestScan.number) return
        latestScan = { number, rows }
        // Recovery of a single early card cannot certify a whole account list.
        if (!only) observedFullScan = true
        if (observedFullScan) {
          accountScan = watch?.failures().some((id) => id !== 'ollama') ? 'partial' : 'complete'
          if (!watch && !only) accountCheckedAt = Date.now()
        }
        observePrograms(rows, only)
      }
      await Promise.all([
        observe(),
        !only && refreshAccounts?.(),
        !only && (manual || discoverAccounts()) && webui.refreshModels?.(force, manual),
        (!only || only === 'qwencli') && manual && discoverAccounts() && qwenLogin?.revalidate(),
      ])
      return [
        ...latestScan.rows.map(decorateLocal),
        ...Array.from(accounts.values(), (a) => a.info()),
        ...Object.keys(catalog).map(info),
      ]
    },
    async openLogin(id) {
      if (id === 'qwencli' && qwenLogin?.offline && qwenLogin.blocked())
        throw new ConnectionError('请重新验证 Qwen 订阅，或在客户端里明确选用已有配置。')
      await browserLogin?.cancel(id)
      // Prevent a pending browser flow from racing the terminal. A failed
      // terminal launch must preserve a verified subscription.
      if (id === 'qwencli' && qwenLogin?.blocked()) await qwenLogin.cancel()
      const target = await native.openLogin(id)
      changed(id)
      if (id === 'qwencli') await qwenLogin?.request({ action: 'default' })
      if (cliConfirmed.get(id)) cliConfirmed.set(id, new Set())
      return target
    },
    refreshModels,
    warmOllama,
    connect,
    disconnect,
    quote,
    invoke,
  }
}
