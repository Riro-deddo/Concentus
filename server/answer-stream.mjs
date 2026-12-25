import { answerText, apiAnswer } from './protocols.mjs'
import { apiUsage } from './usage.mjs'

const limit = 1024 * 1024
const interrupted = '模型回复流中断，请重试。'
const invalid = '模型服务返回了无效的数据。'

// Some APIs report a route denial inside a successful HTTP response or an SSE event.
// Keep only that classification. Error messages can quote the prompt or credentials.
const denied = new Set([
  '403',
  '404',
  'forbidden',
  'invalid_model',
  'invalid_model_id',
  'model_not_found',
  'model_access_denied',
  'not_found_error',
  'permission_denied',
  'permission_error',
])

export function rateLimited(data) {
  const error = data?.error ?? data?.choices?.[0]?.error
  if (!error && !data?.error_code) return false
  return [error?.code, error?.type, error?.status, data?.error_code].some(
    (value) =>
      value === 429 ||
      (typeof value === 'string' && /^(429|rate_limit_error|rate_limit_exceeded|rate_limited)$/i.test(value)),
  )
}

export function modelDenied(data) {
  const error = data?.error ?? data?.choices?.[0]?.error
  return [error?.code, error?.type, error?.status, data?.error_code].some(
    (value) =>
      value === 403 || value === 404 || (typeof value === 'string' && denied.has(value.toLowerCase())),
  )
}

// Neither transport boundaries nor UTF-8 characters line up with protocol records.
// Bound framing overhead separately from the existing 1 MiB answer limit.
async function* lines(body, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0,
    tail = '',
    cr = false
  try {
    for await (const chunk of body) {
      signal?.throwIfAborted()
      bytes += chunk.byteLength
      if (bytes > 32 * limit) throw Error()
      let text = decoder.decode(chunk, { stream: true })
      if (!text) continue
      if (cr && text.startsWith('\n')) text = text.slice(1)
      cr = text.endsWith('\r')
      const rows = text.split(/\r\n|[\r\n]/)
      rows[0] = tail + rows[0]
      tail = rows.pop()
      if (tail.length > limit) throw Error()
      for (const row of rows) {
        if (row.length > limit) throw Error()
        yield row
      }
    }
    tail += decoder.decode()
    if (tail) yield tail
  } catch {
    signal?.throwIfAborted()
    // Do not propagate the upstream exception, which can contain credentials.
    throw Error(interrupted)
  }
}

function parse(text) {
  try {
    const item = JSON.parse(text)
    if (item && typeof item === 'object' && !Array.isArray(item)) return item
  } catch {
    /* Never expose the untrusted JSON in a parse error. */
  }
  throw Error(invalid)
}

async function* events(body, signal) {
  let data = ''
  for await (const line of lines(body, signal)) {
    if (!line) {
      if (data) yield data.trim()
      data = ''
    } else if (line.startsWith('data:')) {
      data += line.slice(5) + '\n'
      if (data.length > limit) throw Error(invalid)
    }
  }
  if (data) yield data.trim()
}

// Keep any suffix which could still become an echoed key private until the
// next chunk resolves it. Ordinary text can be delivered without a fixed delay.
function output(onDelta, signal, key) {
  let text = '',
    pending = '',
    bytes = 0
  function append(part) {
    if (part == null || part === '') return
    if (typeof part !== 'string') throw Error(invalid)
    bytes += Buffer.byteLength(part)
    if (bytes > limit) throw Error('模型回复超过 1 MiB，请缩短任务。')
    text += part
    pending += part
    let withheld = -1
    if (key) {
      if (pending.includes(key)) throw Error(invalid)
      withheld = pending.indexOf(key[0], Math.max(0, pending.length - key.length + 1))
      while (withheld >= 0 && !key.startsWith(pending.slice(withheld)))
        withheld = pending.indexOf(key[0], withheld + 1)
    }
    const visible = withheld < 0 ? pending : pending.slice(0, withheld)
    pending = withheld < 0 ? '' : pending.slice(withheld)
    signal?.throwIfAborted()
    if (visible) onDelta(visible)
  }
  function finish() {
    signal?.throwIfAborted()
    if (pending) onDelta(pending)
    return text
  }
  return { append, finish }
}

