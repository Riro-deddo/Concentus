import cloud from './cloud.json' with { type: 'json' }
import { translator } from './language.mjs'
import { validModel } from './model-id.mjs'

export const clientsByProvider = {
  openai: ['codex'],
  anthropic: ['claude'],
  google: ['gemini', 'agy'],
  qwen: ['qwencli'],
}
const localClients = new Set(['ollama', ...Object.values(clientsByProvider).flat()])

const domestic = new Set([
  'deepseek',
  'zhipu',
  'moonshot',
  'qwen',
  'doubao',
  'siliconflow',
  'hunyuan',
  'qianfan',
  'minimax',
  'stepfun',
  'ling',
])

// Keep the publisher, tier, model size, and offer suffix. Only an unambiguous
// version or dated snapshot may change. An unknown series remains pinned.
function series(id) {
  const split = id.lastIndexOf('/') + 1
  const owner = id.slice(0, split)
  const [name, offer] = id.slice(split).split(':')
  // Normalize dated snapshots, but never infer a year for an MMDD release.
  const date = /-(?:(20\d\d)-?|(\d\d))?(\d\d)-?(\d\d)$/.exec(name)
  let snapshot = ''
  if (date) {
    const year = date[1] || (date[2] ? '20' + date[2] : '')
    const iso = (year || '2000') + '-' + date[3] + '-' + date[4]
    const time = Date.parse(iso)
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== iso) return null
    snapshot = year + date[3] + date[4]
  }
  const stem = date ? name.slice(0, date.index) : name
  const match = /^([a-z][a-z._-]*)(\d{1,2}(?:[.-]\d{1,2})*)(?=-|$)/i.exec(stem)
  if (!match && name === stem) return null
  const family = match ? match[1] + '#' + stem.slice(match[0].length) : stem
  return {
    key: owner + family + (date ? '-@' + snapshot.length : '') + (offer ? ':' + offer : ''),
    version: match ? match[2].split(/[.-]/).map(Number) : [],
    snapshot,
  }
}

function follows(current, candidate) {
  if (!current || candidate?.key !== current.key) return false
  // A delayed listing of an older release must not downgrade an existing slot.
  for (let i = 0; i < Math.max(current.version.length, candidate.version.length); i++) {
    const delta = (candidate.version[i] ?? 0) - (current.version[i] ?? 0)
    if (delta) return delta > 0
  }
  return !current.snapshot || candidate.snapshot > current.snapshot
}

function* routes(items) {
  for (const item of items) {
    const { provider, model, router } = item
    if (!Object.hasOwn(cloud, provider)) continue
    if (provider !== 'openrouter' && model) {
      yield { item, provider, model }
      for (const id of clientsByProvider[provider] ?? []) yield { item, provider: id, model }
    }
    const offer = router || (provider === 'openrouter' && model)
    if (offer) yield { item, provider: 'openrouter', model: offer }
  }
}

function step({ provider, model }, instruction) {
  return { provider, model, instruction }
}

function totalPrice({ inputPrice, outputPrice }) {
  if (![inputPrice, outputPrice].every((n) => Number.isFinite(n) && n >= 0)) return Infinity
  return inputPrice + outputPrice
}

// Catalog membership, confirmed access and explicit denial have different meanings.
function sessionCli(client) {
  return client?.status === 'installed' && (client.id === 'gemini' || client.id === 'qwencli')
}

// A successful response can prove access to one CLI model even when the
// program offers no account-status command. Never broaden that to its peers.
export function confirmedModels(client) {
  if (client.qwenBlocked || (!sessionCli(client) && !['ready', 'configured'].includes(client.status)))
    return []
  const unavailable = new Set([...(client.deniedModels ?? []), ...(client.retiredModels ?? [])])
  return (client.verifiedModels ?? []).filter(
    (id) => typeof id === 'string' && validModel.test(id) && !unavailable.has(id),
  )
}

export function modelAccess(client, model) {
  if (client?.retiredModels?.includes(model)) return 'retired'
  if (client?.deniedModels?.includes(model)) return 'denied'
  if (client?.verifiedModels?.includes(model)) return 'verified'
  if (client?.accountModels && !client.discoveryError && !client.accountModels.includes(model))
    return 'absent'
  if (client?.verifiedModels && localClients.has(client.id)) {
    if ((client.id === 'codex' || client.id === 'agy') && client.verifiedModels.length) return 'absent'
    return 'manual'
  }
  return 'unknown'
}

export function apiUnavailable(client) {
  if (!client || !Object.hasOwn(cloud, client.id)) return false
  const retryAt = client.retryAfter ?? client.apiStatus?.retryAt
  return !!(client.apiBlocked || client.apiStatus?.paused || Date.now() < retryAt)
}

export function chooseModel(slot, items, clients, today) {
  return chooseModelWithReason(slot, items, clients, 'zh', today).step
}

