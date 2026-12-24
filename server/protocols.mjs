import { apiUsage } from './usage.mjs'

// Use each model's default reasoning level. Never send API keys in a prompt or body.
export function requestParts(provider, model, prompt, key, tokenLimit, stream = false) {
  const headers = { 'Content-Type': 'application/json' }
  const messages = [{ role: 'user', content: prompt }]
  if (provider === 'anthropic') {
    return {
      headers: { ...headers, 'x-api-key': key, 'anthropic-version': '2026-10-21' },
      body: { model, messages, max_tokens: tokenLimit ?? 8192, stream },
    }
  }
  const body =
    provider === 'openai' ? { model, input: prompt, store: false, stream } : { model, messages, stream }
  if (provider === 'bedrock') body.max_completion_tokens = tokenLimit ?? 8192
  else if (tokenLimit) body[provider === 'openai' ? 'max_output_tokens' : 'max_tokens'] = tokenLimit
  return { headers: { ...headers, Authorization: 'Bearer ' + key }, body }
}

const truncated = '模型回复被截断，请缩短任务后重试。'
const refused = '服务商拒绝了请求，请检查任务内容。'
const unfinished = '模型未完成任务，请重试。'

function textBlocks(content, type) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === type && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
}

// Only expose the final visible answer and a validated token count. A provider
// may hit its limit while reasoning, before producing any visible text.
export function relayResult(text, limited, outputTokens, limitApplied = true) {
  return {
    text,
    limited,
    limitApplied,
    ...(Number.isSafeInteger(outputTokens) && outputTokens >= 0 && { outputTokens }),
  }
}

function hitLimit(provider, data) {
  if (provider === 'openai')
    return data?.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens'
  if (provider === 'anthropic')
    return data?.stop_reason === 'max_tokens' || data?.stop_reason === 'model_context_window_exceeded'
  return data?.choices?.[0]?.finish_reason === 'length'
}

export function answerText(provider, data, limited = false) {
  if (provider === 'openai') {
    if (data?.incomplete_details?.reason === 'content_filter') throw Error(refused)
    if (data?.status === 'incomplete' && !limited) throw Error(truncated)
    if (data?.status && data.status !== 'completed' && !limited) throw Error(unfinished)
    if (!Array.isArray(data?.output)) return ''
    const parts = []
    for (const item of data.output) {
      if (item?.type !== 'message' || item.role !== 'assistant' || item.phase === 'commentary') continue
      if (item.status === 'incomplete' && !limited) throw Error(truncated)
      if (item.status && item.status !== 'completed' && item.status !== 'incomplete') throw Error(unfinished)
      if (Array.isArray(item.content) && item.content.some((part) => part?.type === 'refusal'))
        throw Error(refused)
      parts.push(textBlocks(item.content, 'output_text'))
    }
    return parts.join('')
  }
  if (provider === 'anthropic') {
    const reason = data?.stop_reason
    if (reason === 'refusal') throw Error(refused)
    if (hitLimit(provider, data) && !limited) throw Error(truncated)
    if (!limited && reason !== 'end_turn' && reason !== 'stop_sequence') throw Error(unfinished)
    return textBlocks(data?.content, 'text')
  }
  const choice = data?.choices?.[0]
  if (choice?.error) throw Error(unfinished)
  if (['content_filter', 'safety', 'refusal'].includes(choice?.finish_reason) || choice?.message?.refusal)
    throw Error(refused)
  if (
    ['error', 'tool_calls', 'function_call', 'insufficient_system_resource'].includes(choice?.finish_reason)
  )
    throw Error(unfinished)
  if (choice?.finish_reason === 'length' && !limited) throw Error(truncated)
  const content = choice?.message?.content
  if (Array.isArray(content) && content.some((part) => part?.type === 'refusal')) throw Error(refused)
  return Array.isArray(content) ? textBlocks(content, 'text') : content
}

export function apiAnswer(provider, data, secret, tokenLimit, onUsage) {
  if (data?.error || data?.error_code || data?.base_resp?.status_code)
    throw Error('服务商拒绝了请求，请检查权限、额度和任务内容。')
  const cutoff = hitLimit(provider, data)
  const limited = !!tokenLimit && cutoff
  // A confirmed output cutoff can be billed even though the partial answer
  // cannot be used as a completed result. Never infer usage from the limit.
  if (cutoff && !limited) apiUsage(provider, data.usage, secret, onUsage)
  const text = answerText(provider, data, limited) ?? ''
  if (typeof text !== 'string' || (!limited && !text.trim()) || text.includes(secret))
    throw Error(
      provider === 'openwebui'
        ? 'Open WebUI 未返回有效文本。'
        : '服务商未返回可用的文本，请检查模型 ID 和调用权限。',
    )
  const tokens = apiUsage(provider, data.usage, secret, onUsage)
  return tokenLimit ? relayResult(text, limited, tokens) : text.trim()
}
