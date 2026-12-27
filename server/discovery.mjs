import { validModel } from './engine.mjs'
import { parseRouter } from './feeds.mjs'
import { ConnectionError } from './errors.mjs'

// Every endpoint is on the same origin as the provider's inference service.
// Never follow a next-page URL from a response, only the two opaque cursors below.
export const endpoints = {
  deepseek: 'https://api.deepseek.com/models',
  moonshot: 'https://api.moonshot.cn/v1/models',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3/models',
  siliconflow: 'https://api.siliconflow.cn/v1/models?sub_type=chat',
  hunyuan: 'https://tokenhub.tencentmaas.com/v1/models',
  qianfan: 'https://qianfan.baidubce.com/v2/models',
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models?limit=1000',
  google: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
  meta: 'https://api.meta.ai/v1/models',
  subq: 'https://api.subq.ai/v1/models',
  mistral: 'https://api.mistral.ai/v1/models',
  xai: 'https://api.grok.com/v1/language-models',
  openrouter: 'https://openrouter.ai/api/v1/models/user',
}

export function canDiscover(id) {
  return typeof id === 'string' && Object.hasOwn(endpoints, id)
}

function auth(provider, key) {
  if (provider === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2026-10-21' }
  if (provider === 'google') return { 'x-goog-api-key': key }
  return { Authorization: 'Bearer ' + key }
}

class DiscoveryError extends Error {}
class InvalidList extends DiscoveryError {}
const invalid = () => new InvalidList('模型列表格式无效。')
const tooLarge = () => new InvalidList('模型列表过大，请稍后重试。')

async function readPage(response, budget) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403)
      throw Object.assign(new DiscoveryError('账号无权查询模型列表，请检查密钥和权限。'), { denied: true })
    if (response.status === 429) throw new DiscoveryError('模型列表查询过于频繁，请稍后重试。')
    throw new DiscoveryError('服务商暂时无法提供模型列表。')
  }
  const chunks = []
  for await (const chunk of response.body) {
    budget.bytes -= chunk.byteLength
    if (budget.bytes < 0) throw tooLarge()
    chunks.push(chunk)
  }
  try {
    const page = JSON.parse(Buffer.concat(chunks).toString())
    if (!page || page.error || page.base_resp?.status_code) throw invalid()
    return page
  } catch {
    throw invalid()
  }
}

// Many /models endpoints include audio, ranking or vector models. Prefer
// explicit capabilities when available, then reject known non-chat families.
const nonChat =
  /(?:^|[-./_:])(?:embed(?:ding)?s?|rerank(?:er)?|moderation|audio|tts|asr|whisper|realtime|transcribe|sora|image|imagine|dall-e|video|veo|imagen|music|speech|ocr|lyria|seedream|seedance|seededit|babbage|davinci|gpt-3\.5-turbo-instruct)(?:$|[-./_:0-9])/i
function textModel(provider, row, id) {
  if (row.capabilities?.completion_chat === false || row.archived === true) return false
  if (
    provider === 'google' &&
    (!Array.isArray(row.supportedGenerationMethods) ||
      !row.supportedGenerationMethods.includes('generateContent'))
  )
    return false
  if (provider === 'qianfan' && row.type && row.type !== 'chat') return false
  if (provider === 'hunyuan' && row.status && row.status !== 'online') return false
  if (/^(offline|retired|disabled|unavailable|deleted|archived)$/i.test(row.status)) return false
  const { input_modalities: inputs, output_modalities: outputs } = row.modalities ?? row
  if (inputs && (!Array.isArray(inputs) || !inputs.includes('text'))) return false
  if (outputs && (!Array.isArray(outputs) || !outputs.includes('text'))) return false
  return !nonChat.test(id)
}

function pageModels(provider, page, key) {
  let rows = provider === 'google' || provider === 'xai' ? page.models : page.data
  if (!Array.isArray(rows)) throw invalid()
  if (rows.length > 4000) throw tooLarge()
  if (provider === 'openrouter' && rows.length) rows = parseRouter(page)
  const ids = []
  let valid = false
  for (const row of rows) {
    const id =
      provider === 'google' ? typeof row?.name === 'string' && row.name.replace(/^models\//, '') : row?.id
    if (
      typeof id !== 'string' ||
      !validModel.test(id) ||
      id.includes(key) ||
      id.includes('..') ||
      id.includes('//')
    )
      continue
    valid = true
    if (textModel(provider, row, id)) ids.push(id)
  }
  if (rows.length && !valid) throw invalid()
  return ids
}

async function list(provider, key, fetchImpl, signal) {
  const url = new URL(endpoints[provider])
  const budget = { bytes: 4 * 1024 * 1024 }
  const models = new Set()
  const cursors = new Set()
  for (let index = 0; index < 4; index++) {
    signal.throwIfAborted()
    const response = await fetchImpl(url.href, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: auth(provider, key),
    })
    const page = await readPage(response, budget)
    for (const id of pageModels(provider, page, key)) models.add(id)
    if (models.size > 4000) throw tooLarge()
    const google = provider === 'google'
    if (!(google && page.nextPageToken) && !(provider === 'anthropic' && page.has_more)) return [...models]
    const cursor = google ? page.nextPageToken : page.last_id
    if (
      typeof cursor !== 'string' ||
      !cursor ||
      cursor.length > 2048 ||
      cursor.includes(key) ||
      cursors.has(cursor)
    )
      throw invalid()
    cursors.add(cursor)
    url.searchParams.set(google ? 'pageToken' : 'after_id', cursor)
  }
  throw tooLarge()
}

export async function refreshAccount(provider, session, fetchImpl, force, activity) {
  if (session.refreshing) return session.refreshing
  const delay = force ? 30_000 : session.discoveryError ? 300_000 : 6 * 60 * 60_000
  if (session.lastCheck !== undefined && Date.now() - session.lastCheck < delay) return
  session.lastCheck = Date.now()
  session.controller = new AbortController()
  const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(10_000)])
  session.refreshing = list(provider, session.key, fetchImpl, signal)
    .then((ids) => {
      signal.throwIfAborted()
      for (const id of session.confirmed ?? []) {
        if (session.accountModels?.includes(id) && !ids.includes(id)) session.confirmed.delete(id)
      }
      session.accountModels = ids
      session.discoveredAt = new Date().toISOString()
      delete session.discoveryError
      delete session.discoveryCode
      activity?.accountResult?.('applied')
    })
    .catch((error) => {
      activity?.accountResult?.(error instanceof InvalidList ? 'invalid' : 'unavailable')
      if (error?.denied) {
        session.confirmed?.clear()
        session.verified = false
      }
      const networkError = error instanceof ConnectionError
      session.discoveryCode = networkError ? error.code : undefined
      session.discoveryError =
        error instanceof DiscoveryError || networkError
          ? error.message
          : signal.aborted
            ? '模型列表查询超时。'
            : '无法读取模型列表，请检查网络。'
    })
    .finally(() => {
      delete session.refreshing
      delete session.controller
    })
  return session.refreshing
}
