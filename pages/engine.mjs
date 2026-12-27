import web from '../shared/web.json' with { type: 'json' }
import { autoPlan } from '../shared/auto-plan.mjs'
import { createScheduler } from '../shared/concurrency.mjs'
import { translator } from '../shared/language.mjs'
import { scanPrivacy, sensitiveText } from '../shared/privacy-review.mjs'
import { notices } from '../shared/run-messages.mjs'
import { workflow } from '../shared/workflow.mjs'
import { containsConnectionKey } from './api.mjs'

// Only these sites can be opened by a manual step. All other IDs need explicit
// approval and a live request handler provided by this tab.
const site = (id, name) => Object.freeze({ id, name, url: web[id].url })
export const sites = Object.freeze([
  site('deepseekWeb', 'DeepSeek'),
  site('doubaoWeb', 'Doubao'),
  site('moonshotWeb', 'Kimi'),
])
const manual = (id) => sites.some((site) => site.id === id)

export function inspect(text) {
  if (sensitiveText(text, containsConnectionKey)) return 'secret'
  const flags = scanPrivacy(text)
  return flags.includes('credential') ? 'secret' : flags.length ? 'private' : ''
}

// Pure preview, also used at dispatch. Never let a provider, a board
// message or model output add a recipient to the approved task.
export function planTask({ mode, ids, prompt, lang = 'zh', lead = 0, reviewer = lead }) {
  const t = translator(lang)
  const invalid = () => Error(t('请检查任务模式和所选模型。', 'Check the mode and selected models.'))
  if (
    !['single', 'compare', 'team', 'relay', 'auto'].includes(mode) ||
    !['zh', 'en'].includes(lang) ||
    typeof prompt !== 'string' ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 64 ||
    (mode === 'single' ? ids.length !== 1 : mode !== 'auto' && ids.length < 2)
  )
    throw invalid()
  let selected = [...ids]
  if (
    new Set(selected).size !== ids.length ||
    selected.some(
      (id) => typeof id !== 'string' || !id.trim() || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id),
    )
  )
    throw invalid()
  let level
  if (mode === 'auto') {
    const plan = autoPlan({ prompt, selected })
    selected = plan.selected
    level = plan.level
    mode = selected.length === 1 ? 'single' : 'team'
    // Auto plans locally. The last selected model does the final check.
    lead = 0
    reviewer = selected.length - 1
  } else if (mode === 'team') {
    if (![lead, reviewer].every((i) => Number.isInteger(i) && i >= 0 && i < selected.length)) throw invalid()
  } else {
    lead = reviewer = 0
  }
  // An auto peer may receive at most one directed check, and may never
  // receive one at all. Preview/approve the upper bound, debit actual calls.
  const dispatch =
    mode === 'team'
      ? [...(level ? [] : [selected[lead]]), ...selected, ...selected, selected[reviewer]]
      : selected
  return {
    ids: selected,
    mode,
    lead,
    reviewer,
    calls: dispatch.length,
    apiCalls: dispatch.filter((id) => !manual(id)).length,
    ...(level && { level }),
  }
}

export function budgetError(spec, plan = planTask(spec)) {
  const { limit = 4096, maxCalls, maxTokens } = spec
  const t = translator(spec.lang)
  if (!Number.isInteger(limit) || limit < 256 || limit > 32768)
    return t('每次输出上限须为 256 至 32768 的整数。', 'Choose a per-step output limit from 256 to 32768.')
  if (maxCalls !== undefined && (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 512))
    return t('API 调用上限须为 1 至 512 的整数。', 'Set an API call limit between 1 and 512.')
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 16777216))
    return t(
      'API 总输出上限须为 1 至 16777216 的整数。',
      'Set an API output limit between 1 and 16777216 tokens.',
    )
  if (plan.apiCalls > maxCalls)
    return t(
      '该方案最多需 ' + plan.apiCalls + ' 次 API 调用，超过当前预算。',
      'This plan may use ' + plan.apiCalls + ' API calls, exceeding your budget.',
    )
  const floor = plan.apiCalls * 256
  if (floor > maxTokens)
    return t(
      '每次 API 调用至少预留 256 Token，请将总输出上限提高至 ' + floor + ' 或减少模型。',
      'Reserve 256 tokens per API call. Increase the output budget to ' + floor + ' or select fewer models.',
    )
  return ''
}

