// Use each model's default reasoning level. Never send API keys in a prompt or body.
export function requestParts(provider, model, prompt, key) {
  const headers = { 'Content-Type': 'application/json' }
  const messages = [{ role: 'user', content: prompt }]
  if (provider === 'anthropic') {
    return {
      headers: { ...headers, 'x-api-key': key, 'anthropic-version': '2026-10-21' },
      body: { model, messages, max_tokens: 8192, stream: false },
    }
  }
  return {
    headers: { ...headers, Authorization: 'Bearer ' + key },
    body:
      provider === 'openai'
        ? { model, input: prompt, store: false, stream: false }
        : { model, messages, stream: false, ...(provider === 'bedrock' && { max_completion_tokens: 8192 }) },
  }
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

export function answerText(provider, data) {
  if (provider === 'openai') {
    if (data?.incomplete_details?.reason === 'content_filter') throw Error(refused)
    if (data?.status === 'incomplete') throw Error(truncated)
    if (data?.status && data.status !== 'completed') throw Error(unfinished)
    if (!Array.isArray(data?.output)) return ''
    const parts = []
    for (const item of data.output) {
      if (item?.type !== 'message' || item.role !== 'assistant' || item.phase === 'commentary') continue
      if (item.status === 'incomplete') throw Error(truncated)
      if (item.status && item.status !== 'completed') throw Error(unfinished)
      if (Array.isArray(item.content) && item.content.some((part) => part?.type === 'refusal'))
        throw Error(refused)
      parts.push(textBlocks(item.content, 'output_text'))
    }
    return parts.join('')
  }
  if (provider === 'anthropic') {
    const reason = data?.stop_reason
    if (reason === 'refusal') throw Error(refused)
    if (reason === 'max_tokens' || reason === 'model_context_window_exceeded') throw Error(truncated)
    if (reason !== 'end_turn' && reason !== 'stop_sequence') throw Error(unfinished)
    return textBlocks(data?.content, 'text')
  }
  const content = data?.choices?.[0]?.message?.content
  return Array.isArray(content) ? textBlocks(content, 'text') : content
}
