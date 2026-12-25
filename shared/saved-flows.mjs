import { validateBudget } from './budget.mjs'

export const flowKey = 'concentus:flows:v1'

// Keep only reusable routing choices. A discovered slot can contain transient metadata.
function savedStep(step, providers) {
  const { provider, model, policy, budget } = step ?? {}
  if (
    typeof provider !== 'string' ||
    !provider ||
    (providers && !Object.hasOwn(providers, provider)) ||
    typeof model !== 'string' ||
    (model && !/^[a-z0-9][a-z0-9_.:/-]{0,127}(?:\[1m\])?$/i.test(model))
  )
    throw Error('请重新选择有效的模型。')
  const clean = { provider, model }
  if (policy !== undefined) {
    if (
      !['fixed', 'latest', 'smart', 'value', 'domestic'].includes(policy) ||
      (policy === 'latest' && !model)
    )
      throw Error('请检查选模策略。')
    clean.policy = policy
  }
  if (policy === 'value') {
    if (!Number.isFinite(budget) || budget < 0) throw Error('请填写非负的 OpenRouter 单价上限。')
    clean.budget = budget
  }
  return clean
}

export function autoPool(draft) {
  const byId = new Map(draft.slots.map((s) => [s.id, s]))
  return draft.selected.map((id) => savedStep(byId.get(id)))
}

export function validPool(value, providers) {
  if (!Array.isArray(value) || !value.length) return false
  try {
    return value.every((step) => {
      const saved = savedStep(step, providers)
      return Object.keys(step).every((key) => Object.hasOwn(saved, key))
    })
  } catch {
    return false
  }
}

export function cleanFlow(input, providers) {
  const {
    id,
    name,
    updatedAt,
    prompt,
    mode,
    demo,
    steps,
    compare,
    lead,
    autoLead,
    reviewer,
    rounds,
    live,
    blind,
    tokenLimit,
  } = input
  if (typeof id !== 'string' || !id.trim() || !Number.isSafeInteger(updatedAt) || updatedAt < 0)
    throw Error('组合记录无效。')
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 48)
    throw Error('组合名称需为 1 到 48 个字符。')
  if (typeof prompt !== 'string' || prompt.length > 12000) throw Error('任务描述最多 12000 个字符。')
  if (!['single', 'parallel', 'relay'].includes(mode) || typeof demo !== 'boolean')
    throw Error('执行模式无效。')
  if (
    input.auto !== undefined &&
    (typeof input.auto !== 'boolean' || (input.auto && (mode !== 'parallel' || compare || input.blind)))
  )
    throw Error('执行模式无效。')
  if (
    autoLead !== undefined &&
    (autoLead !== true || mode !== 'parallel' || input.auto || compare || blind || lead !== undefined)
  )
    throw Error('请选择有效的主模型和检验模型。')
  if (!Array.isArray(steps) || (mode === 'single' ? steps.length !== 1 : steps.length < (input.auto ? 1 : 2)))
    throw Error(mode === 'single' || input.auto ? '请选择一个模型。' : '请至少选择两个模型。')
  const flow = {
    id,
    name: name.trim(),
    updatedAt,
    prompt,
    mode,
    demo,
    steps: steps.map((s) => savedStep(s, providers)),
  }
  if (input.auto) return { ...flow, auto: true }
  if (mode === 'parallel') {
    if (compare !== undefined && typeof compare !== 'boolean') throw Error('执行模式无效。')
    if (compare) flow.compare = true
    else {
      const valid = (index) =>
        index === undefined || (Number.isInteger(index) && index >= 0 && index < steps.length)
      if (!valid(lead) || !valid(reviewer)) throw Error('请选择有效的主模型和检验模型。')
      // Only new presets can explicitly opt into automatic lead selection.
      // Missing indices in older records always meant the first participant.
      if (autoLead) flow.autoLead = true
      else flow.lead = lead ?? 0
      if (reviewer !== undefined) flow.reviewer = reviewer
      if (rounds !== undefined) {
        if (!Number.isInteger(rounds) || rounds < 0 || rounds > 3) throw Error('讨论轮数应为 0 至 3 的整数。')
        flow.rounds = rounds
      }
      if (live !== undefined && typeof live !== 'boolean') throw Error('请重新选择讨论方式。')
      if (blind !== undefined && typeof blind !== 'boolean') throw Error('请重新选择讨论方式。')
      if (blind) {
        if (live || rounds !== 1 || input.callBudget !== undefined) throw Error('请重新选择讨论方式。')
        flow.blind = true
      }
      if (live && rounds) {
        flow.live = true
        if (input.callBudget !== undefined) flow.callBudget = validateBudget(input, steps.length)
      }
    }
  }
  if (mode === 'relay') {
    if (!Number.isInteger(tokenLimit) || tokenLimit < 256 || tokenLimit > 32768)
      throw Error('每棒输出预算应为 256 至 32768 个 Token 的整数。')
    flow.tokenLimit = tokenLimit
  }
  return flow
}

export function snapshotFlow(draft, name, id = crypto.randomUUID()) {
  const { selected, slots, prompt, mode, compare, demo, lead, reviewer, rounds, live, tokenLimit } = draft
  if (new Set(selected).size !== selected.length) throw Error('请重新选择参与模型。')
  const review = selected.indexOf(reviewer)
  const autoLead = mode === 'parallel' && !compare && !draft.auto && !draft.blind && lead === undefined
  return cleanFlow({
    id,
    name,
    updatedAt: Date.now(),
    prompt,
    mode,
    demo,
    compare,
    auto: draft.auto,
    steps: selected.map((key) => slots.find((s) => s.id === key)),
    ...(autoLead ? { autoLead: true } : { lead: Math.max(0, selected.indexOf(lead)) }),
    // An explicit reviewer stays pinned when the lead changes. An omitted one follows the lead.
    reviewer: review < 0 ? undefined : review,
    rounds,
    live,
    blind: draft.blind,
    callBudget: draft.callBudget,
    tokenLimit: tokenLimit ?? 4096,
  })
}

export function restoreFlow(flow) {
  const { steps, prompt, mode, demo, compare, lead, reviewer, rounds, live, tokenLimit } = flow
  const slots = steps.map((step) => ({ ...step, id: crypto.randomUUID(), instruction: '' }))
  return {
    prompt,
    mode,
    demo,
    compare,
    auto: flow.auto,
    slots,
    selected: slots.map((s) => s.id),
    lead: lead === undefined ? undefined : slots[lead].id,
    reviewer: reviewer === undefined ? undefined : slots[reviewer].id,
    // Loading a pre-discussion combination must not add calls or share reports with peers.
    rounds: mode === 'parallel' && !compare ? (rounds ?? 0) : undefined,
    live: mode === 'parallel' && !compare ? live === true : undefined,
    blind: flow.blind,
    callBudget: flow.callBudget,
    tokenLimit,
  }
}

export function readFlows(providers, storage) {
  let records
  try {
    records = JSON.parse((storage ?? localStorage).getItem(flowKey) || '[]')
  } catch {
    return []
  }
  if (!Array.isArray(records)) return []
  const flows = new Map()
  for (const record of records) {
    try {
      const flow = cleanFlow(record, providers)
      if (!flows.has(flow.id)) flows.set(flow.id, flow)
    } catch {
      // A damaged record must not hide the other workflows.
    }
  }
  return [...flows.values()]
}

export function persistFlows(flows, storage = localStorage) {
  storage.setItem(flowKey, JSON.stringify(flows.map((flow) => cleanFlow(flow))))
}
