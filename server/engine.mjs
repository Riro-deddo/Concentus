import { setTimeout as delay } from 'node:timers/promises'
import catalog from '../shared/cloud.json' with { type: 'json' }
import { relayPrompt } from '../shared/relay.mjs'
import web from '../shared/web.json' with { type: 'json' }
import { validateRounds, workflow } from '../shared/workflow.mjs'
import { sampleDiscussion } from '../shared/sample-discussion.mjs'

const cli = new Set(['codex', 'agy', 'gemini', 'claude', 'qwencli'])
const providers = new Set([...cli, 'ollama', 'openwebui', 'pangu', ...Object.keys(catalog)])
export const validModel = /^[a-z0-9][a-z0-9_.:/-]{0,127}(?:\[1m\])?$/i

export function validate(input) {
  const { mode, steps, demo = false } = input ?? {}
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : ''
  if (input?.handoff === true) {
    if (mode !== 'single' || demo || !prompt || Buffer.byteLength(prompt) > 1024 * 1024 + 64 * 1024)
      throw Error('接力内容无效或过长，请缩短上一棒的回答。')
  } else if (!prompt || prompt.length > 12000) throw Error('请输入 1 到 12000 个字符。')
  if (!['single', 'parallel', 'relay'].includes(mode) || typeof demo !== 'boolean')
    throw Error('执行模式无效。')
  if (
    !Array.isArray(steps) ||
    (mode === 'single' ? steps.length !== 1 : steps.length < 2 || steps.length > 6)
  )
    throw Error(mode === 'single' ? '请选择一个模型。' : '请选择 2 到 6 个模型。')
  const { team, tokenLimit } = input
  const options = {}
  if (team !== undefined) {
    const valid = (i) => Number.isInteger(i) && i >= 0 && i < steps.length
    if (mode !== 'parallel' || !valid(team?.lead) || !valid(team?.reviewer))
      throw Error('请选择参与本次协作的主模型和检验模型。')
    const rounds = validateRounds(team.rounds)
    if ((team.live !== undefined && typeof team.live !== 'boolean') || (team.live && !rounds))
      throw Error('实时讨论需要设置每人 1 至 3 次回应。')
    options.team = {
      lead: team.lead,
      reviewer: team.reviewer,
      ...(rounds && { rounds }),
      ...(team.live && { live: true }),
    }
  }
  if (tokenLimit !== undefined) {
    if (mode !== 'relay' || !Number.isInteger(tokenLimit) || tokenLimit < 256 || tokenLimit > 32768)
      throw Error('每棒输出预算应为 256 至 32768 个 Token 的整数。')
    options.tokenLimit = tokenLimit
  }
  const clean = steps.map((step) => {
    const { provider, model = '', instruction = '' } = step ?? {}
    if ((team || tokenLimit) && typeof provider === 'string' && Object.hasOwn(web, provider))
      return { provider, model: '', instruction: '' }
    if (!providers.has(provider)) throw Error('不支持这个客户端。')
    if (typeof model !== 'string' || (model && !validModel.test(model))) throw Error('模型 ID 格式无效。')
    if (!cli.has(provider) && !model) throw Error('请指定模型 ID。')
    if (typeof instruction !== 'string' || instruction.length > 1000)
      throw Error('每一步的要求最多 1000 个字符。')
    return { provider, model, instruction: instruction.trim() }
  })
  return { prompt, mode, steps: clean, demo, ...options }
}

// An explicit local rehearsal never dispatches to a provider.
async function rehearse(spec, index, signal, previous) {
  await delay(650 + index * 180, undefined, { signal })
  const head = '离线演练 · 第 ' + (index + 1) + ' 步（未调用模型）\n\n'
  const sample = spec.prompt.length > 120 ? spec.prompt.slice(0, 120) + '…' : spec.prompt
  const context = previous ? '已接收上一棒的 ' + previous.length + ' 个字符。\n' : ''
  const role = spec.mode === 'relay' ? spec.steps[index].instruction || '按默认要求处理' : '独立处理'
  return head + context + role + '\n任务片段\n' + sample
}

