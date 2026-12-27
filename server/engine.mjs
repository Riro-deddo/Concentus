import { availableParallelism, freemem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import catalog from '../shared/cloud.json' with { type: 'json' }
import { translator } from '../shared/language.mjs'
import { validModel } from '../shared/model-id.mjs'
import { validateResume } from '../shared/relay-checkpoint.mjs'
import { validateTeamCheckpoint } from '../shared/team-checkpoint.mjs'
import { validMaterials, materialPrompt } from '../shared/materials.mjs'
import { relayPrompt } from '../shared/relay.mjs'
import web from '../shared/web.json' with { type: 'json' }
import { validateRounds, workflow } from '../shared/workflow.mjs'
import { validateBlind } from '../shared/blind-review.mjs'
import { createScheduler } from '../shared/concurrency.mjs'
import { scheduleCall } from './task-pool.mjs'
import { validateBudget } from '../shared/budget.mjs'
import {
  BudgetError,
  budgetSteps,
  relayOutputLimit,
  validateLimits,
  validateRoutes,
} from '../shared/budget-controls.mjs'
import { createTaskBudget, prepareTaskBudget } from './task-budget.mjs'
import { sampleAnswer, sampleTask } from '../shared/sample-task.mjs'
import { sampleDiscussion } from '../shared/sample-discussion.mjs'

const cli = new Set(['codex', 'agy', 'gemini', 'claude', 'qwencli'])
const providers = new Set([...cli, 'ollama', 'openwebui', 'pangu', ...Object.keys(catalog)])
export { validModel }

export function validate(input) {
  const { mode, steps, demo = false, language } = input ?? {}
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : ''
  if (input?.handoff === true) {
    if (mode !== 'single' || demo || !prompt || Buffer.byteLength(prompt) > 1024 * 1024 + 64 * 1024)
      throw Error('接力内容无效或过长，请缩短上一棒的回答。')
  } else if (!prompt || prompt.length > 12000) throw Error('请输入 1 到 12000 个字符。')
  if (!['single', 'parallel', 'relay'].includes(mode) || typeof demo !== 'boolean')
    throw Error('执行模式无效。')
  // A user-approved reachable prefix may contain only the first relay leg.
  const prefix = mode === 'relay' && input.tokenLimit && input.relayPrefix === true
  const minimum = prefix ? 1 : 2
  if (!Array.isArray(steps) || (mode === 'single' ? steps.length !== 1 : steps.length < minimum))
    throw Error(mode === 'single' ? '请选择一个模型。' : '请至少选择 2 个模型。')
  const { team, tokenLimit } = input
  const options = prefix ? { relayPrefix: true } : {}
  if (language !== undefined) {
    if (language !== 'en' && language !== 'zh') throw Error('请选择中文或英文。')
    options.language = language
  }
  if (input.automatic !== undefined) {
    if (input.automatic !== true || !(mode === 'single' || team?.auto === true))
      throw Error(translator(language)('自动模式设置无效。', 'Invalid Auto mode.'))
    options.automatic = true
  }
  if (team !== undefined) {
    const valid = (i) => Number.isInteger(i) && i >= 0 && i < steps.length
    if (mode !== 'parallel' || !valid(team?.lead) || !valid(team?.reviewer))
      throw Error('请选择参与本次协作的主模型和检验模型。')
    const rounds = validateRounds(team.rounds)
    if ((team.live !== undefined && typeof team.live !== 'boolean') || (team.live && !rounds))
      throw Error('实时讨论需要设置每人 1 至 3 次回应。')
    const callBudget = validateBudget(team, steps.length)
    if (
      (team.independent !== undefined && (team.independent !== true || !rounds)) ||
      (team.auto !== undefined &&
        (team.auto !== true ||
          !team.independent ||
          !team.live ||
          rounds !== 2 ||
          team.blind ||
          team.lead !== 0 ||
          team.reviewer !== steps.length - 1 ||
          callBudget === undefined ||
          callBudget > steps.length + 2 + Math.min(steps.length, 3)))
    )
      throw Error(
        translator(language)(
          '独立首答或自动协作设置无效。',
          'Invalid independent or automatic discussion settings.',
        ),
      )
    options.team = {
      ...(team.independent && { independent: true }),
      ...(team.auto && { auto: true }),
      lead: team.lead,
      reviewer: team.reviewer,
      ...(rounds && { rounds }),
      ...(team.blind && { blind: true }),
      ...(team.live && { live: true }),
      ...(callBudget !== undefined && { callBudget }),
    }
  }
  if (tokenLimit !== undefined) {
    if (mode !== 'relay' || !Number.isInteger(tokenLimit) || tokenLimit < 256 || tokenLimit > 32768)
      throw Error('每棒输出预算应为 256 至 32768 个 Token 的整数。')
    options.tokenLimit = tokenLimit
  }
  const resume = validateResume(input.resume, mode, tokenLimit, steps.length)
  if (resume) options.resume = resume
  if (!validMaterials(input))
    throw Error(
      translator(language)('附件无效或超过 12000 字符。', 'Invalid attachments or over 12,000 characters.'),
    )
  if (input.sharedMaterial) options.sharedMaterial = input.sharedMaterial
  if (team?.independent && input.materialEnds !== undefined) {
    const ends = input.materialEnds
    // Only local offsets, never source names. The shared evidence parser
    // validates each boundary against the actual attachment text.
    options.materialEnds =
      Array.isArray(ends) &&
      ends.length === steps.length + 1 &&
      ends.every((group) => Array.isArray(group) && group.every(Number.isSafeInteger))
        ? ends
        : []
  }
  const clean = steps.map((step) => {
    const attachment = step?.material ? { material: step.material } : {}
    const { provider, model = '', instruction = '' } = step ?? {}
    if ((team || tokenLimit) && typeof provider === 'string' && Object.hasOwn(web, provider))
      return { provider, model: '', instruction: '', ...attachment }
    if (!providers.has(provider)) throw Error('不支持这个客户端。')
    if (typeof model !== 'string' || (model && !validModel.test(model))) throw Error('模型 ID 格式无效。')
    if (!cli.has(provider) && !model) throw Error('请指定模型 ID。')
    if (typeof instruction !== 'string' || instruction.length > 1000)
      throw Error('每一步的要求最多 1000 个字符。')
    return { provider, model, instruction: instruction.trim(), ...attachment }
  })
  if (team) validateBlind(team, clean, demo)
  if (team?.auto && new Set(clean.map((s) => s.provider + '|' + s.model.toLowerCase())).size !== clean.length)
    throw Error(translator(language)('自动协作需要不同的模型。', 'Auto requires distinct models.'))
  const limits = validateLimits(input.limits, language)
  if (limits) {
    if (demo || input.handoff === true)
      throw new BudgetError(
        translator(language)(
          '任务预算仅适用于完整的实际任务。',
          'Budgets require a complete, non-demo task.',
        ),
      )
    options.limits = limits
    if (tokenLimit && limits.outputTokens !== undefined) {
      if (limits.outputTokens < 256)
        throw new BudgetError(
          translator(language)(
            '接力每棒至少需要 256 个 Token。',
            'Relay requires at least 256 output tokens per turn.',
          ),
        )
      options.tokenLimit = Math.min(tokenLimit, limits.outputTokens)
    }
  }
  const spec = { prompt, mode, steps: clean, demo, ...options }
  const checkpoint = validateTeamCheckpoint(input.resumeTeam, spec)
  if (checkpoint) spec.resumeTeam = checkpoint
  if (spec.team?.live && limits?.calls !== undefined) {
    // The discussion policy counts saved turns. A new task budget counts
    // only this run. Keep the opening, all proposals and one reviewer.
    const used = (checkpoint?.rows.length ?? (spec.team.auto ? 1 : 0)) + (checkpoint?.quiet?.length ?? 0)
    const missing =
      steps.length -
      [...(checkpoint?.rows ?? []), ...(checkpoint?.quiet ?? [])].filter(
        (row) => row.index > 0 && row.index <= steps.length,
      ).length
    const required = missing + (checkpoint || spec.team.auto ? 1 : 2)
    if (limits.calls < required)
      throw new BudgetError(
        translator(language)(
          '本次实时讨论至少需要 ' + required + ' 次调用，含最终检验。',
          'This live discussion needs at least ' + required + ' calls including the final review.',
        ),
      )
    spec.team.callBudget = Math.min(spec.team.callBudget ?? Infinity, used + limits.calls)
  }
  if (limits) validateRoutes(limits, budgetSteps(spec), language)
  return spec
}

// An explicit local rehearsal never dispatches to a provider.
async function rehearse(spec, index, signal, previous) {
  await delay(650 + (index % 5) * 180, undefined, { signal })
  return sampleAnswer(spec, index, previous)
}

// Rehearse the actual dispatch, parsing and handoff path without sending user content.
async function sample(spec, index, signal, replyTo, recoveryPass) {
  // The isolated native recovery harness must shut down while real work is
  // pending, even if WebKit coalesces several timer ticks. Never gate user runs.
  if (recoveryPass) {
    const pass = recoveryPass
    if ((pass === 'first' && index > 0) || (pass === 'second' && index >= 3)) {
      await delay(30000, undefined, { signal })
      throw Error('Native recovery fixture did not shut down')
    }
  }
  await delay(460 + (index % 5) * 90, undefined, { signal })
  return spec.team?.rounds ? sampleDiscussion(spec, index, replyTo) : sampleTask(spec, index)
}

function hostResources() {
  return { cores: availableParallelism(), freeBytes: freemem() }
}

export async function execute(
  spec,
  {
    invoke,
    quote,
    apiDispatch,
    budget = prepareTaskBudget(spec, { invoke, quote }, apiDispatch),
    executionDetails = false,
    streamAnswers = false,
    signal,
    emit: send,
    manual,
    checkMaterials,
    timeoutMs = 300_000,
    recoveryPass,
    resources = hostResources,
  },
) {
  const t = translator(spec.language)
  const language = spec.language === 'en' ? { language: 'en' } : {}
  const local = createScheduler({ steps: spec.steps, signal, demo: spec.demo, resources })
  function schedule(index, run) {
    const provider = spec.demo ? 'demo' : spec.steps[index].provider
    // Manual steps carry their own reply ticket, never a model slot. Acquire
    // before reading the latest discussion, starting a timeout or reserving cost.
    return local(index, () => (Object.hasOwn(web, provider) ? run() : scheduleCall(provider, run, signal)))
  }

  // Keep usage out of prompts and provider output. Persist acknowledged
  // counters while a provider may still be holding the stream open.
  const counters = new Map()
  function onUsage(index) {
    return (usage) => {
      if (signal.aborted) return
      const row = counters.get(index) ?? {}
      let changed = false
      for (const key of ['inputTokens', 'outputTokens']) {
        const value = usage?.[key]
        if (Number.isSafeInteger(value) && value >= 0 && row[key] !== value) {
          row[key] = value
          changed = true
        }
      }
      counters.set(index, row)
      if (changed) publishAccounting(index)
    }
  }
  // Hold the first running event until attachment and budget checks pass.
  // A rejected step must not look like an invocation, even briefly or to
  // clients which did not request detailed timing and billing records.
  const starts = new Map()
  function admit(index, summary, effectiveTokenLimit) {
    const start = starts.get(index)
    if (start) {
      starts.delete(index)
      send({
        ...start,
        ...(budget && { budget: summary }),
        ...(executionDetails && effectiveTokenLimit && { effectiveTokenLimit }),
      })
    }
  }
  // Measure admitted calls only. A queue wait or restored checkpoint must
  // never look like another invocation. Uncapped tasks can still report cost.
  const details = new Map()
  const guarded = !!apiDispatch && !spec.demo && spec.steps.some((s) => Object.hasOwn(catalog, s.provider))
  const apiRows = new Map()
  const fragments = new Map()
  const failedApis = new Set()
  const meter =
    budget ??
    ((executionDetails || guarded) && !spec.demo ? createTaskBudget({ ...spec, invoke, quote }) : undefined)
  function publishAccounting(index) {
    const detail = details.get(index)
    if (!detail || signal.aborted) return
    const { start, ...cost } = detail
    send({
      index,
      status: 'running',
      attempted: true,
      elapsedMs: Math.max(0, Math.round(performance.now() - start)),
      ...cost,
      ...counters.get(index),
      ...(budget && { budget: budget.summary() }),
    })
  }
  function dispatch(index, step) {
    if (guarded && Object.hasOwn(catalog, step.provider)) {
      if (apiRows.has(index) || failedApis.has(step.provider))
        throw new BudgetError(
          t(
            '此 API 的步骤已暂停，请核对后重试。',
            'This API is paused for this task. Review before retrying.',
          ),
        )
      apiRows.set(index, step.provider)
    }
    checkMaterials?.()
    if (!meter) {
      admit(index)
      return invoke(step)
    }
    return meter.invoke(
      step,
      (summary, effectiveTokenLimit) => {
        if (executionDetails)
          details.set(index, {
            start: performance.now(),
            ...(effectiveTokenLimit && { effectiveTokenLimit }),
          })
        admit(index, summary, effectiveTokenLimit)
      },
      (charge) => {
        if (!details.has(index)) return
        Object.assign(details.get(index), charge)
        if (charge.reportedUsd !== undefined) publishAccounting(index)
      },
      apiDispatch,
    )
  }
  function emit(event) {
    if (apiRows.has(event.index)) {
      // Store only the text that passed the stream's key and protocol filters.
      // An interrupted answer is useful locally but must not enter a review.
      if (event.delta !== undefined)
        fragments.set(event.index, (fragments.get(event.index) ?? '') + event.delta)
      if (event.status !== 'running') {
        if (event.status === 'error') {
          failedApis.add(apiRows.get(event.index))
          const output = fragments.get(event.index)
          if (output && !event.output) event = { ...event, output }
        }
        fragments.delete(event.index)
      }
    }
    if (executionDetails && event.status !== 'running' && !event.carried && !spec.demo) {
      const timing = details.get(event.index)
      if (timing) {
        const { start, ...cost } = timing
        event = {
          ...event,
          ...cost,
          attempted: true,
          elapsedMs: Math.max(0, Math.round(performance.now() - start)),
        }
        details.delete(event.index)
      }
    }
    if (!spec.demo && (budget || checkMaterials || guarded) && event.delta === undefined) {
      if (event.status === 'running') {
        starts.set(event.index, event)
        return
      }
      if (starts.delete(event.index) && event.status === 'error') event = { ...event, attempted: false }
      if (budget) event = { ...event, budget: budget.summary() }
    }
    if (!counters.has(event.index) || !['done', 'error', 'skipped'].includes(event.status)) return send(event)
    const usage = counters.get(event.index)
    counters.delete(event.index)
    send({ ...usage, ...event })
  }

  // Start each deadline on admission, never while waiting in the queue.
  async function timed(action) {
    signal.throwIfAborted()
    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = AbortSignal.any([signal, deadline])
    try {
      const result = await action(combined)
      combined.throwIfAborted()
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (deadline.aborted)
        throw Object.assign(
          Error(
            t('等待模型超时，请缩短任务后重试。', 'The model timed out. Shorten the task and try again.'),
          ),
          { code: 'ETIMEDOUT' },
        )
      throw error
    }
  }

  if (spec.team || spec.tokenLimit) {
    return workflow(spec, {
      replyLimits: {
        routes: guarded && spec.team?.live ? apiDispatch.plan(spec).routes : undefined,
        allow: budget?.allowReply,
      },
      signal,
      emit,
      schedule,
      relayLimit(index) {
        const planned = budget?.preview?.relayLimits?.[index - (spec.resume?.length ?? 0)]
        if (planned) return planned
        const step = spec.steps[index]
        const rate = !spec.demo && step.provider === 'openrouter' ? quote?.(step.model) : undefined
        const limit = guarded ? apiDispatch.outputLimit(step.provider, spec.tokenLimit) : spec.tokenLimit
        return relayOutputLimit(limit, rate?.model === step.model ? rate : undefined)
      },
      async call({ index, stepIndex, prompt, tokenLimit, replyTo, onDelta }) {
        signal.throwIfAborted()
        if (failedApis.size && spec.team && index > spec.steps.length)
          throw new BudgetError(
            t(
              '有 API 步骤未完成，后续协作已暂停。请核对后再继续。',
              'An API step did not finish. Further collaboration is paused until you review it.',
            ),
          )
        const { provider, model } = spec.steps[stepIndex]
        if (spec.demo) return sample(spec, index, signal, replyTo, recoveryPass)
        prompt = materialPrompt(spec, stepIndex, prompt)
        if (Object.hasOwn(web, provider)) {
          checkMaterials?.()
          admit(index)
          return manual(index, prompt)
        }
        return timed((combined) =>
          dispatch(index, {
            provider,
            model,
            prompt,
            ...language,
            signal: combined,
            onUsage: onUsage(index),
            ...(onDelta && {
              onDelta: (text) => {
                if (!combined.aborted) onDelta(text)
              },
            }),
            ...(tokenLimit && { tokenLimit }),
          }),
        )
      },
    })
  }
  async function run(index, previous) {
    let streaming = streamAnswers === true && spec.mode !== 'relay'
    try {
      const output = await schedule(index, () => {
        signal.throwIfAborted()
        const { provider, model } = spec.steps[index]
        const original = spec.mode === 'relay' ? relayPrompt(spec, index, previous) : spec.prompt
        const prompt = materialPrompt(spec, index, original)
        emit({ index, status: 'running' })
        return timed((combined) =>
          spec.demo
            ? rehearse(spec, index, combined, previous)
            : dispatch(index, {
                provider,
                model,
                prompt,
                ...language,
                signal: combined,
                onUsage: onUsage(index),
                ...(streaming && {
                  onDelta(delta) {
                    if (streaming && !combined.aborted && typeof delta === 'string' && delta)
                      emit({ index, status: 'running', delta })
                  },
                }),
              }),
        )
      })
      signal.throwIfAborted()
      emit({ index, status: 'done', output })
      return output
    } catch (error) {
      signal.throwIfAborted()
      emit({ index, status: 'error', error: error?.message || '模型调用失败。' })
      return null
    } finally {
      // A late provider callback must never reopen a settled comparison row.
      streaming = false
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