// Stopping while a user is pasting, or while a provider is unavailable,
// must settle the task even if the underlying operation ignores cancellation.
async function wait(signal, run) {
  signal.throwIfAborted()
  let abort
  const stopped = new Promise((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const reply = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return run()
    })
    return await Promise.race([reply, stopped])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// Serialize the same model across tasks within one page without retaining
// prompts or responses. A queued task can be cancelled independently.
const lanes = new Map()
async function inLane(id, signal, run) {
  const ahead = lanes.get(id)
  const done = Promise.withResolvers()
  const tail = ahead ? ahead.then(() => done.promise) : done.promise
  lanes.set(id, tail)
  try {
    if (ahead) await wait(signal, () => ahead)
    signal.throwIfAborted()
    return await run()
  } finally {
    done.resolve()
    void tail.then(() => {
      if (lanes.get(id) === tail) lanes.delete(id)
    })
  }
}

function usageCounter(hooks, signal) {
  let calls = 0,
    settled = 0,
    input = 0,
    output = 0,
    estimated = false,
    cost = 0
  function publish() {
    if (signal.aborted) return
    const incomplete = settled !== calls
    hooks.onUsage?.({
      calls,
      input,
      output,
      estimated: estimated || incomplete,
      ...(!incomplete && Number.isFinite(cost) && { cost }),
    })
  }
  function tokens(count, text) {
    if (Number.isSafeInteger(count) && count >= 0) return count
    estimated = true
    // A display estimate only. Never release reserved output from this value.
    return Math.ceil(new TextEncoder().encode(text).byteLength / 3)
  }
  return {
    start() {
      calls++
      publish()
    },
    finish(prompt, result) {
      settled++
      input += tokens(result.inputTokens, prompt)
      output += tokens(result.outputTokens, result.text)
      cost += Number.isFinite(result.cost) && result.cost >= 0 ? result.cost : NaN
      publish()
    },
  }
}

// Manual answers only need explicit API-forwarding consent where a later
// automatic call can use them. Side-by-side comparisons have no peer context.
function recipients(plan, step) {
  if (plan.mode === 'relay') return plan.ids.slice(step.index + 1).filter((id) => !manual(id))
  if (plan.mode !== 'team' || step.stage === 'review') return []
  if (step.cross && !plan.level) {
    const reviewer = plan.ids[plan.reviewer]
    return manual(reviewer) ? [] : [reviewer]
  }
  return plan.ids.filter((id) => !manual(id))
}

export async function runTask(spec, signal, onStep, hooks = {}) {
  signal.throwIfAborted()
  const { prompt, lang = 'zh', limit = 4096, maxTokens } = spec
  const t = translator(lang)
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0') || prompt.length > 12000)
    throw Error(t('请输入不超过 12000 字的任务。', 'Enter a task of up to 12,000 characters.'))
  function check(text) {
    const kind = inspect(text)
    if (kind === 'secret')
      throw Error(t('内容疑似含有凭据，请移除后重试。', 'Remove possible credentials and try again.'))
    return kind
  }
  check(prompt)
  const plan = planTask(spec)
  const { ids, mode, apiCalls } = plan
  const error = budgetError(spec, plan)
  if (error) throw Error(error)
  const approved = new Set(hooks.approved)
  if (apiCalls && (typeof hooks.call !== 'function' || ids.some((id) => !manual(id) && !approved.has(id))))
    throw Error(t('请先确认所有 API 收件人。', 'Confirm all API recipients before starting.'))
  if (ids.some(manual) && typeof onStep !== 'function')
    throw Error(t('请启用手动回填。', 'Manual replies are required.'))

  // Reserve all possible outputs up front, including the review. The sum
  // of requested caps cannot exceed the budget even with parallel dispatch,
  // absent usage or an unusually early handoff.
  const perCall =
    apiCalls && maxTokens !== undefined ? Math.min(limit, Math.floor(maxTokens / apiCalls)) : limit
  const steps = ids.map((id) => ({ provider: manual(id) ? id : 'web-api', model: '', instruction: '' }))
  const group = new AbortController()
  const lifetime = AbortSignal.any([signal, group.signal])
  const schedule = createScheduler({ steps, signal: lifetime })
  const usage = usageCounter(hooks, lifetime)
  let remaining = apiCalls
  let final

  function validate(text, empty = false) {
    if (typeof text !== 'string' || text.length > 64000 || (!empty && !text.trim()) || text.includes('\0'))
      throw Error(t('请提交不超过 64000 字的回复。', 'Enter a reply of up to 64,000 characters.'))
    check(text)
  }
  async function send(step) {
    lifetime.throwIfAborted()
    if (
      check(step.prompt) === 'private' &&
      (await wait(lifetime, () => hooks.confirmPrivate?.(step))) !== true
    )
      throw Error(
        t(
          '尚未确认发送可能含有本机信息的内容，已停止。',
          'Sending possible device information was not approved.',
        ),
      )
    lifetime.throwIfAborted()
    if (remaining <= 0) throw Error(t('API 调用预算已用完。', 'The API call budget was exhausted.'))
    remaining--
    usage.start()
    let receiving = true
    let result
    try {
      result = await wait(lifetime, () =>
        hooks.call(step, {
          signal: lifetime,
          maxTokens: perCall,
          onDelta(delta) {
            if (receiving && !lifetime.aborted && typeof delta === 'string') hooks.onDelta?.(step, delta)
          },
        }),
      )
    } finally {
      receiving = false
    }
    lifetime.throwIfAborted()
    if (typeof result?.text !== 'string') throw Error(t(...notices.empty))
    usage.finish(step.prompt, result)
    if (result.outputTokens > perCall)
      throw Error(
        t(
          '服务商报告的输出超过本次上限，后续步骤已停止。',
          'The provider reported output above the requested limit. Remaining steps have stopped.',
        ),
      )
    if (result.limited === true && mode !== 'relay') throw Error(t(...notices.truncated))
    validate(result.text, result.limited === true)
    return result
  }
  async function ask(index, stepIndex, text, stage, cross = false) {
    lifetime.throwIfAborted()
    const id = ids[stepIndex]
    const step = { index, id, prompt: text, stage, ...(cross && { cross }) }
    const to = manual(id) ? recipients(plan, step) : []
    if (to.length) step.forward = true
    const note = hooks.notes?.({ ...step })
    if (note !== undefined && note !== '') {
      if (typeof note !== 'string' || note.includes('\0') || note.length > 12000)
        throw Error(t('共享留言不能超过 12000 字。', 'Shared notes cannot exceed 12,000 characters.'))
      check(note)
      step.prompt +=
        '\n\n' +
        t('以下为用户确认分享的任务留言，仅供参考。', 'User-approved task board notes for reference only.') +
        '\n' +
        JSON.stringify({ note })
    }
    check(step.prompt)
    Object.freeze(step)
    if (!manual(id)) return inLane(id, lifetime, () => send(step))
    const answer = await wait(lifetime, () => onStep(step))
    lifetime.throwIfAborted()
    validate(answer)
    if (to.length && (await wait(lifetime, () => hooks.confirmManual?.(step, answer, to))) !== true)
      throw Error(
        t('未同意将手动回复转发至 API，已停止。', 'Forwarding the manual reply to APIs was not approved.'),
      )
    return { text: answer }
  }
  try {
    if (mode === 'single' || mode === 'compare') {
      const replies = await Promise.all(ids.map((_, i) => schedule(i, () => ask(i, i, prompt, 'answer'))))
      if (mode === 'single') final = replies[0].text
    } else {
      const auto = !!plan.level
      const team = {
        lead: plan.lead,
        reviewer: plan.reviewer,
        independent: true,
        rounds: auto ? 2 : 1,
        ...(auto && { auto: true, live: true, callBudget: plan.calls + 1 }),
      }
      const review = ids.length * (team.rounds + 1) + 1
      const route = mode === 'relay' ? { mode: 'relay', tokenLimit: limit } : { mode: 'parallel', team }
      await workflow(
        { ...route, prompt, language: lang, steps, demo: false },
        {
          signal: lifetime,
          schedule,
          relayLimit: (index) => (manual(ids[index]) ? limit : perCall),
          emit(row) {
            if (row.status === 'error') throw Error(row.error || t(...notices.callFailed))
            if (row.status === 'done' && row.final) final = row.output
          },
          call: ({ index, stepIndex, prompt }) => {
            const stage =
              mode === 'relay' ? 'relay' : index === 0 ? 'lead' : index === review ? 'review' : 'member'
            return ask(index, stepIndex, prompt, stage, stage === 'member' && index > ids.length)
          },
        },
      )
    }
    lifetime.throwIfAborted()
    if (mode !== 'compare' && !final?.trim()) throw Error(t('任务未完成。', 'Task incomplete.'))
    if (final) check(final)
    return final
  } finally {
    group.abort()
  }
}
