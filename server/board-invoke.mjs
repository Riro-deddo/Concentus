import { randomUUID } from 'node:crypto'
import { turn, maxText } from '../shared/board-turn.mjs'
import { excerpt } from '../shared/discussion-context.mjs'
import { translator } from '../shared/language.mjs'
import { validWorkspaceStep } from '../shared/workspace-models.mjs'
import { BudgetError, createTaskBudget } from './task-budget.mjs'
import { createApiDispatch } from './api-dispatch.mjs'

const key = ({ provider, model }) => provider + ':' + model
// Keep exact provider receipts for display. For budget comparisons only,
// round each amount up to a whole nanodollar.
function nano(amount) {
  const units = Math.round(amount * 1e9)
  return units / 1e9 < amount ? units + 1 : units
}

function reply(output, { recipients, replyTo, source }, t) {
  if (typeof output !== 'string' || !output.trim())
    throw Error(t('模型没有返回完整文本。', 'The model returned no complete text.'))
  // Accept one complete JSON code fence. Any commentary outside the fence,
  // invalid JSON or an ambiguous recipient must remain private to the user.
  const original = output.trim()
  const fenced =
    original.length <= maxText * 6 + 1024 && /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/i.exec(original)
  const body = fenced ? fenced[1].trim() : original
  let data
  // Never parse a clipped prefix. A complete JSON string can use six bytes
  // per escaped code unit. Only a single flat object may select a recipient.
  if (body.length <= maxText * 6 + 1024) {
    try {
      data = JSON.parse(body)
    } catch {
      // Ordinary prose is still useful to the user, but cannot route a turn.
    }
  }
  const raw = typeof data?.text === 'string' && data.text.trim() ? data.text.trim() : original
  const text = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF]/gu, '\uFFFD')
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    // JSON.parse keeps only the last value of duplicate keys. Count field
    // separators outside strings as well to reject ambiguous routing.
    const fields = body.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1
    const count = Object.keys(data).length
    if (fields === 1 && count === 1 && data.silent === true) return null
    if (
      fields === 2 &&
      count === 2 &&
      typeof data.text === 'string' &&
      data.text.trim() &&
      text === raw &&
      data.text.length <= maxText &&
      recipients.has(data.to) &&
      !source.some((m) => m.text.includes(body) || m.text.trim() === text)
    )
      return { text, to: data.to, replyTo }
  }
  return { text: excerpt(text, maxText, t), to: 'user', replyTo }
}

