import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { parseAnalysis, parseRouter } from './feeds.mjs'
import { assemble, nextDirectory } from './library.mjs'
import { ConnectionError } from './errors.mjs'
import { networkProfile } from './network-profile.mjs'
import { createNetworkActivity } from './network-activity.mjs'
import routes from '../shared/routes.json' with { type: 'json' }

const day = 86400000
const hour = 3600000
const maxBytes = 8 * 1024 * 1024
const routerURL = 'https://openrouter.ai/api/v1/models'
const backupURL = 'https://raw.githubusercontent.com/Riro-deddo/Concentus/catalog/router.json'
const aaURL = 'https://artificialanalysis.ai/api/v2/language/models/free'
const validKey = (key) => typeof key === 'string' && /^[\x21-\x7e]{8,4096}$/.test(key)
class StatusError extends Error {
  constructor(status) {
    super()
    this.status = status
  }
}

async function jsonRequest(fetchImpl, url, signal, key) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: key ? { 'x-api-key': key, Accept: 'application/json' } : { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  })
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new StatusError(response.status)
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw Error('目录过大')
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString()
  if (key && body.includes(key)) throw Error('响应异常')
  return JSON.parse(body)
}

async function fetchAnalysis(fetchImpl, signal, key) {
  const data = []
  let total, version, pageSize
  for (let page = 1; page <= 25; page++) {
    const json = await jsonRequest(fetchImpl, aaURL + '?page=' + page, signal, key)
    const p = json.pagination
    total ??= p?.total_pages
    pageSize ??= p?.page_size
    version ??= json.intelligence_index_version
    if (
      !Number.isFinite(json.intelligence_index_version) ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > 25 ||
      p?.page !== page ||
      p.total_pages !== total ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      p.page_size !== pageSize ||
      json.data?.length > pageSize ||
      (page < total && json.data?.length !== pageSize) ||
      p.has_more !== page < total ||
      version !== json.intelligence_index_version ||
      !Array.isArray(json.data) ||
      !json.data.length ||
      json.data.length > 1000 ||
      json.error
    )
      throw Error('评测分页不完整')
    data.push(...json.data)
    if (page === total) break
  }
  const result = parseAnalysis({ data, intelligence_index_version: version })
  if (result.models.length < 30 || JSON.stringify(result).includes(key)) throw Error('未获取到完整榜单')
  return result
}

// Validate the same shape at both trust boundaries. GitHub can supply only
// public metadata, never an endpoint, a prompt, a credential or a score.
function readModels(items, local) {
  if (!Array.isArray(items) || items.length > 10000) throw Error()
  if (!items.length) return []
  // Our cache and the backup store numeric USD per million. Division must
  // not coerce empty strings, arrays or booleans into a free offer.
  function perToken(n) {
    if (!Number.isFinite(n) || n < 0) return null
    const price = n / 1e6
    return n > 0 && price === 0 ? null : price
  }
  const models = parseRouter({
    data: items.map((m) => ({
      id: m.id,
      name: m.name,
      canonical_slug: m.canonical,
      created: m.created,
      context_length: m.context,
      top_provider: { max_completion_tokens: m.outputLimit },
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      pricing: {
        prompt: perToken(m.inputPrice),
        completion: perToken(m.outputPrice),
      },
      expiration_date: m.expires,
      is_open_weight: m.open,
      benchmarks: local ? { artificial_analysis: { intelligence_index: m.score } } : undefined,
    })),
  })
  if (models.length !== items.length) throw Error()
  return models
}
function iso(value, now) {
  const n = Date.parse(value)
  if (!Number.isFinite(n) || n > now + 300000) throw Error()
  return new Date(n).toISOString()
}
function localState(file, now) {
  if (file.schema !== 1) throw Error()
  const { directory: d, analysis: a } = file
  let directory = null,
    analysis = null
  if (d) {
    const models = readModels(d.models, true)
    if (models.length < 50) throw Error()
    const removed = readModels(d.removed, true)
      .map((m, i) => ({ ...m, removedAt: d.removed[i].removedAt }))
      .filter(
        (m) =>
          Number.isFinite(m.removedAt) &&
          now - m.removedAt < 30 * day &&
          !models.some((row) => row.id === m.id),
      )
    directory = {
      models,
      removed,
      at: iso(d.at, now),
      ratingsAt: d.ratingsAt ? iso(d.ratingsAt, now) : null,
      source: d.source === 'github' ? 'github' : 'openrouter',
      changes: null,
    }
  }
  if (a) {
    const valid = parseAnalysis({
      intelligence_index_version: Number(a.version),
      data: a.models.map((m) => ({
        slug: m.slug,
        model_creator: { name: m.creator },
        name: m.name + (m.effort ? ' (' + m.effort + ')' : ''),
        evaluations: { artificial_analysis_intelligence_index: m.score },
      })),
    })
    if (valid.models.length < 30) throw Error()
    analysis = { ...valid, at: iso(a.at, now) }
  }
  return {
    directory,
    analysis,
    auto: file.auto !== false,
    accounts: file.accounts !== false,
    icons: file.icons !== false,
  }
}

