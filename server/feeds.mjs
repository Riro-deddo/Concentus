// Normalize only public metadata. Route URLs and credentials never come from model listings.
const routerId = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*(?::(?:free|tee))?$/i
const level = / \(((?:minimal|low|medium|high|xhigh|max|(?:non-)?reasoning)(?:, default fallback)?)\)$/i

function rows(json) {
  if (!Array.isArray(json?.data) || json.error) throw Error('模型数据格式无效。')
  return json.data
}

function label(value) {
  if (typeof value !== 'string' || value.length > 160 || /[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
    return ''
  return value.trim()
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function score(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
}

function expiry(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null
}

// OpenRouter quotes USD per token. A missing price must never become a free offer.
function perMillion(value) {
  if (typeof value === 'string') {
    if (value.length > 32 || !/^\d+(?:\.\d+)?(?:e[+-]?\d{1,2})?$/i.test(value)) return null
    value = Number(value)
  }
  if (!Number.isFinite(value) || value < 0 || value > 1000000) return null
  return Number((value * 1_000_000).toPrecision(13))
}

function validId(value) {
  return typeof value === 'string' && value.length <= 128 && routerId.test(value)
}

export function parseRouter(json) {
  const models = new Map()
  for (const item of rows(json)) {
    const { id, canonical_slug: canonical, architecture, pricing, endpoints } = item ?? {}
    if (!validId(id) || !validId(canonical) || models.has(id)) continue
    // Skip aliases, auto-routers, batch endpoints and media generators. A :free or :tee
    // offer is a different request ID even when the underlying model is identical.
    if (/^openrouter\/|[-/]latest(?::|$)/i.test(id)) continue
    if (['-1', -1].includes(pricing?.prompt) || ['-1', -1].includes(pricing?.completion)) continue
    if (endpoints != null && (!Array.isArray(endpoints) || !endpoints.includes('/api/v1/chat/completions')))
      continue
    const inputs = architecture?.input_modalities
    const outputs = architecture?.output_modalities
    if (!Array.isArray(inputs) || !inputs.includes('text')) continue
    if (!Array.isArray(outputs) || outputs.length !== 1 || outputs[0] !== 'text') continue
    const name = label(item.name)
    if (!name) continue
    const created = positive(item.created)
    models.set(id, {
      id,
      name,
      canonical,
      context: positive(item.context_length) ?? positive(item.top_provider?.context_length),
      outputLimit: positive(item.top_provider?.max_completion_tokens),
      inputPrice: perMillion(pricing?.prompt),
      outputPrice: perMillion(pricing?.completion),
      expires: expiry(item.expiration_date),
      created: created && created <= 253402300799 ? created : 0,
      score: score(item.benchmarks?.artificial_analysis?.intelligence_index),
      open: item.is_open_weight === true,
    })
  }
  if (!models.size) throw Error('目录中没有可识别的文本模型。')
  return [...models.values()]
}

// The caller combines pages of the same index version before ranking. Restrict slug
// to one path component, since the client links to the corresponding evaluation.
export function parseAnalysis(json) {
  const data = rows(json)
  const version = json.intelligence_index_version
  if (!Number.isFinite(version) || version <= 0 || !/^\d{1,4}(?:\.\d{1,4})?$/.test(String(version))) {
    throw Error('缺少有效的智能指数版本。')
  }
  const models = new Map()
  for (const item of data) {
    const slug = item?.slug
    const title = label(item?.name)
    const value = score(item?.evaluations?.artificial_analysis_intelligence_index)
    if (!title || value == null || typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,159}$/i.test(slug))
      continue
    const effort = title.match(level)?.[1] ?? ''
    const name = effort ? title.slice(0, -effort.length - 3).trim() : title
    if (name && (!models.has(slug) || value > models.get(slug).score)) {
      const creator = label(item.model_creator?.slug) || label(item.model_creator?.name)
      models.set(slug, { name, slug, score: value, effort, ...(creator && { creator }) })
    }
  }
  if (!models.size) throw Error('未获取到有效的智能指数。')
  return { version: String(version), models: [...models.values()].sort((a, b) => b.score - a.score) }
}