// The board verifies the selected routes against fresh discovery. Freeze
// their exact identities and prices for the lifetime of this approval.
export function createBoardInvoker({ members, language, calls, usd, clients }) {
  const t = translator(language)
  if (
    !Array.isArray(members) ||
    !members.length ||
    members.length > 100 ||
    !members.every(validWorkspaceStep) ||
    new Set(members.map(key)).size !== members.length ||
    !Number.isSafeInteger(calls) ||
    calls < 1 ||
    calls > 100
  )
    throw new BudgetError(t('请检查协作成员和调用次数。', 'Check board members and the call limit.'))
  if (
    usd !== undefined &&
    (!Number.isFinite(usd) ||
      usd < 0.000001 ||
      usd > 1000 ||
      members.some((m) => m.provider !== 'openrouter'))
  )
    throw new BudgetError(
      t(
        '美元上限仅支持 OpenRouter，范围为 0.000001 至 1000。',
        'USD limits require OpenRouter and an amount from 0.000001 to 1,000.',
      ),
    )
  const limits = usd === undefined ? { calls } : { calls, usd, outputTokens: 1024 }
  const cap = usd === undefined ? Infinity : nano(usd)
  const routes = new Map()
  const charges = []
  // Fresh per-turn budgets share the same API counters for this approval.
  const apiDispatch = createApiDispatch(clients, { language, steps: members })
  function prepare(step) {
    const budget = createTaskBudget({
      steps: [step],
      language,
      limits,
      apiDispatch,
      invoke: (request) => clients.invoke(request),
      quote: (model) => clients.quote?.(model),
    })
    const { reservedUsd } = budget.preflight([{ index: 0 }])
    return { budget, reserved: nano(reservedUsd), fingerprint: budget.fingerprint() }
  }
  for (const { provider, model } of members) {
    const step = { provider, model }
    routes.set(key(step), { step, fingerprint: prepare(step).fingerprint })
  }

  function totals(sentOnly = false) {
    let spent = 0,
      reserved = 0,
      unknown = 0
    for (const entry of charges) {
      if (sentOnly && !entry.sent) continue
      if (entry.billed !== undefined) spent += entry.billed
      else {
        reserved += entry.reserved
        unknown++
      }
    }
    return { spent, reserved: reserved / 1e9, unknown }
  }

  // Admission and completion must use the same units, including unknown bills.
  function exposure() {
    let used = 0
    for (const entry of charges) used += entry.billed === undefined ? entry.reserved : nano(entry.billed)
    return used
  }
  function checkFunds(extra = 0) {
    if (exposure() + extra > cap)
      throw new BudgetError(
        t('剩余预算不足以预留下次调用费用。', 'Insufficient budget to reserve the next call.'),
      )
  }

  async function invoke({
    member,
    messages,
    read,
    signal,
    checkSource,
    onStart,
    onCharge,
    onWithdraw,
    onSent,
  }) {
    signal.throwIfAborted()
    const self = typeof member === 'string' ? member : validWorkspaceStep(member) && key(member)
    const route = routes.get(self)
    if (!route || charges.length >= calls)
      throw new BudgetError(t('模型或调用次数超出批准范围。', 'Model or call count outside this approval.'))
    const context = turn(self, routes, messages, read, t)
    checkSource?.(context.source, context.prompt)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(300_000)])
    const { step } = route
    const plan = prepare(step)
    if (plan.fingerprint !== route.fingerprint)
      throw new BudgetError(t('模型报价已变化，请重新批准。', 'Model prices changed. Approve again.'))
    checkFunds(plan.reserved)

    // Reserve before the first await. Recheck shared funds and the quote
    // after persistence, just before the provider receives the prompt.
    const entry = {
      reserved: plan.reserved,
      billed: step.provider === 'ollama' ? 0 : undefined,
      // Only this channel supplies a charge callback. An opaque marker lets
      // an outstanding invoice settle without keeping provider metadata.
      ticket: step.provider === 'openrouter' ? randomUUID() : undefined,
    }
    charges.push(entry)
    let persisted = false,
      sent = false
    try {
      onCharge(totals())
      await onStart()
      persisted = true
      deadline.throwIfAborted()
      checkFunds()
      const output = await plan.budget.invoke(
        { ...step, language, prompt: context.prompt, signal: deadline },
        () => {
          deadline.throwIfAborted()
          checkFunds()
          onSent?.()
          entry.sent = sent = true
        },
        ({ reportedUsd }) => {
          // An estimated cost is not a receipt. Keep the reservation for
          // missing bills, including failed or interrupted provider calls.
          if (reportedUsd === undefined) return
          const first = entry.billed === undefined
          entry.billed = reportedUsd
          onCharge(totals(), first && { ticket: entry.ticket, reserved: entry.reserved, reportedUsd })
        },
      )
      deadline.throwIfAborted()
      return reply(output, context, t)
    } finally {
      if (!sent) {
        charges.splice(charges.indexOf(entry), 1)
        onCharge(totals())
        if (persisted) await onWithdraw?.()
      }
    }
  }
  // Late receipts for earlier calls can arrive while a new reservation
  // is saving. Withdrawing that reservation must retain those receipts.
  return {
    invoke,
    atLimit: () => cap !== Infinity && exposure() >= cap,
    receipts: () => totals(true),
    projected: () => totals(),
    unsettled: () =>
      charges.flatMap((entry) =>
        entry.sent && entry.ticket && entry.billed === undefined ? [entry.ticket] : [],
      ),
  }
}
