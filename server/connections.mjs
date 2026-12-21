import catalog from '../shared/cloud.json' with { type: 'json' }
import board from '../shared/leaderboard.json' with { type: 'json' }
import { requestParts, answerText } from './protocols.mjs'
import * as providers from './providers.mjs'
import { createWebUI } from './openwebui.mjs'
import { createPangu } from './pangu.mjs'
import { validModel } from './engine.mjs'
import { ConnectionError } from './errors.mjs'

const apiErrors = {
  400: '请求未被接受，请检查模型 ID 和文本长度。',
  401: 'API Key 未通过验证，已移除。请检查密钥和所属地域。',
  402: '账户额度不足，请检查服务商的余额和计费设置。',
  403: '没有调用权限，请检查模型授权、地域和套餐。',
  404: '找不到模型，请检查模型 ID 或推理接入点。',
  429: '请求过于频繁或额度已用完，请在服务商控制台查看。',
}

async function readAnswer(response, key, provider) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw Error(apiErrors[response.status] || '模型服务请求失败，状态码 ' + response.status + '。')
  }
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
  let data
  try {
    data = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw Error('模型服务返回了无效的数据。')
  }
  const choice = data?.choices?.[0]
  if (data?.error || data?.base_resp?.status_code || choice?.finish_reason === 'content_filter')
    throw Error('服务商拒绝了请求，请检查权限、额度和任务内容。')
  if (choice?.finish_reason === 'length') throw Error('模型回复被截断，请缩短任务后重试。')
  const answer = answerText(provider, data)
  if (typeof answer !== 'string' || !answer.trim() || answer.includes(key))
    throw Error('服务商未返回可用的文本，请检查模型 ID 和调用权限。')
  return answer.trim()
}

// Each local service owns a separate set of credentials. No provider accepts a client-supplied URL.
export function createConnections({
  native = providers,
  webui = createWebUI(),
  pangu = createPangu(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const sessions = new Map()
  const accounts = new Map([
    ['openwebui', webui],
    ['pangu', pangu],
  ])
  function info(id) {
    const { name, models: presets } = catalog[id]
    const models =
      id === 'openrouter'
        ? [...new Set([...presets, ...board.models.map((m) => m.router).filter(Boolean)])]
        : presets
    const session = sessions.get(id)
    return {
      id,
      name,
      models: session ? [...new Set([session.model, ...models])] : [...models],
      status: !session ? 'missing' : session.verified ? 'ready' : 'configured',
      detail: !session ? '需要 API Key' : session.verified ? '已成功调用' : '首次执行时验证密钥',
    }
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
          : ['apiKey', 'model']
    if (Object.keys(input).some((k) => k !== 'provider' && !fields.includes(k)))
      throw new ConnectionError('连接参数不正确，请选择对应的认证方式。')
    if (account) {
      await account.connect(Object.fromEntries(fields.map((k) => [k, input[k]])))
      return account.info()
    }
    if (!Object.hasOwn(catalog, provider)) throw new ConnectionError('此来源不支持密钥连接。')
    if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{8,4096}$/.test(apiKey.trim()))
      throw new ConnectionError('请输入完整的 API Key，不能包含空格或换行。')
    const selected = model ?? catalog[provider].models[0]
    if (typeof selected !== 'string' || !validModel.test(selected) || selected.includes(apiKey.trim()))
      throw new ConnectionError('请指定有效的模型 ID 或接入点 ID。')
    sessions.set(provider, { key: apiKey.trim(), model: selected, verified: false })
    return info(provider)
  }
  async function disconnect(provider) {
    const account = accounts.get(provider)
    if (account) {
      await account.disconnect()
      return account.info()
    }
    if (typeof provider !== 'string' || !Object.hasOwn(catalog, provider))
      throw new ConnectionError('此来源不支持断开连接。')
    sessions.delete(provider)
    return info(provider)
  }
  async function invoke(step) {
    const { provider, model, prompt, signal } = step
    const account = accounts.get(provider)
    if (account) return account.invoke({ model, prompt, signal })
    if (!Object.hasOwn(catalog, provider)) return native.invoke(step)
    const session = sessions.get(provider)
    if (!session) throw Error('请先到「模型连接」配置 API Key。')
    let response
    try {
      const { headers, body } = requestParts(provider, model, prompt, session.key)
      response = await fetchImpl(catalog[provider].endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers,
        body: JSON.stringify(body),
      })
    } catch {
      signal?.throwIfAborted()
      throw Error('无法连接到模型服务，请检查网络。')
    }
    if (response.status === 401 && sessions.get(provider) === session) sessions.delete(provider)
    const answer = await readAnswer(response, session.key, provider)
    session.verified = true
    return answer
  }
  return {
    async clear() {
      sessions.clear()
      await Promise.allSettled(Array.from(accounts.values(), (a) => a.disconnect()))
    },
    async discover() {
      return [
        ...(await native.discover()),
        ...Array.from(accounts.values(), (a) => a.info()),
        ...Object.keys(catalog).map(info),
      ]
    },
    openLogin: native.openLogin,
    connect,
    disconnect,
    invoke,
  }
}
