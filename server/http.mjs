import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { execute, validate } from './engine.mjs'
import { createTaskPool } from './task-pool.mjs'
import { taskStreams } from './task-streams.mjs'
import { catalogOffer, createTaskBudget, prepareTaskBudget, reviewedQuote } from './task-budget.mjs'
import { maxTeamBytes } from '../shared/team-checkpoint.mjs'
import { createConnections } from './connections.mjs'
import { syncReceipts } from './network-activity.mjs'
import { ConnectionError } from './errors.mjs'
import { loginTarget } from './login-terminal.mjs'
import { createWorkspace } from './workspace.mjs'
import { createBoardService } from './board.mjs'
import { apiAttempts } from './api-attempts.mjs'
import { createApiDispatch } from './api-dispatch.mjs'
import { apiError } from './api-settings.mjs'

const types = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8',
  png: 'image/png',
  webp: 'image/webp',
  bcmap: 'application/octet-stream',
  traineddata: 'application/octet-stream',
}
const budgetPaths = ['/api/budget-run', '/api/budget-preview']
const taskPaths = [
  ...budgetPaths,
  '/api/run',
  '/api/workflow',
  '/api/discussion',
  '/api/live',
  '/api/live-budget',
  '/api/blind-review',
  '/api/resume-relay',
  '/api/resume-team',
]
const maxBytes = 128 * 1024
// Up to 1 MiB of prior text plus instructions and JSON escaping, for a mixed relay only.
const maxRelayBytes = 2 * 1024 * 1024 + maxBytes

async function readBody(req, url) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    // A 1 MiB reply of control characters may occupy six times that in JSON.
    if (
      size >
      (url === '/api/privacy-check'
        ? 8 * 1024 * 1024
        : url === '/api/reply'
          ? 6 * 1024 * 1024 + 1024
          : url === '/api/resume-team' || budgetPaths.includes(url)
            ? maxTeamBytes + maxBytes
            : ['/api/run', '/api/resume-relay'].includes(url)
              ? maxRelayBytes
              : maxBytes)
    )
      throw Error('请求太大。')
    chunks.push(chunk)
  }
  let data
  try {
    data = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw Error('请求内容无效。')
  }
  // The larger envelope is only for saved work, never for more recipients.
  if (budgetPaths.includes(url) && size > maxBytes) {
    const { resumeTeam, resume, ...task } = data ?? {}
    if (Buffer.byteLength(JSON.stringify(task)) > maxBytes) throw Error('请求太大。')
  }
  if (url === '/api/resume-team' && size > maxBytes) {
    const { resumeTeam, ...task } = data ?? {}
    if (Buffer.byteLength(JSON.stringify(task)) > maxBytes) throw Error('请求太大。')
  }
  if (
    size > maxBytes &&
    url !== '/api/privacy-check' &&
    url !== '/api/reply' &&
    url !== '/api/resume-relay' &&
    url !== '/api/resume-team' &&
    !budgetPaths.includes(url) &&
    data?.handoff !== true
  )
    throw Error('请求太大。')
  return data
}

function matchesKey(key, supplied) {
  return (
    typeof supplied === 'string' &&
    /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(supplied), key)
  )
}

