import web from '../shared/web.json' with { type: 'json' }
import { translator } from '../shared/language.mjs'
import { scanPrivacy } from '../shared/privacy-review.mjs'
import { runMixed } from '../shared/web-tasks.mjs'
import { workflow } from '../shared/workflow.mjs'

// Explicit allowlist. Future clients or manual desktop handoffs must not
// become destinations merely because they were added to the shared registry.
const site = (id, name) => Object.freeze({ id, name, url: web[id].url })
export const sites = Object.freeze([
  site('deepseekWeb', 'DeepSeek'),
  site('doubaoWeb', 'Doubao'),
  site('moonshotWeb', 'Kimi'),
])

export function inspect(text) {
  const flags = scanPrivacy(text)
  return flags.includes('credential') ? 'secret' : flags.length ? 'private' : ''
}

// User input may never arrive. Stop listening as soon as this specific
// answer settles, and ignore a late reply even if another task is open.
async function waitForReply(signal, onStep, step) {
  signal.throwIfAborted()
  let abort
  const stopped = new Promise((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const reply = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return onStep(step)
    })
    return await Promise.race([reply, stopped])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// The hosted workspace has no server transport, billing, storage or account
// access. Only a user can move a reviewed prompt or reply between websites.
export async function runTask({ mode, ids, prompt, lang = 'zh', limit = 4096 }, signal, onStep) {
  signal.throwIfAborted()
  const t = translator(lang)
  const invalid = () => Error(t('请检查任务模式和所选网站。', 'Check the task mode and selected sites.'))
  if (!['single', 'compare', 'relay', 'team'].includes(mode) || !['zh', 'en'].includes(lang)) throw invalid()
  if (
    !Array.isArray(ids) ||
    ids.length > sites.length ||
    (mode === 'single' ? ids.length !== 1 : ids.length < 2)
  )
    throw invalid()
  const selected = [...ids]
  if (new Set(selected).size !== selected.length || selected.some((id) => !sites.some((s) => s.id === id)))
    throw invalid()
  if (mode === 'relay' && (!Number.isInteger(limit) || limit < 256 || limit > 32768))
    throw Error(t('接力预算须为 256 至 32768 的整数。', 'Choose a whole relay budget from 256 to 32768.'))
  if (typeof prompt !== 'string' || prompt.length > 12000 || !prompt.trim() || prompt.includes('\0'))
    throw Error(t('请输入不超过 12000 字的任务。', 'Enter a task of up to 12,000 characters.'))
  function check(text) {
    if (inspect(text) === 'secret')
      throw Error(t('内容疑似含有凭据，请移除后重试。', 'Remove possible credentials and try again.'))
  }
  check(prompt)

  const steps = selected.map((provider) => ({ provider, model: '', instruction: '' }))
  const spec = { prompt, language: lang, steps, demo: false }
  const group = new AbortController()
  const lifetime = AbortSignal.any([signal, group.signal])
  let final
  async function ask(index, stepIndex, text, stage) {
    check(text)
    const reply = await waitForReply(lifetime, onStep, {
      index,
      id: selected[stepIndex],
      prompt: text,
      stage,
    })
    lifetime.throwIfAborted()
    if (typeof reply !== 'string' || reply.length > 64000 || !reply.trim() || reply.includes('\0'))
      throw Error(t('请提交不超过 64000 字的回复。', 'Enter a reply of up to 64,000 characters.'))
    check(reply)
    return reply
  }
  function observe(row) {
    if (row.status === 'error') throw Error(row.error || t('步骤失败。', 'Step failed.'))
    if (row.status === 'done' && (row.final || mode === 'single')) final = row.output
  }

  try {
    if (mode === 'single' || mode === 'compare') {
      await runMixed(
        { ...spec, mode: mode === 'single' ? 'single' : 'parallel' },
        lifetime,
        (_, row) => observe(row),
        () => {
          throw invalid()
        },
        (index, text) => ask(index, index, text, 'answer'),
      )
    } else {
      // The shared workflow owns the handoff parser, independent first
      // responses, cross-review barrier and final answer assembly. A turn
      // index identifies a reply, whereas stepIndex identifies its website.
      const plan =
        mode === 'relay'
          ? { mode: 'relay', tokenLimit: limit }
          : { mode: 'parallel', team: { lead: 0, reviewer: 0, independent: true, rounds: 1 } }
      await workflow(
        { ...spec, ...plan },
        {
          signal: lifetime,
          emit: observe,
          call: ({ index, stepIndex, prompt }) => {
            const stage =
              mode === 'relay'
                ? 'relay'
                : index === 0
                  ? 'lead'
                  : index === 2 * steps.length + 1
                    ? 'review'
                    : 'member'
            return ask(index, stepIndex, prompt, stage)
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
