import { createApiDispatch } from './api-dispatch.mjs'
import { apiError } from './api-settings.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const valid = (id) => typeof id === 'string' && uuid.test(id)
const limit = 4096

// An approval is local metadata. Never copy it to a provider, prompt, diagnostic
// or exported result. The saved counters let the user resume after a restart.
export function apiAttempts(clients) {
  const records = new Map()
  return (spec, input) => {
    if (!clients.apiLimits || spec.demo) return
    const ids = new Set(spec.steps.map((s) => s.provider).filter((id) => Object.hasOwn(cloud, id)))
    if (!ids.size) return
    const { language, steps } = spec
    function reject() {
      throw apiError('stale', language)
    }
    function verifyRoutes() {
      for (const id of ids) {
        const status = clients.apiSettings(id).settings
        // An outdated tab cannot silently start using a newly enabled proxy.
        if (
          input
            ? input.routes?.[id] !== status.revision
            : status.enabled || status.maxCalls || status.maxOutput
        )
          reject()
      }
    }
    verifyRoutes()
    if (!input) return { verifyRoutes, dispatch: createApiDispatch(clients, { steps, language }) }
    const { taskId, attemptId, part, prior } = input
    if (
      !valid(taskId) ||
      !valid(attemptId) ||
      !Number.isSafeInteger(part) ||
      part < 0 ||
      !prior ||
      typeof prior !== 'object' ||
      Array.isArray(prior) ||
      Object.entries(prior).some(([id, n]) => !Object.hasOwn(cloud, id) || !Number.isSafeInteger(n) || n < 0)
    )
      reject()
    const record = records.get(taskId) ?? { parts: new Map(), used: {} }
    if (part <= (record.parts.get(attemptId) ?? -1)) reject()
    const used = { ...record.used }
    for (const [id, value] of Object.entries(prior)) used[id] = Math.max(used[id] ?? 0, value)
    return {
      verifyRoutes,
      dispatch: createApiDispatch(clients, {
        steps,
        language,
        used,
        onReserve(provider, count) {
          used[provider] = count
        },
      }),
      used,
      // Only the accepted owner of this task may commit this attempt.
      commit() {
        record.parts.set(attemptId, part)
        record.used = used
        records.delete(taskId)
        records.set(taskId, record)
        if (records.size > limit) records.delete(records.keys().next().value)
      },
    }
  }
}