export async function readOllamaStream(body, onDelta, signal) {
  const answer = output(onDelta, signal)
  for await (const line of lines(body, signal)) {
    if (!line.trim()) continue
    const data = parse(line)
    if (data.error || data.done_reason === 'content_filter' || data.message?.tool_calls?.length)
      throw Error(interrupted)
    if (!data.message?.role || data.message.role === 'assistant') answer.append(data.message?.content)
    if (data.done === true) return { ...data, message: { content: answer.finish() } }
  }
  throw Error(interrupted)
}

export async function readCloudStream(body, provider, key, onDelta, signal, onUsage, onCost) {
  const answer = output(onDelta, signal, key)
  const items = new Map()
  let terminalError,
    trailers = 0,
    trailerBytes = 0
  // A provider can keep sending heartbeats after a terminal choice. Allow a
  // bounded billing trailer without waiting for the full request timeout.
  async function* chunks() {
    if (!body?.getReader) {
      yield* body
      return
    }
    const reader = body.getReader()
    let timeout,
      ended = false
    try {
      while (true) {
        if ((terminalError || reason) && !timeout)
          timeout = setTimeout(() => {
            void reader.cancel().catch(() => {})
          }, 2000)
        const { done, value } = await reader.read()
        if (done) {
          ended = true
          return
        }
        yield value
      }
    } finally {
      clearTimeout(timeout)
      if (!ended) void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  let usage,
    reason,
    assistant = true
  let published
  function publishUsage(counts) {
    if (
      published &&
      published.inputTokens === counts.inputTokens &&
      published.outputTokens === counts.outputTokens
    )
      return
    published = counts
    onUsage?.(counts)
  }
  // An interrupted trailer cannot make an answer successful, erase a
  // refusal or discard counters attached to a confirmed terminal choice.
  // Never promote provisional counters from an unfinished stream.
  async function* payloads() {
    try {
      for await (const payload of events(chunks(), signal)) {
        if (
          (terminalError || reason) &&
          (++trailers > 16 || (trailerBytes += Buffer.byteLength(payload)) > 65536)
        )
          throw Error(invalid)
        if (!payload) continue
        if (payload === '[DONE]') {
          if (provider === 'anthropic' || provider === 'openai') throw Error(interrupted)
          reason ??= 'stop'
          break
        }
        yield parse(payload)
        // Do not wait for EOF to publish trusted counters. A later provider
        // error, cancellation or connection loss can occur before then.
        if (terminalError || reason) apiUsage(provider, usage, key, publishUsage)
      }
    } catch (error) {
      if (terminalError || reason) apiUsage(provider, usage, key, publishUsage)
      signal?.throwIfAborted()
      throw terminalError ?? error
    }
  }
  for await (const data of payloads()) {
    if (terminalError) {
      readTrailer(data.usage)
      continue
    }
    // Billing may arrive in the very same event as a late provider error.
    // Preserve it only after a confirmed terminal choice.
    const billingTrailer = reason && provider !== 'anthropic' && provider !== 'openai'
    if (billingTrailer) {
      readTrailer(data.usage)
      apiUsage(provider, usage, key, publishUsage)
    }
    if (rateLimited(data) || rateLimited(data.response))
      throw Object.assign(Error('请求过于频繁或额度已用完，请在服务商控制台查看。'), { status: 429 })
    if (data.error || data.error_code || data.base_resp?.status_code || data.type === 'error')
      throw Object.assign(Error('模型服务未能完成请求，请检查权限和额度。'), {
        modelDenied: modelDenied(data),
      })

    if (provider === 'openai') {
      if (data.type === 'response.output_item.added') {
        const item = data.item
        items.delete(data.output_index)
        if (
          Number.isInteger(data.output_index) &&
          item?.type === 'message' &&
          item.role === 'assistant' &&
          (!item.phase || item.phase === 'final_answer')
        )
          items.set(data.output_index, item.id)
      }
      if (
        data.type === 'response.output_text.delta' &&
        items.has(data.output_index) &&
        items.get(data.output_index) === data.item_id
      )
        answer.append(data.delta)
      if (data.type === 'response.output_item.done') items.delete(data.output_index)
      if (data.type === 'response.completed') {
        const final = apiAnswer(provider, data.response, key, undefined, onUsage)
        answer.finish()
        return final
      }
      if (data.type === 'response.failed' || data.type === 'response.incomplete') {
        apiUsage(provider, data.response?.usage, key, onUsage)
        throw Object.assign(Error(interrupted), { modelDenied: modelDenied(data.response) })
      }
    } else if (provider === 'anthropic') {
      if (data.type === 'message_start') {
        const start = data.message?.usage
        // The initial output count is provisional, not the final total.
        usage = {
          input_tokens: start?.input_tokens,
          cache_creation_input_tokens: start?.cache_creation_input_tokens,
          cache_read_input_tokens: start?.cache_read_input_tokens,
        }
      }
      if (
        data.type === 'content_block_start' &&
        Number.isInteger(data.index) &&
        data.content_block?.type === 'text'
      ) {
        items.set(data.index, true)
        answer.append(data.content_block.text)
      }
      if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta' && items.has(data.index))
        answer.append(data.delta.text)
      if (data.type === 'content_block_stop') items.delete(data.index)
      if (data.type === 'message_delta') {
        reason = data.delta?.stop_reason ?? reason
        // Counters are cumulative, not increments. Retain prior fields if omitted.
        if (data.usage) {
          usage ??= {}
          for (const field of [
            'input_tokens',
            'cache_creation_input_tokens',
            'cache_read_input_tokens',
            'output_tokens',
          ])
            if (data.usage[field] != null) usage[field] = data.usage[field]
        }
      }
      if (data.type === 'message_stop')
        return apiAnswer(
          provider,
          { content: [{ type: 'text', text: answer.finish() }], stop_reason: reason, usage },
          key,
          undefined,
          publishUsage,
        )
    } else {
      // Treat only assistant content as visible. Never forward reasoning_content,
      // tool arguments, heartbeat events, metadata or alternate choices.
      // Compatible providers may send a final usage-only chunk with choices: [].
      if (!billingTrailer) readTrailer(data.usage)
      const choice = data.choices?.[0]
      if (!choice || (choice.index != null && choice.index !== 0)) continue
      if (choice.error && modelDenied(data)) throw Object.assign(Error(interrupted), { modelDenied: true })
      const message = choice.delta ?? choice.message
      if (message?.role) assistant = message.role === 'assistant'
      let part
      try {
        part = answerText(provider, { choices: [{ ...choice, message }] })
      } catch (error) {
        // Only the bounded billing trailer can follow a failed terminal
        // choice. Never publish its text or let a later stop mark success.
        terminalError = error
        continue
      }
      if (reason) {
        if (part || (choice.finish_reason && choice.finish_reason !== reason)) throw Error(invalid)
        continue
      }
      if (assistant && message?.phase !== 'commentary') answer.append(part)
      if (choice.finish_reason) reason = choice.finish_reason
    }
  }
  function readTrailer(reported) {
    if (!reported) return
    usage ??= {}
    for (const field of ['prompt_tokens', 'completion_tokens']) {
      const value = reported[field]
      if (Number.isSafeInteger(value) && value >= 0) usage[field] = value
    }
    onCost?.(reported.cost)
  }
  if (terminalError) {
    apiUsage(provider, usage, key, publishUsage)
    throw terminalError
  }
  if (provider === 'openai' || provider === 'anthropic' || !reason) throw Error(interrupted)
  return apiAnswer(
    provider,
    {
      choices: [{ message: { content: answer.finish() }, finish_reason: reason }],
      usage,
    },
    key,
    undefined,
    publishUsage,
  )
}
