import web from './web.json' with { type: 'json' }
import { materialPrompt } from './materials.mjs'
import { relayPrompt } from './relay.mjs'

const isWeb = (step) => Object.hasOwn(web, step.provider)

// v0.10 and earlier rejected larger batches. Keep the original page usable while
// that process is running without ever resubmitting an unsuccessful paid request.
export const exceedsLegacyCapacity = (spec) => spec.steps.length > 6

export async function runMixed(
  spec,
  signal,
  update,
  stream,
  handoff,
  supportsDiscussions = true,
  supportsLanguage = true,
) {
  signal.throwIfAborted()
  // All reservations belong to one server ledger, including retries of a subset.
  // The budget endpoint rejects unsupported routes before it makes a paid call.
  if (spec.limits) return stream(spec, signal, update, handoff)
  // Decide before dispatch. Never replay a potentially paid request on an error or a dropped connection.
  const localEnglish = spec.language === 'en' && !supportsLanguage
  if (localEnglish && spec.demo && !spec.team && !spec.tokenLimit) {
    const { sampleAnswer } = await import('./sample-task.mjs')
    let previous = ''
    for (const [index] of spec.steps.entries()) {
      signal.throwIfAborted()
      const output = sampleAnswer(spec, index, spec.mode === 'relay' ? previous : '')
      update(index, { status: 'done', output })
      previous = output
    }
    return
  }
  const legacyBatch = !supportsDiscussions && exceedsLegacyCapacity(spec)
  const webResume = spec.resume && spec.steps.slice(spec.resume.length).every(isWeb)
  if (legacyBatch && spec.tokenLimit && !spec.demo && !webResume && spec.steps.some((step) => !isWeb(step)))
    throw Error('请重启新版服务以便设置每棒的 Token 上限。')
  // For older services keep automatic token-limited relays native. A single
  // browser handoff does not enforce provider token limits.
  if (
    (spec.resume && (spec.demo || webResume)) ||
    (localEnglish && (spec.team || (spec.tokenLimit && (spec.demo || spec.steps.every(isWeb))))) ||
    (!supportsDiscussions && (spec.team?.rounds || (legacyBatch && (spec.team || spec.tokenLimit))))
  ) {
    const { browserDiscussion } = await import('./browser-discussion.mjs')
    return browserDiscussion(spec, signal, update, stream, handoff)
  }
  // A single stream keeps the plan and all concurrent reports in the same run.
  if (spec.team || spec.tokenLimit) return stream(spec, signal, update, handoff)
  if (legacyBatch && spec.demo) {
    for (const [index, step] of spec.steps.entries()) {
      signal.throwIfAborted()
      const offline = isWeb(step) ? { provider: 'codex', model: '', instruction: '' } : step
      await stream({ ...spec, mode: 'single', steps: [offline] }, signal, (_, row) => update(index, row))
    }
    return
  }
  if (!legacyBatch && !spec.steps.some(isWeb)) return stream(spec, signal, update)
  if (spec.demo) {
    // The server rehearses locally; it never needs a web account or model ID.
    const steps = spec.steps.map((step) =>
      isWeb(step) ? { provider: 'codex', model: '', instruction: step.instruction } : step,
    )
    return stream(
      {
        mode: spec.mode,
        prompt: spec.prompt,
        steps,
        demo: true,
        ...(spec.language && { language: spec.language }),
      },
      signal,
      update,
    )
  }

  async function manual(index, prompt) {
    signal.throwIfAborted()
    try {
      const output = await handoff(index, prompt)
      signal.throwIfAborted()
      if (output === null) update(index, { status: 'skipped' })
      else if (typeof output === 'string' && output.trim()) update(index, { status: 'done', output })
      else throw Error('没有收到手动提交的回复。')
      return output
    } catch (error) {
      signal.throwIfAborted()
      update(index, { status: 'error', error: error?.message || '未能接收手动提交的回复。' })
      return null
    }
  }

  async function automatic(indices, prompt) {
    signal.throwIfAborted()
    const steps = indices.map((index) => {
      const { provider, model, material } = spec.steps[index]
      return { provider, model, instruction: '', ...(material && { material }) }
    })
    const request = { mode: steps.length === 1 ? 'single' : 'parallel', steps, prompt, demo: false }
    if (spec.sharedMaterial) request.sharedMaterial = spec.sharedMaterial
    if (spec.language) request.language = spec.language
    if (spec.mode === 'relay') request.handoff = true

    // A failed stream should not undo completed siblings or settle pending web steps.
    const pending = new Set(indices)
    let answer = null
    try {
      await stream(request, signal, (offset, result) => {
        const index = indices[offset]
        if (signal.aborted || !pending.has(index)) return
        if (result.status === 'done') {
          if (typeof result.output !== 'string' || !result.output.trim())
            result = { status: 'error', error: '模型没有返回文本。' }
          else answer = result.output
        }
        if (['done', 'error', 'skipped', 'stopped'].includes(result.status)) pending.delete(index)
        update(index, result)
      })
      signal.throwIfAborted()
      if (pending.size) throw Error('服务连接已中断。')
      return answer
    } catch (error) {
      signal.throwIfAborted()
      for (const index of pending)
        update(index, { status: 'error', error: error?.message || '模型调用失败。' })
      return null
    }
  }

  if (spec.mode === 'relay') {
    let previous = ''
    for (const [index, step] of spec.steps.entries()) {
      signal.throwIfAborted()
      if (previous === null) update(index, { status: 'skipped' })
      else {
        const prompt = relayPrompt(spec, index, previous)
        previous = isWeb(step)
          ? await manual(index, materialPrompt(spec, index, prompt))
          : await automatic([index], prompt)
      }
    }
    return
  }

  const jobs = []
  const indices = []
  for (const [index, step] of spec.steps.entries()) {
    if (isWeb(step)) jobs.push(manual(index, materialPrompt(spec, index, spec.prompt)))
    else indices.push(index)
  }
  if (indices.length) {
    async function dispatch() {
      if (!legacyBatch) return automatic(indices, spec.prompt)
      for (const index of indices) await automatic([index], spec.prompt)
    }
    jobs.push(dispatch())
  }
  await Promise.all(jobs)
}