export function createApp(
  clients = createConnections(),
  library,
  { desktopSecret, webKit = false, resources, updates, dataDir, setup } = {},
) {
  const desktopKey = desktopSecret === undefined ? null : Buffer.from(desktopSecret)
  clients.bindRatings?.(library)
  if (desktopKey && desktopKey.length !== 64) throw Error('无效的客户端。')
  // WKWebView sets a native header on the initial page load only. Exchange it for
  // a separate API-only session cookie, confined to the app's own WebKit store.
  if (webKit && !desktopKey) throw Error('无效的客户端。')
  if (updates && !desktopKey) throw Error('Updates require an authenticated desktop session.')
  const session = webKit ? Buffer.from(randomBytes(32).toString('hex')) : null
  const attempts = new Map()
  const prepareAttempt = apiAttempts(clients)
  const pending = new Map()
  const workspace = createWorkspace(clients, resources, dataDir, { canPark: !!desktopKey })
  const pool = createTaskPool({ resources, dataDir })
  const streams = taskStreams(pool)
  let exclusive = false,
    workspaceCount = 0,
    probing,
    forcing,
    lastLogin = 0
  const busy = () => exclusive || workspaceCount > 0 || streams.busy() || pool.busy()
  const boards =
    dataDir &&
    createBoardService({
      clients,
      dataDir,
      resolve: workspace.boardProject,
      acquire() {
        if (busy() || updates?.installing() || setup?.busy() || clients.loginPending?.()) return
        exclusive = true
        return () => {
          exclusive = false
        }
      },
    })
  async function snapshot(force = false, manual = false, progress, only) {
    if (!busy() && !manual && !updates?.installing()) clients.retryLogin?.()
    const read = async () => {
      const refresh =
        !only && manual && library?.discoverAccounts?.()
          ? () => clients.refreshModels(undefined, true)
          : undefined
      if (refresh && !clients.supportsScanProgress) await refresh()
      return clients.discover(
        force,
        manual && !busy(),
        progress,
        clients.supportsScanProgress ? refresh : undefined,
        only,
      )
    }
    // An earlier probe may predate a login or have another target. Serialize
    // explicit checks and only let ordinary reads share an ongoing scan.
    while (force && (forcing || probing)) await Promise.allSettled([forcing, probing])
    if (force)
      forcing ??= read().finally(() => {
        forcing = null
      })
    else if (!forcing)
      probing ??= read().finally(() => {
        probing = null
      })
    const rows = await (forcing ?? probing)
    await setup?.restore?.()
    const list = setup ? rows.map(setup.decorate) : rows
    // A slower scan alone doesn't change the available accounts or models.
    const stable = list.map(({ probeMs, probeAttempts, previousProbe, ...row }) => row)
    const failedClients = clients.scanFailures?.() ?? []
    const revision = createHash('sha256')
      .update(
        JSON.stringify([stable, failedClients, library?.networkRevision?.(), clients.privacyRevision?.()]),
      )
      .digest('hex')
    return {
      clients: list,
      revision,
      scanTimes: clients.scanTimes?.(),
      ...(failedClients.length && { failedClients }),
    }
  }
  // A draft must not silently follow a new connection or a restarted service.
  // This proof only travels with a confirmed request, never with saved history.
  const materialSession = randomUUID()
  const seenRoutes = new Set()
  function materialKey(rows = []) {
    for (const { id } of rows) seenRoutes.add(id)
    const epochs = [...seenRoutes].sort().map((id) => [id, clients.connectionRevision?.(id)])
    return createHash('sha256').update(materialSession).update(JSON.stringify(epochs)).digest('hex')
  }
  // A per-process, opaque approval epoch. Neither connection addresses nor
  // credentials belong in a task, an export, the UI or the watch response.
  const routeStamp = () =>
    createHash('sha256')
      .update(materialSession)
      .update(clients.privacyRevision?.() ?? '')
      .digest('hex')
  const state = (data) => ({
    routeStamp: routeStamp(),
    materialKey: materialKey(data.clients),
    ...data,
    ...(desktopKey && { desktop: true }),
    ...(updates && { desktopUpdates: true }),
    workflows: true,
    taskConcurrency: true,
    workspace: true,
    workspaceTeam: true,
    workspaceSpeed: true,
    budgetControls: true,
    workspacePreview: true,
    workspaceHistory: true,
    discussions: true,
    liveDiscussion: true,
    adaptiveDiscussion: true,
    blindReview: true,
    independent: true,
    resumeRelay: true,
    resumeTeam: true,
    languages: ['zh', 'en'],
    canLogin: !!loginTarget(),
    ...(library && { catalog: library.snapshot() }),
  })
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort
    const { headers, method } = req
    // A stale service must reject independent runs, including resumptions,
    // instead of silently buying a lead call or forwarding its plan to peers.
    const independent = method === 'POST' && req.url.startsWith('/api/independent/')
    const url = independent ? req.url.replace('/api/independent/', '/api/') : req.url
    if (independent && !taskPaths.includes(url)) {
      res.writeHead(404)
      res.end()
      return
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      url === '/assets/ocrText.js'
        ? "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        : "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    )
    function json(code, data) {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    async function clientList(force, manual, only) {
      const stream = headers.accept === 'application/x-ndjson'
      const send = (event) => {
        if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n')
      }
      if (stream) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
      try {
        const data = state(
          await snapshot(force, manual, stream ? (client) => send({ client }) : undefined, only),
        )
        if (!stream) return json(200, data)
        send(data)
      } catch {
        if (!stream) return json(503, { error: '检测失败，请稍后刷新。' })
        send({ error: 'scan' })
      }
      if (!res.destroyed) res.end()
    }
    if (
      headers.host !== host ||
      (headers.origin && headers.origin !== 'http://' + host) ||
      (headers['sec-fetch-site'] && !['none', 'same-origin'].includes(headers['sec-fetch-site']))
    )
      return json(403, { error: '请从本机服务地址访问。' })

    if (
      method === 'GET' &&
      (url === '/' ||
        /^\/assets\/[a-zA-Z0-9_-]+\.(js|css|svg|png|webp|bcmap|traineddata)$/.test(url) ||
        url === '/mark.svg')
    ) {
      const path = url === '/' ? '/index.html' : url
      if (session && url === '/') {
        if (!matchesKey(desktopKey, headers['x-concentus-desktop']))
          return json(403, { error: '无效的客户端。' })
        res.setHeader(
          'Set-Cookie',
          'ConcentusSession=' + session.toString() + '; Path=/api/; HttpOnly; SameSite=Strict',
        )
      }
      const content = await readFile(new URL('../dist' + path, import.meta.url)).catch(() => null)
      if (!content) return json(404, { error: '请先运行 npm run build。' })
      // Vite fingerprints chunks and images. Never cache a missing file or the launch page.
      if (/^\/assets\/.+-[a-zA-Z0-9_-]{8}\./.test(path))
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
      res.writeHead(200, { 'Content-Type': types[path.split('.').pop()] })
      return res.end(content)
    }

    if (headers['x-local-client'] !== '1') return json(403, { error: '无效的客户端。' })
    if (desktopKey) {
      const supplied = session
        ? headers.cookie?.match(/(?:^|;\s*)ConcentusSession=([a-f0-9]{64})(?:;|$)/)?.[1]
        : headers['x-concentus-desktop']
      if (!matchesKey(session ?? desktopKey, supplied)) return json(403, { error: '无效的客户端。' })
    }
    if (desktopKey && method === 'GET' && url === '/api/health')
      return json(200, { desktop: true, status: 'ok' })
    if (method === 'GET' && url === '/api/status') return json(200, { status: 'ok' })
    if (method === 'GET' && url === '/api/concurrency') return json(200, pool.snapshot())
    if (library && method === 'GET' && url === '/api/publisher-icons') return json(200, library.images())
    if (library && method === 'GET' && url === '/api/catalog') return json(200, library.snapshot())
    if (method === 'GET' && url === '/api/network-activity') {
      const monitors = new Set([library?.activity, clients.activity])
      const rows = [...monitors].flatMap((monitor) => monitor?.snapshot() ?? [])
      const policy = library?.networkSummary?.()
      if (policy && clients.eligibleAccounts) {
        policy.eligibleAccounts = policy.accounts ? clients.eligibleAccounts() : 0
        if (clients.accountScan && policy.accounts) {
          policy.accountScan = clients.accountScan()
          policy.accountCheckedAt = clients.accountCheckedAt?.()
        }
      }
      return json(200, { policy, rows, sync: syncReceipts(monitors) })
    }
    const networkId = /^\/api\/network\/([a-z0-9]+)$/.exec(url)?.[1]
    const network = networkId && clients.apiSettings?.(networkId)
    if (method === 'GET' && network) return json(200, network)
    if (updates && method === 'GET' && url === '/api/updates') return json(200, updates.snapshot())
    if (method === 'GET' && (url === '/api/clients' || url === '/api/watch')) {
      if (url === '/api/clients') return clientList(false, false)
      try {
        const data = await snapshot()
        return json(200, { revision: data.revision })
      } catch {
        return json(503, { error: '检测失败，请稍后刷新。' })
      }
    }
    if (
      method !== 'POST' ||
      ![
        ...taskPaths,
        '/api/concurrency',
        '/api/task-events',
        '/api/task-cancel',
        '/api/reply',
        '/api/connection-plan',
        '/api/privacy-check',
        '/api/workspace',
        ...(boards ? ['/api/board'] : []),
        '/api/login',
        ...(clients.browserLogin ? ['/api/browser-login'] : []),
        ...(clients.qwenLogin ? ['/api/qwen-login'] : []),
        '/api/clients/refresh',
        ...(setup ? ['/api/clients/setup'] : []),
        '/api/connect',
        '/api/disconnect',
        ...(network ? [url] : []),
        ...(library ? ['/api/catalog'] : []),
        ...(updates ? ['/api/updates'] : []),
      ].includes(url)
    )
      return json(404, { error: '地址无效。' })
    if (headers.origin !== 'http://' + host || headers['content-type']?.split(';')[0] !== 'application/json')
      return json(403, { error: '来源或内容类型不正确。' })

    let body, spec, budget, checkMaterials, checkCatalog, attempt
    try {
      body = await readBody(req, url)
      if (url === '/api/task-events' || url === '/api/task-cancel') {
        const key = body?.channel
        if (url === '/api/task-cancel') {
          streams.cancel(key)
          return json(200, { ok: true })
        }
        if (res.destroyed) return
        const batch = await streams.read(key, body?.received, body?.cursor)
        if (res.destroyed) return
        return batch ? json(200, batch) : json(409, { error: '任务已结束，请检查执行记录。' })
      }
      if (url === '/api/concurrency') {
        if (updates?.installing()) return json(409, { error: 'Concentus is restarting.' })
        try {
          return json(200, pool.configure(body))
        } catch {
          return json(400, { error: '无法保存并发上限，请刷新后重试。' })
        }
      }
      if (url === '/api/connection-plan') {
        // Only route metadata is needed here. No prompt, saved replies or materials.
        const { steps, language, limits, tokenLimit, apiApproval } = body
        const routeSpec = validate({
          mode: tokenLimit ? 'relay' : steps?.length === 1 ? 'single' : 'parallel',
          prompt: 'preview',
          relayPrefix: !!tokenLimit,
          steps,
          language,
          limits,
          tokenLimit,
        })
        if (apiApproval) {
          // Dry-run the same ledger used at admission, including usage from
          // other windows. Never consume an attempt or modify its counters.
          const prior = prepareAttempt(routeSpec, apiApproval)
          prior?.dispatch.preflight(routeSpec.steps, prior.used)
          return json(200, { ready: true })
        }
        const pins = new Map()
        const preview = createTaskBudget({
          ...routeSpec,
          // Validation folds a task output cap into the relay request. Keep
          // the original amount here so the UI names the right limiting rule.
          tokenLimit,
          quote(model) {
            const rate = clients.quote?.(model)
            pins.set(model, catalogOffer(rate))
            return rate
          },
          apiDispatch: createApiDispatch(clients, routeSpec),
        })
        return json(200, { policies: preview.policies(), pins: Object.fromEntries(pins) })
      }
      // This authenticated loopback endpoint returns decisions only. A missing
      // service implementation in fixture apps still enforces the public rules.
      if (url === '/api/privacy-check') {
        if (body?.probe === true)
          return json(200, {
            needed: clients.hasPrivateValues?.() ?? !!clients.privacyRisk,
            routeStamp: routeStamp(),
          })
        const fields = body?.fields
        if (!Array.isArray(fields) || fields.length > 2048 || fields.some((x) => typeof x !== 'string'))
          return json(400, { error: 'Invalid privacy review.' })
        const { sensitiveText } = await import('../shared/privacy-review.mjs')
        return json(200, {
          blocked: fields.map((s) => clients.privacyRisk?.(s) ?? sensitiveText(s)),
          identity: fields.map((s) => clients.privacyIdentity?.(s) ?? false),
          routeStamp: routeStamp(),
        })
      }
      if (
        setup?.busy() &&
        (taskPaths.includes(url) ||
          url === '/api/workspace' ||
          (['/api/login', '/api/qwen-login', '/api/browser-login'].includes(url) &&
            body?.action !== 'cancel'))
      )
        return json(409, { error: '客户端正在安装或切换，请稍后再试。' })
      if (taskPaths.includes(url)) {
        spec = validate(body)
        if (independent && !spec.team?.independent) throw Error('请选择独立首答。')
        const materials = spec.sharedMaterial || spec.steps.some((step) => step.material)
        if (url !== '/api/budget-preview' && (materials || body.routeStamp !== undefined)) {
          checkMaterials = () => {
            if (body.routeStamp !== undefined && body.routeStamp !== routeStamp())
              throw Error(
                spec.language === 'en'
                  ? 'The connection changed. Review recipients and routes again.'
                  : '连接已变化，请重新核对接收方和网络路线。',
              )
            if (materials && body.materialKey !== materialKey())
              throw Error(
                spec.language === 'en'
                  ? 'Connection changed. Refresh and approve the attachments again.'
                  : '连接已变化，请刷新并重新确认附件范围。',
              )
          }
          checkMaterials()
        }
        if (url !== '/api/budget-preview') attempt = prepareAttempt(spec, body.apiApproval)
        else if (clients.apiLimits && body.apiPrior) {
          // Preview only. The run still uses the larger of persisted and
          // service-side counters and must match the approved budget stamp.
          const used = {}
          for (const { provider } of spec.steps) {
            const count = body.apiPrior[provider]
            if (Number.isSafeInteger(count) && count > 0) used[provider] = count
          }
          attempt = { dispatch: createApiDispatch(clients, { ...spec, used }) }
        }
        if (budgetPaths.includes(url) !== !!spec.limits)
          throw Error(
            spec.language === 'en'
              ? 'Use the dedicated task budget endpoint.'
              : '请通过任务预算专用接口运行。',
          )
        budget = prepareTaskBudget(spec, clients, attempt?.dispatch)
        if (spec.limits) {
          if (url === '/api/budget-preview')
            return json(200, {
              budget: budget.preview,
              stamp: budget.stamp,
              policies: budget.plannedPolicies,
            })
          // Legacy call-count-only clients have no price or per-step quote.
          // Never allow an unstamped monetary approval to silently change.
          const pinned =
            body.executionDetails === true ||
            body.budgetStamp !== undefined ||
            spec.limits.usd !== undefined ||
            !!spec.tokenLimit
          if (pinned && body.budgetStamp !== budget.stamp)
            return json(409, {
              error:
                spec.language === 'en'
                  ? 'Prices, output limits or task settings changed. Refresh the app and approve the updated budget. No calls were made.'
                  : '报价、输出上限或任务设置已变化，请刷新页面后重新确认预算。本次未调用模型。',
            })
        } else {
          if (body.catalogPins) {
            const check = reviewedQuote(clients.quote, body.catalogPins, spec.language)
            checkCatalog = () => {
              for (const step of spec.steps.slice(spec.resume?.length ?? 0))
                if (step.provider === 'openrouter' && Object.hasOwn(body.catalogPins, step.model))
                  check(step.model)
            }
            checkCatalog()
          }
          if ((url === '/api/resume-relay') !== !!spec.resume) throw Error('请指定待恢复的接力。')
          if ((url === '/api/resume-team') !== !!spec.resumeTeam)
            throw Error(spec.language === 'en' ? 'Select a saved team task.' : '请指定待恢复的协作任务。')
          if (!spec.resumeTeam && (url === '/api/blind-review') !== !!spec.team?.blind)
            throw Error('请选择匿名互评。')
          if (url === '/api/live-budget' && !spec.team?.callBudget) throw Error('请指定实时讨论的调用预算。')
          if (url === '/api/live' && !spec.team?.live) throw Error('请选择实时讨论。')
          if (url === '/api/discussion' && !spec.team?.rounds) throw Error('请选择讨论轮数。')
          if (url === '/api/workflow' && !spec.team && !spec.tokenLimit) throw Error('请选择协作方式。')
        }
      }
    } catch (error) {
      return json(url === '/api/budget-preview' ? 200 : 400, { error: error.message })
    }
    if (updates && url === '/api/updates') {
      try {
        const review = !busy() && workspace.hasPending()
        const signingIn = clients.loginPending?.()
        const status = updates.request(body, busy() || review || !!setup?.busy() || signingIn)
        const reason = review ? 'review' : signingIn ? 'login' : undefined
        return json(200, reason && status.error === 'busy' ? { ...status, error: reason } : status)
      } catch {
        return json(400, { error: 'Invalid update request.' })
      }
    }
    if (network) {
      if (res.destroyed) return
      const controller = new AbortController()
      const cancel = () => controller.abort()
      res.once('close', cancel)
      server.once('shutdown', cancel)
      try {
        const reply = await clients.configureApi(
          networkId,
          body,
          busy() || updates?.installing(),
          controller.signal,
        )
        if (res.destroyed) return
        if (
          reply.location &&
          (controller.signal.aborted || body.revision !== clients.apiSettings(networkId).settings.revision)
        )
          throw apiError('stale')
        return json(200, reply)
      } catch (error) {
        if (res.destroyed) return
        const safe = error instanceof ConnectionError
        const code = safe ? error.code : 'invalid'
        return json(['busy', 'stale'].includes(code) ? 409 : 400, {
          code,
          error: safe ? error.message : '模型 API 设置无效。',
          ...clients.apiSettings(networkId),
        })
      } finally {
        res.off('close', cancel)
        server.off('shutdown', cancel)
      }
    }
    if (updates?.installing()) return json(409, { error: 'Concentus is restarting.' })
    // Board reads, comments, and cancellation stay available during a turn.
    // Only model calls acquire the same exclusive lock as other paid jobs.
    if (boards && url === '/api/board') return json(200, await boards.handle(body))
    if (url === '/api/reply') {
      const { ticket, output } = body ?? {}
      if (
        output !== null &&
        (typeof output !== 'string' || !output.trim() || Buffer.byteLength(output) > 1024 * 1024)
      )
        return json(400, { error: '请提交非空且不超过 1 MiB 的回复。' })
      const accept = pending.get(ticket)
      if (!accept) return json(409, { error: '此步骤已结束。' })
      pending.delete(ticket)
      accept(output)
      return json(200, { ok: true })
    }
    if (url === '/api/clients/refresh') {
      if (
        ['codex', 'agy', 'qwencli', 'gemini', 'claude', 'ollama'].includes(body?.client) &&
        Object.keys(body).length === 1
      )
        return clientList(true, true, body.client)
      if (typeof body?.accounts !== 'boolean' || Object.keys(body).length !== 1)
        return json(400, { error: '刷新参数无效。' })
      return clientList(true, body.accounts)
    }
    if (url === '/api/clients/setup') {
      try {
        const code =
          (busy() || clients.loginPending?.()) && body?.action !== 'cancel'
            ? 409
            : await setup.request(body, (force) => clients.discover(force))
        if (code === 200) return json(code, { ok: true })
        return json(code, { error: code === 400 ? '客户端安装参数无效。' : '请刷新客户端状态后再试。' })
      } catch {
        return json(503, { error: '检测失败，请稍后刷新。' })
      }
    }
    if (url === '/api/qwen-login' || url === '/api/browser-login') {
      const browser = url === '/api/browser-login'
      const switching = browser || body?.action !== 'open'
      if (switching && busy()) return json(409, { error: '本机正在处理其他请求，请稍后再试。' })
      if (switching) exclusive = true
      try {
        const code = await (browser ? clients.browserLogin(body) : clients.qwenLogin(body)).catch(() => 503)
        if (code === 409) return json(code, { error: '本机正在处理其他请求，请稍后再试。' })
        if (code === 429) return json(code, { error: '请稍后再试。' })
        return json(
          code,
          code === 200 ? { ok: true } : { error: '无法启动登录，请检查客户端和终端是否可用。' },
        )
      } finally {
        if (switching) exclusive = false
      }
    }
    if (url === '/api/login') {
      if (busy()) return json(409, { error: '本机正在处理其他请求，请稍后再试。' })
      if (typeof body?.provider !== 'string' || Object.keys(body).length !== 1)
        return json(400, { error: '此来源不支持客户端登录。' })
      if (Date.now() - lastLogin < 3000) return json(429, { error: '请稍后再试。' })
      lastLogin = Date.now()
      exclusive = true
      try {
        const target = await clients.openLogin(body?.provider)
        return json(200, { ok: true, ...(target === 'terminal' && { terminal: true }) })
      } catch {
        return json(400, { error: '无法启动登录，请检查客户端和终端是否可用。' })
      } finally {
        exclusive = false
      }
    }

    // Stopping a sync or revoking all optional access must work even while
    // a task or manual refresh owns the service. Never release its lock.
    if (
      url === '/api/catalog' &&
      (body?.action === 'stopSync' ||
        (body?.action === 'settings' &&
          body.auto === false &&
          body.accounts === false &&
          body.icons === false &&
          Object.keys(body).length === 4))
    ) {
      try {
        return json(200, await library.action(body))
      } catch (e) {
        return json(400, { error: e instanceof ConnectionError ? e.message : '无法更新模型库。' })
      }
    }
    const channel = body?.taskRunId !== undefined || body?.taskChannel !== undefined
    const concurrent = spec && channel
    if (exclusive || (!concurrent && url !== '/api/workspace' && busy()))
      return json(409, { error: '本机正在处理其他请求，请稍后再试。' })
    function register(run) {
      const status = streams.open(body, run)
      if (status !== 200)
        return json(status, {
          error:
            body.language === 'en'
              ? 'This task is already active or the queue is full. Try again later.'
              : '任务已在运行或队列已满，请稍后重试。',
        })
      return json(200, { accepted: true, replay: 1 })
    }
    if (url === '/api/workspace') {
      const stream = ['develop', 'develop-v2'].includes(body?.action) && body.stream === true
      if (stream && channel) {
        // Use short reads here too. Six long workspace connections could
        // otherwise block Stop, reconciliation and ordinary task updates.
        const { taskRunId, taskChannel, ...request } = body
        return register(async ({ signal, emit }) => {
          try {
            const result = await workspace.handle(request, signal, (progress) => emit({ progress }))
            return { result }
          } catch (error) {
            return { error: workspace.message(error, request.language) }
          }
        })
      }
      // Warming local weights does not take the task lock or delay Run.
      const warm = body?.action === 'warm' || body?.action === 'preview'
      if (!warm) workspaceCount++
      const controller = new AbortController()
      const cancel = () => controller.abort()
      res.once('close', cancel)
      server.once('shutdown', cancel)
      const job = ['run', 'develop', 'develop-v2'].includes(body?.action) && pool.open(controller.signal)
      function send(status, event) {
        if (res.destroyed) return
        if (!res.headersSent) return json(status, event)
        res.end(JSON.stringify(event) + '\n')
      }
      function progress(event) {
        if (res.destroyed) return
        if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
        res.write(JSON.stringify({ progress: event }) + '\n')
      }
      try {
        const signal = warm
          ? AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
          : controller.signal
        const run = () => workspace.handle(body, signal, stream ? progress : undefined)
        const result = await (job ? job.run(run) : run())
        send(200, stream ? { result } : result)
      } catch (error) {
        send(error?.status === 409 ? 409 : body?.action === 'preview' ? 200 : 400, {
          error: workspace.message(error, body?.language),
        })
      } finally {
        res.off('close', cancel)
        server.off('shutdown', cancel)
        if (job) job.close()
        if (!warm) workspaceCount--
      }
      return
    }
    if (url === '/api/catalog') {
      exclusive = true
      try {
        return json(200, await library.action(body))
      } catch (e) {
        return json(400, { error: e instanceof ConnectionError ? e.message : '无法更新模型库。' })
      } finally {
        exclusive = false
      }
    }
    if (url === '/api/connect' || url === '/api/disconnect') {
      const provider = body?.provider
      if (url === '/api/connect' && ['pangu', 'openwebui'].includes(provider)) {
        if (Date.now() - (attempts.get(provider) ?? 0) < 3000)
          return json(429, { error: '登录尝试过于频繁，请等几秒后重试。' })
        attempts.set(provider, Date.now())
      }
      exclusive = true
      try {
        const client =
          url === '/api/connect' ? await clients.connect(body) : await clients.disconnect(provider)
        return json(200, {
          client: library && url === '/api/connect' ? await library.afterConnect(client) : client,
        })
      } catch (error) {
        return json(400, {
          error: error instanceof ConnectionError ? error.message : '连接操作失败，请检查账号和服务状态。',
          ...(error instanceof ConnectionError && error.reviewKey && { reviewKey: error.reviewKey }),
        })
      } finally {
        exclusive = false
      }
    }
    if (concurrent) {
      // A second participant can go stale while the first waits. Recheck the
      // entire approved plan once at admission, before spending on *any* step.
      // The original per-call ledger stays in force throughout the task.
      if (attempt || budget || checkCatalog) {
        const verifyMaterials = checkMaterials
        let admitted = false,
          refused
        checkMaterials = () => {
          verifyMaterials?.()
          if (admitted) return
          if (refused) throw refused
          try {
            attempt?.verifyRoutes()
            checkCatalog?.()
            const revised = prepareTaskBudget(spec, clients, attempt?.dispatch)
            if (revised?.stamp !== budget?.stamp)
              throw Error(
                spec.language === 'en'
                  ? 'Prices, limits or connections changed in the queue. Review this task again.'
                  : '排队期间报价、限额或连接已变化，请重新确认任务。',
              )
            admitted = true
          } catch (error) {
            refused = error
            throw error
          }
        }
      }
      return register(run)
    }
    // Old clients use a single stream without a job handle. Keep their
    // original disconnect, exclusion and retry behaviour unchanged.
    exclusive = true
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.on('close', cancel)
    server.once('shutdown', cancel)
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
    try {
      await run({ signal: controller.signal, emit: (event) => res.write(JSON.stringify(event) + '\n') })
      res.end('{"finished":true}\n')
    } catch {
      if (!res.destroyed) res.destroy()
    } finally {
      controller.abort()
      server.off('shutdown', cancel)
      exclusive = false
    }

    async function run({ signal, emit: send, job }) {
      attempt?.commit?.()
      const emit = (event) =>
        send(attempt?.used && event.delta === undefined ? { ...event, apiCalls: attempt.used } : event)
      // Only the browser that received this one-use ticket may complete a manual step.
      const manual = async (index, webPrompt) => {
        signal.throwIfAborted()
        const ticket = randomUUID()
        const { promise, resolve, reject } = Promise.withResolvers()
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        pending.set(ticket, resolve)
        if (job) job.manual++
        try {
          emit({ index, status: 'handoff', webPrompt, ticket })
          return await promise
        } finally {
          pending.delete(ticket)
          if (job) job.manual--
          signal.removeEventListener('abort', abort)
        }
      }
      await execute(spec, {
        apiDispatch: attempt?.dispatch,
        checkMaterials,
        recoveryPass:
          desktopKey && process.env.CONCENTUS_OFFLINE === '1'
            ? process.env.CONCENTUS_RECOVERY_PASS
            : undefined,
        executionDetails: body.executionDetails === true,
        // Browser-managed relays and workflows also use the single-call route.
        streamAnswers: body.streamAnswers === true && body.handoff !== true,
        invoke: clients.invoke,
        quote: reviewedQuote(clients.quote, body.catalogPins, spec.language),
        budget,
        signal,
        emit,
        manual,
        resources,
      })
    }
  })
  server.once('shutdown', () => {
    streams.close()
    void setup?.close()
    updates?.close()
    boards?.close()
    workspace.close()
    library?.close()
    void clients.clear?.()
  })
  return server
}