// Keep the explanation separate. Only the exact, reviewable step reaches a model.
export function chooseModelWithReason(
  slot,
  items,
  clients,
  language = 'zh',
  today = new Date().toISOString().slice(0, 10),
) {
  const t = translator(language)
  const accounts = new Map(clients.map((client) => [client.id, client]))
  const { policy = 'fixed', instruction, budget } = slot
  if (policy === 'fixed') {
    const client = accounts.get(slot.provider)
    if (apiUnavailable(client)) {
      const name = cloud[client.id].name
      if (client.apiStatus?.reason === 'credentials')
        throw Error(
          t(
            name + ' API 需要代理凭据。请在高级设置中重新输入。',
            name + ' API needs proxy credentials. Re-enter them in Advanced settings.',
          ),
        )
      throw Error(
        t(
          name + ' API 暂不可用。请在高级设置中检查连接和等待时间。',
          name + ' API is unavailable. Check the connection and wait time in Advanced settings.',
        ),
      )
    }
    const reason =
      modelAccess(client, slot.model) === 'denied'
        ? t(
            '上次调用被拒。确认后将用本次任务重新验证，可能产生费用。',
            'Access was denied. Confirm to retry with this task. Charges may apply.',
          )
        : client?.limitedModels?.includes(slot.model)
          ? t('此型号刚触发限流，仍按指定型号执行。', 'Recently rate limited. Using the pinned model.')
          : ''
    return { step: step(slot, instruction), reason }
  }
  if (!['latest', 'smart', 'value', 'domestic'].includes(policy)) throw Error('请选择有效的选模策略。')
  const value = policy === 'value'
  if (value && (!Number.isFinite(budget) || budget < 0)) throw Error('请填写非负的 OpenRouter 单价上限。')

  const original = (candidate) => candidate.provider === slot.provider && candidate.model === slot.model
  const choices = [...routes(items)]
  // A verified CLI-only model may have no public release date or provider route.
  if (
    policy === 'latest' &&
    !choices.some(original) &&
    modelAccess(accounts.get(slot.provider), slot.model) === 'verified'
  ) {
    const item = items.find(original)
    if (item) choices.push({ item, provider: slot.provider, model: slot.model })
  }
  const eligible = choices.filter((candidate) => {
    const { item, provider, model } = candidate
    const client = accounts.get(provider)
    if (client?.qwenBlocked || apiUnavailable(client)) return false
    if (sessionCli(client)) {
      if (!confirmedModels(client).includes(model)) return false
    } else if (
      client?.status !== 'ready' &&
      !(client?.status === 'configured' && Object.hasOwn(cloud, provider))
    )
      return false
    const access = modelAccess(client, model)
    if (access !== 'verified' && access !== 'unknown') return false
    candidate.verified = access === 'verified'
    candidate.limited = !!client.limitedModels?.includes(model)
    if (provider === 'openrouter' && (item.retired || (item.expires && item.expires <= today))) return false
    return true
  })
  function priority(a, b) {
    return Number(a.limited) - Number(b.limited) || Number(b.verified) - Number(a.verified)
  }
  function explain(best, detail, considered) {
    const notes = [
      best.verified ? t('权限已确认', 'Access verified') : t('权限待验证', 'Access unverified'),
      detail,
    ]
    if (best.limited) notes.push(t('近期触发限流', 'Recently rate limited'))
    else if (considered.some((c) => c.limited)) notes.push(t('已避开限流型号', 'Avoided rate-limited models'))
    return { step: step(best, instruction), reason: notes.join(' · ') }
  }
  if (policy === 'latest') {
    const base = choices.find(original)?.item
    const current = series(slot.model)
    const family = eligible.filter(
      (c) =>
        original(c) ||
        (c.provider === slot.provider &&
          base?.created > 0 &&
          c.item.created > base.created &&
          follows(current, series(c.model))),
    )
    family.sort((a, b) => {
      const order = priority(a, b)
      if (order) return order
      if (current?.snapshot) {
        const left = series(a.model)
        const right = series(b.model)
        if (follows(left, right)) return 1
        if (follows(right, left)) return -1
      }
      return b.item.created - a.item.created
    })
    const best = family[0]
    if (!best) throw Error('未找到可用的同系列版本，请检查当前模型、账号权限或改用固定版本。')
    return explain(
      best,
      original(best)
        ? t(
            '未发现更合适的同系列版本，保留当前型号',
            'Kept current model. No better eligible release in its family.',
          )
        : t('同一渠道和系列的较新版本', 'Newer release in the same family and route'),
      family,
    )
  }

  const ranked = eligible.filter(({ provider, item }) => {
    if (!Number.isFinite(item.score) || item.score < 0 || item.score > 100) return false
    if (policy === 'domestic') return domestic.has(provider)
    if (value) {
      const cost = totalPrice(item)
      return provider === 'openrouter' && Number.isFinite(cost) && cost <= budget + Number.EPSILON * budget
    }
    return true
  })
  ranked.sort(
    (a, b) =>
      priority(a, b) ||
      b.item.score - a.item.score ||
      (value && totalPrice(a.item) - totalPrice(b.item)) ||
      Number(original(b)) - Number(original(a)) ||
      Number(a.provider === 'openrouter') - Number(b.provider === 'openrouter') ||
      Number(Object.hasOwn(cloud, b.provider)) - Number(Object.hasOwn(cloud, a.provider)),
  )
  if (ranked.length) {
    const item = ranked[0].item
    const price = value
      ? ' · $' +
        Number(totalPrice(item).toPrecision(10)) +
        t(' / 百万输入和输出合计', ' / 1M input + 1M output')
      : ''
    return explain(ranked[0], t('智能指数 ', 'Intelligence Index ') + item.score + price, ranked)
  }
  if (value) throw Error('未找到限价内有评分且报价完整的模型，请检查 OpenRouter 连接或调整上限。')
  if (policy === 'domestic') throw Error('没有可用且有评分的国内直连模型，请先配置国内 API。')
  throw Error('没有可用且有评分的模型，请检查账号连接和榜单更新。')
}