export function createCatalog({
  fetchImpl = globalThis.fetch,
  routerFetch = fetchImpl,
  localIcons = () => false,
  now = Date.now,
  file = fileURLToPath(new URL('../.concentus/catalog-v1.json', import.meta.url)),
  policyFile,
  activity = createNetworkActivity(),
  key = '',
  offline = false,
  iconCache,
} = {}) {
  let state = { directory: null, analysis: null, auto: true, accounts: true, icons: true }
  // Only a live, complete official feed may authorize a spending limit.
  // Local snapshots and mirrors remain useful for browsing and estimates.
  const quotes = new WeakMap()
  let organizations = new Map()
  let keyType = validKey(key) ? 'env' : null
  if (!keyType) key = ''
  let busy = null,
    interval,
    closed = false,
    checkedAt = null,
    lastManual = -Infinity,
    issues = [],
    retry = 0,
    diskIssue = ''
  let modelsRefresh = async () => {}
  let controller = new AbortController()
  let syncNumber = 0
  let syncSource
  const stoppedByUser = new Error('Catalog sync stopped')
  let conflicts = () => false
  const legacyPath = file && file + '.network.json'
  const permissionsPath = policyFile ?? legacyPath
  let accessRevision = randomUUID()
  let ratingGeneration = randomUUID()
  let permissions = networkProfile(permissionsPath)
  let policyBlocked = false
  let policyReview
  const disabled = { auto: false, icons: false, accounts: false }
  const validOptions = (value) =>
    value && ['auto', 'accounts', 'icons'].every((field) => typeof value[field] === 'boolean')
  function blockBackground() {
    permissions = networkProfile(permissionsPath)
    policyBlocked = true
    policyReview = randomUUID()
    accessRevision = randomUUID()
    state = { ...state, ...disabled }
    iconCache?.cancel()
    controller.abort()
  }
  function checkPermissions() {
    if (permissions.changed()) blockBackground()
    return !policyBlocked
  }
  function networkRevision() {
    checkPermissions()
    return accessRevision
  }
  function networkSummary() {
    const revision = networkRevision()
    return {
      networkRevision: revision,
      ...(!policyBlocked && {
        saved: { auto: state.auto, accounts: state.accounts, icons: state.icons },
      }),
      auto: state.auto && !offline,
      accounts: state.accounts && !offline,
      icons: state.icons && !offline && !!iconCache,
      iconsAvailable: !!iconCache,
      localOnly: localIcons(),
      offline,
      policyBlocked,
      ratings: !!key,
      syncing: !!busy,
      ...(busy && { syncNumber, syncSource, stopping: controller.signal.aborted }),
    }
  }
  const mayFetchIcons = () => !closed && !offline && checkPermissions() && state.icons && !localIcons()
  // Consent is independent of the downloadable catalog. A damaged cache
  // cannot silently opt the user back in. Migrate legacy opt-outs once.
  function loadPermissions(cache, damaged) {
    permissions = networkProfile(permissionsPath)
    function unavailable() {
      if (policyFile && permissions.missing()) {
        // Do not let a damaged legacy opt-out turn into a fresh grant in
        // another installation. A concurrent writer always wins this race.
        try {
          permissions.write({ schema: 1, ...disabled })
        } catch {
          // Unwritable settings still disable background work in this service.
        }
      }
      blockBackground()
    }
    try {
      if (permissions.missing()) {
        // Browser ZIP releases share one user's policy. Read only the current
        // installation's old sidecar on first migration, never other profiles.
        const legacy =
          policyFile && legacyPath && legacyPath !== permissionsPath
            ? networkProfile(legacyPath).read()
            : undefined
        if (legacy !== undefined) {
          if (legacy?.schema !== 1 || !validOptions(legacy)) return unavailable()
          permissions.write({ schema: 1, auto: legacy.auto, accounts: legacy.accounts, icons: legacy.icons })
        } else {
          if (damaged || cache?.networkPolicy || (cache && !validOptions(cache))) return unavailable()
          if (!cache || (cache.auto && cache.accounts && cache.icons)) return
          permissions.write({ schema: 1, auto: cache.auto, accounts: cache.accounts, icons: cache.icons })
        }
      }
      const policy = permissions.read()
      if (policy?.schema !== 1 || !validOptions(policy)) return unavailable()
      state = { ...state, auto: policy.auto, accounts: policy.accounts, icons: policy.icons }
    } catch {
      unavailable()
    }
  }
  async function save() {
    if (!file) return
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const data = { schema: 1, ...state }
      if (!permissions.missing() || policyBlocked) {
        // Older versions must not silently resume background work either.
        Object.assign(data, disabled, { networkPolicy: true })
      }
      await writeFile(temp, JSON.stringify(data), { mode: 0o600 })
      await rename(temp, file)
      diskIssue = ''
    } catch {
      diskIssue = '本地缓存写入失败，本次更新仅在内存中有效。'
      await rm(temp, { force: true }).catch(() => {})
    }
  }
  const due = () => {
    const d = state.directory
    const needs = !d || d.source === 'github' || (key && !state.analysis)
    const last = Math.min(Date.parse(d?.at), key ? Date.parse(state.analysis?.at) : Infinity)
    return retry || (needs ? 0 : last + day)
  }
  const snapshot = () => {
    checkPermissions()
    const { directory: d, analysis: a } = state
    const useAA = key ? a : !d?.ratingsAt ? a : null
    return {
      auto: state.auto && !offline,
      networkRevision: accessRevision,
      ...(policyBlocked && { policyBlocked: true, policyReview }),
      accounts: state.accounts && !offline,
      offline,
      keyType,
      syncing: !!busy,
      checkedAt,
      nextAt: !offline && state.auto ? new Date(Math.max(now(), due())).toISOString() : null,
      directoryAt: d?.at ?? null,
      source: d?.source ?? 'builtin',
      changes: d?.changes ?? null,
      ratingsAt: useAA?.at ?? d?.ratingsAt ?? null,
      version: useAA?.version ?? null,
      issues: [
        ...issues,
        diskIssue,
        policyBlocked && '后台联网设置已更改或无法读取，自动同步已暂停。请核对后重新保存。',
      ].filter(Boolean),
      ...(iconCache && {
        iconSync: { enabled: state.icons && !offline, localOnly: localIcons(), ...iconCache.status() },
      }),
      items: assemble(d, useAA, new Date(now()).toISOString().slice(0, 10)),
    }
  }

  async function updateDirectory(signal, manual) {
    const cause = manual ? 'manual' : 'background'
    const old = state.directory
    const time = now()
    const at = new Date(time).toISOString()
    try {
      const publicFeed = await jsonRequest(
        routerFetch === fetchImpl
          ? (url, init) => activity.run('catalog', 'openrouter', 'current', cause, () => fetchImpl(url, init))
          : (url, init) => routerFetch(url, init, manual),
        routerURL,
        signal,
      )
      const models = parseRouter(publicFeed)
      const next = nextDirectory(old, models, 'openrouter', at, time)
      const rates = new Map()
      const source = new Map()
      for (const entry of publicFeed.data) {
        if (entry?.id) source.set(entry.id, source.has(entry.id) ? null : entry)
      }
      for (const { id, context, inputPrice, outputPrice, outputLimit, expires } of models) {
        const entry = source.get(id)
        if (
          !context ||
          inputPrice === null ||
          outputPrice === null ||
          !Array.isArray(entry?.supported_parameters) ||
          !entry.supported_parameters.includes('max_tokens')
        )
          continue
        // Unsupported extra fees must not be treated as zero. Media and
        // search rates do not apply to our single plain-text prompt.
        if (
          Object.entries(entry.pricing).some(([key, value]) => {
            if (
              [
                'prompt',
                'completion',
                'image',
                'audio',
                'web_search',
                'image_token',
                'image_output',
                'audio_output',
              ].includes(key)
            )
              return false
            if (typeof value !== 'string' && typeof value !== 'number') return true
            if (!/^\d+(?:\.\d+)?(?:e[+-]?\d{1,2})?$/i.test(String(value))) return true
            if (key === 'input_cache_read') return Number(value) * 1e6 > inputPrice
            return Number(value) !== 0
          })
        )
          continue
        rates.set(id, { model: id, context, inputPrice, outputPrice, outputLimit, expires })
      }
      quotes.set(next, rates)
      // Only public model authors can initiate a lookup. Organization IDs
      // assist verification for this sync and never enter the shared directory.
      organizations = new Map()
      const allowed = new Set(models.map((m) => m.id))
      for (const entry of publicFeed.data) {
        if (!allowed.has(entry?.id) || typeof entry.hugging_face_id !== 'string') continue
        const org = /^([a-z0-9_-]{1,64})\//i.exec(entry.hugging_face_id)?.[1]
        if (org) organizations.set(entry.id.split('/')[0].toLowerCase(), org)
      }
      if (next.ratingsAt !== at) issues.push('公开评分不完整，已保留匹配版本的上次评分。')
      return next
    } catch (error) {
      if (signal.aborted || !checkPermissions()) return old
      if (['external', 'stale', 'reviewing', 'corrupt'].includes(error.code)) {
        issues.push('公开目录无法更新，已保留现有模型。')
        return old
      }
      try {
        const backup = await jsonRequest(
          (url, init) => activity.run('backup', 'github', 'independent', cause, () => fetchImpl(url, init)),
          backupURL,
          signal,
        )
        const date = iso(backup.date, time)
        if (
          backup.schema !== 1 ||
          time - Date.parse(date) > 7 * day ||
          (old && Date.parse(date) <= Date.parse(old.at))
        )
          throw Error()
        const next = nextDirectory(old, readModels(backup.models, false), 'github', date, time)
        issues.push('OpenRouter 暂不可用，已使用 GitHub 备用目录。备用目录不提供评分。')
        return next
      } catch {
        issues.push('公开目录无法更新，已保留现有模型。')
        return old
      }
    }
  }
  async function updateAnalysis(signal, manual) {
    if (!key) return state.analysis
    try {
      const a = await fetchAnalysis(
        (url, init) => {
          checkPermissions()
          signal.throwIfAborted()
          return activity.run('ratings', 'analysis', 'independent', manual ? 'manual' : 'background', () =>
            fetchImpl(url, init),
          )
        },
        signal,
        key,
      )
      if (a.models.length < (state.analysis?.models.length ?? 0) * 0.75) throw Error()
      return { ...a, at: new Date(now()).toISOString() }
    } catch (e) {
      const reason = [401, 403].includes(e.status)
        ? '请检查密钥和权限'
        : e.status === 429
          ? '请求达到限额'
          : '数据暂不可用'
      issues.push('Artificial Analysis 同步失败，' + reason + '。保留上次结果或使用公开评分。')
      return state.analysis
    }
  }
  async function perform(force) {
    controller = new AbortController()
    const { signal } = controller
    issues = []
    checkedAt = new Date(now()).toISOString()
    const [directory, analysis] = await Promise.all([
      updateDirectory(signal, force),
      !force && state.analysis && now() - Date.parse(state.analysis.at) < day
        ? state.analysis
        : updateAnalysis(signal, force),
      state.accounts ? modelsRefresh(undefined, force).catch(() => issues.push('账号模型发现失败。')) : null,
    ])
    if (closed || signal.aborted || !checkPermissions()) return
    const updated = directory !== state.directory && directory?.source === 'openrouter'
    state = { ...state, directory, analysis }
    retry = issues.length ? now() + hour : 0
    await save()
    if (!signal.aborted && updated && mayFetchIcons() && (force || state.auto))
      void iconCache?.refresh(directory.models, organizations, mayFetchIcons, force)
  }
  function refresh(force = false) {
    if (closed || offline || !checkPermissions()) return Promise.resolve()
    if (busy) return busy
    if (!force && (!state.auto || now() < due())) return Promise.resolve()
    syncNumber++
    syncSource = force ? 'manual' : 'background'
    busy = perform(force)
      .catch(() => {
        issues.push('同步未完成，稍后会重试。')
        retry = now() + hour
      })
      .finally(() => {
        busy = null
      })
    return busy
  }
  async function action(input) {
    const fail = (msg) => {
      throw new ConnectionError(msg)
    }
    if (offline) fail('已禁用联网更新。')
    const allowed = checkPermissions()
    const { action, auto = state.auto, accounts = state.accounts, apiKey, icons = state.icons } = input ?? {}
    if (action === 'stopSync') {
      // Cancel only the observed job. A stale tab cannot stop a later refresh
      // or replace the saved policy. Do not immediately requeue overdue work.
      if (
        Object.keys(input).length !== 3 ||
        !busy ||
        input.networkRevision !== accessRevision ||
        input.syncNumber !== syncNumber
      )
        fail('本次目录同步已结束，请刷新状态。')
      if (!controller.signal.aborted) {
        controller.abort(stoppedByUser)
        if (due() <= now()) retry = now() + hour
      }
      return networkSummary()
    }
    if (
      !input ||
      !Object.hasOwn({ refresh: 1, settings: 1, key: 1, clearKey: 1 }, action) ||
      typeof action !== 'string'
    )
      fail('无效的更新操作。')
    const fields = action === 'settings' ? ['auto', 'accounts', 'icons'] : action === 'key' ? ['apiKey'] : []
    if (
      Object.keys(input).some(
        (k) =>
          k !== 'action' &&
          !fields.includes(k) &&
          !(action === 'settings' && ['policyReview', 'networkRevision'].includes(k)),
      )
    )
      fail('更新参数不正确。')
    if (action === 'refresh' && busy) {
      const approved = accessRevision
      const { signal } = controller
      await busy
      if (!allowed || approved !== networkRevision()) fail('后台联网设置已更改，本次同步已停止。')
      if (signal.reason === stoppedByUser) fail('本次目录同步已停止。')
      return snapshot()
    }
    const pause = action === 'settings' && !auto && !accounts && !icons
    if (busy && !pause) fail('正在同步，请稍后再修改设置。')
    if (!allowed && action !== 'settings' && action !== 'clearKey')
      fail('后台联网设置已更改或无法读取，自动同步已暂停。请核对后重新保存。')
    if (action === 'settings') {
      if (!fields.some((name) => Object.hasOwn(input, name))) fail('请检查自动更新选项。')
      if ([auto, accounts, icons].some((option) => typeof option !== 'boolean')) fail('请检查自动更新选项。')
      // A form opened before another service's change cannot restore access.
      // Closing all three routes is always safe, even from a stale window.
      if (
        (policyBlocked && !fields.every((field) => Object.hasOwn(input, field))) ||
        (!pause &&
          (input.policyReview !== policyReview ||
            (input.networkRevision !== undefined && input.networkRevision !== accessRevision)))
      )
        fail('后台联网设置已更改或无法读取，自动同步已暂停。请核对后重新保存。')
      try {
        permissions.write({ schema: 1, auto, accounts, icons })
      } catch {
        blockBackground()
        throw new ConnectionError('无法保存后台联网设置，本次会话已暂停自动同步。')
      }
      policyBlocked = false
      policyReview = undefined
      accessRevision = randomUUID()
      if (pause) controller.abort()
      const startAccounts = accounts && !state.accounts
      const startIcons = auto && icons && (!state.icons || !state.auto)
      state = { ...state, auto, accounts, icons }
      if (!auto || !icons) iconCache?.cancel()
      await save()
      if (
        startIcons &&
        state.auto &&
        mayFetchIcons() &&
        state.directory?.source === 'openrouter' &&
        now() < due()
      )
        void iconCache?.refresh(state.directory.models, organizations, mayFetchIcons)
      if (startAccounts && state.accounts && checkPermissions()) await modelsRefresh().catch(() => {})
      if (auto) void refresh()
    } else if (action === 'clearKey') {
      key = ''
      ratingGeneration = randomUUID()
      keyType = null
      state = { ...state, analysis: null }
      issues = issues.filter((i) => !i.startsWith('Artificial Analysis'))
      await save()
    } else {
      if (action === 'key') {
        if (typeof apiKey !== 'string' || !validKey(apiKey.trim()))
          fail('请输入有效的 Artificial Analysis API Key。')
        if (conflicts(apiKey.trim())) fail('请使用独立的 Artificial Analysis 评分密钥。')
        key = apiKey.trim()
        ratingGeneration = randomUUID()
        keyType = 'session'
      } else if (now() - lastManual < 30000) fail('刚刚检查过更新，请稍后再试。')
      lastManual = now()
      const approved = accessRevision
      const current = refresh(true)
      const { signal } = controller
      await current
      if (approved !== networkRevision()) fail('后台联网设置已更改，本次同步已停止。')
      if (signal.reason === stoppedByUser) fail('本次目录同步已停止。')
    }
    return snapshot()
  }
  return {
    snapshot,
    activity,
    networkRevision,
    networkSummary,
    ratingRevision: () => ratingGeneration,
    hasRatingKey: () => !!key,
    containsRatingKey: (text, host) => !!key && text.includes(host ? key.toLowerCase() : key),
    checkRatingKey(fn) {
      conflicts = fn
    },
    images: () => iconCache?.images() ?? [],
    quote(model) {
      const directory = state.directory
      const rate = quotes.get(directory)?.get(model)
      const time = now()
      if (
        !rate ||
        closed ||
        offline ||
        time < Date.parse(directory.at) ||
        time - Date.parse(directory.at) >= day
      )
        return
      if (rate.expires && rate.expires <= new Date(time).toISOString().slice(0, 10)) return
      return { ...rate }
    },
    discoverAccounts: () => checkPermissions() && state.accounts && !offline && !closed,
    action,
    refresh,
    retiredRouterModels() {
      const directory = state.directory
      if (!directory) return []
      const today = new Date(now()).toISOString().slice(0, 10)
      const retired = new Set(directory.removed.map((m) => m.id))
      for (const { router } of routes.models) if (router) retired.add(router)
      for (const { id, expires } of directory.models) {
        if (expires && expires <= today) retired.add(id)
        else retired.delete(id)
      }
      return [...retired]
    },
    routerModels: () =>
      state.directory?.models
        .filter((m) => !m.expires || m.expires > new Date(now()).toISOString().slice(0, 10))
        .map((m) => m.id) ?? [],
    async afterConnect(client) {
      // A network-aware connection only lists models on explicit request or its own schedule.
      if (
        !client.apiStatus &&
        client.canDiscover &&
        checkPermissions() &&
        state.accounts &&
        !offline &&
        !closed
      ) {
        const list = await modelsRefresh(client.id).catch(() => [])
        return list?.[0] ?? client
      }
      return client
    },
    async start(discover, loaded) {
      if (discover) modelsRefresh = discover
      if (file || policyFile) {
        let cache,
          damaged = false
        if (file) {
          try {
            if ((await stat(file)).size > maxBytes) throw Error()
            cache = JSON.parse(await readFile(file, 'utf8'))
            state = localState(cache, now())
          } catch (e) {
            if (e.code !== 'ENOENT') {
              damaged = true
              issues.push('无法读取本地缓存，已使用内置目录。')
            }
          }
        }
        loadPermissions(cache, damaged)
      }
      loaded?.()
      if (iconCache) await iconCache.load()
      if (closed || offline) return
      if (mayFetchIcons() && state.auto && state.directory?.source === 'openrouter' && now() < due())
        void iconCache?.refresh(state.directory.models, undefined, mayFetchIcons)
      void refresh()
      interval = setInterval(() => {
        void refresh()
        if (checkPermissions() && state.accounts && !closed) void modelsRefresh().catch(() => {})
      }, 60000)
      interval.unref()
    },
    close() {
      closed = true
      key = ''
      keyType = null
      clearInterval(interval)
      iconCache?.cancel()
      controller.abort()
    },
  }
}
