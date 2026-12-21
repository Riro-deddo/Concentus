import cloud from './cloud.json' with { type: 'json' }

export const clientsByProvider = {
  openai: ['codex'],
  anthropic: ['claude'],
  google: ['gemini', 'agy'],
  qwen: ['qwencli'],
}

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
  const stem = name.replace(/-(?:20\d\d-|(?:20)?\d\d)?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01])$/, '')
  const match = /^([a-z][a-z._-]*)(\d{1,2}(?:[.-]\d{1,2})*)(?=-|$)/i.exec(stem)
  if (!match && name === stem) return null
  const family = match ? match[1] + '#' + stem.slice(match[0].length) : stem
  return {
    key: owner + family + (name === stem ? '' : '-@') + (offer ? ':' + offer : ''),
    version: match ? match[2].split(/[.-]/).map(Number) : [],
  }
}

function follows(current, candidate) {
  if (!current || candidate?.key !== current.key) return false
  // A delayed listing of an older release must not downgrade an existing slot.
  for (let i = 0; i < Math.max(current.version.length, candidate.version.length); i++) {
    const delta = (candidate.version[i] ?? 0) - (current.version[i] ?? 0)
    if (delta) return delta > 0
  }
  return true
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

// Resolve once before confirmation. The result contains only the exact, reviewable step.
export function chooseModel(slot, items, clients, today = new Date().toISOString().slice(0, 10)) {
  const { policy = 'fixed', instruction, budget } = slot
  if (policy === 'fixed') return step(slot, instruction)
  if (!['latest', 'smart', 'value', 'domestic'].includes(policy)) throw Error('请选择有效的选模策略。')
  const value = policy === 'value'
  if (value && (!Number.isFinite(budget) || budget < 0)) throw Error('请填写非负的 OpenRouter 单价上限。')

  const accounts = new Map(clients.map((client) => [client.id, client]))
  const original = (candidate) => candidate.provider === slot.provider && candidate.model === slot.model
  const choices = [...routes(items)]
  const eligible = choices.filter(({ item, provider, model }) => {
    const client = accounts.get(provider)
    if (client?.status !== 'ready' && !(client?.status === 'configured' && Object.hasOwn(cloud, provider)))
      return false
    if (client.accountModels && !client.accountModels.includes(model)) return false
    if (provider === 'openrouter' && (item.retired || (item.expires && item.expires <= today))) return false
    return true
  })
  if (policy === 'latest') {
    const base = choices.find(original)?.item
    const current = series(slot.model)
    let best = eligible.find(original)
    if (current && base?.created > 0) {
      for (const candidate of eligible) {
        if (
          candidate.provider !== slot.provider ||
          !(candidate.item.created > (best?.item.created ?? base.created))
        )
          continue
        if (follows(current, series(candidate.model))) best = candidate
      }
    }
    if (!best) throw Error('未找到可用的同系列版本，请检查当前模型、账号权限或改用固定版本。')
    return step(best, instruction)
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
      b.item.score - a.item.score ||
      (value && totalPrice(a.item) - totalPrice(b.item)) ||
      Number(original(b)) - Number(original(a)) ||
      Number(a.provider === 'openrouter') - Number(b.provider === 'openrouter') ||
      Number(Object.hasOwn(cloud, b.provider)) - Number(Object.hasOwn(cloud, a.provider)),
  )
  if (ranked.length) return step(ranked[0], instruction)
  if (value) throw Error('未找到限价内有评分且报价完整的模型，请检查 OpenRouter 连接或调整上限。')
  if (policy === 'domestic') throw Error('没有可用且有评分的国内直连模型，请先配置国内 API。')
  throw Error('没有可用且有评分的模型，请检查账号连接和榜单更新。')
}