// Rehearse the actual dispatch, parsing and handoff path without sending user content.
async function sample(spec, index, signal, replyTo) {
  if (spec.team?.rounds) {
    await delay(460 + (index % spec.steps.length) * 90, undefined, { signal })
    return sampleDiscussion(spec, index, replyTo)
  }
  await delay(460 + index * 90, undefined, { signal })
  if (spec.team) {
    const parts = [
      '提出读书会主题',
      '为主题设计讨论问题',
      '设计开场活动',
      '安排时间',
      '列出所需材料',
      '拟写邀请语',
    ]
    const replies = [
      '主题为「书里的一座城」。',
      '如果你能走进书中的城市，第一站会去哪里？',
      '每人用一句话描述一个书中的地点。',
      '破冰 5 分钟，讨论 30 分钟，分享 10 分钟。',
      '准备书签、便签与一张地图。',
      '带一本书，来一场纸上旅行吧。',
    ]
    if (index === 0)
      return JSON.stringify({ tasks: spec.steps.map((_, i) => ({ id: i + 1, task: parts[i] })) })
    if (index <= spec.steps.length) return replies[index - 1]
    return '离线演练 · 示例汇总\n\n' + replies.slice(0, spec.steps.length).join('\n')
  }
  if (!index)
    return '离线演练 · 示例续写\n\n书里的一座城。\n<concentus-handoff>{"progress":"已完成主题","next":"补充讨论问题"}</concentus-handoff>'
  return '如果你能走进书中的城市，第一站会去哪里？'
}

export async function execute(spec, { invoke, signal, emit, manual, timeoutMs = 300_000 }) {
  if (spec.team || spec.tokenLimit) {
    return workflow(spec, {
      signal,
      emit,
      async call({ index, stepIndex, prompt, tokenLimit, replyTo, onDelta }) {
        signal.throwIfAborted()
        const { provider, model } = spec.steps[stepIndex]
        if (spec.demo) return sample(spec, index, signal, replyTo)
        if (Object.hasOwn(web, provider)) return manual(index, prompt)
        const deadline = AbortSignal.timeout(timeoutMs)
        const combined = AbortSignal.any([signal, deadline])
        try {
          const result = await invoke({
            provider,
            model,
            prompt,
            signal: combined,
            ...(onDelta && {
              onDelta: (text) => {
                if (!combined.aborted) onDelta(text)
              },
            }),
            ...(tokenLimit && { tokenLimit }),
          })
          combined.throwIfAborted()
          return result
        } catch (error) {
          signal.throwIfAborted()
          if (deadline.aborted) throw Error('等待模型超时，请缩短任务后重试。')
          throw error
        }
      },
    })
  }
  async function run(index, previous) {
    signal.throwIfAborted()
    const { provider, model } = spec.steps[index]
    const prompt = spec.mode === 'relay' ? relayPrompt(spec, index, previous) : spec.prompt
    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = AbortSignal.any([signal, deadline])
    emit({ index, status: 'running' })
    try {
      const output = spec.demo
        ? await rehearse(spec, index, combined, previous)
        : await invoke({ provider, model, prompt, signal: combined })
      combined.throwIfAborted()
      emit({ index, status: 'done', output })
      return output
    } catch (error) {
      signal.throwIfAborted()
      emit({
        index,
        status: 'error',
        error: deadline.aborted ? '等待模型超时，请缩短任务后重试。' : error.message,
      })
      return null
    }
  }

  if (spec.mode !== 'relay') {
    await Promise.all(spec.steps.map((_, i) => run(i)))
    return
  }
  let previous = ''
  for (let i = 0; i < spec.steps.length; i++) {
    if (previous === null) emit({ index: i, status: 'skipped' })
    else previous = await run(i, previous)
  }
}
