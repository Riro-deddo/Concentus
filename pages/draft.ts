import type { Spec } from './engine.mjs'
import { apiId, type Words } from './model'

export type Draft = Omit<Spec, 'lang'>
export type Quote = { text: string; label: string }

export function blank(): Draft {
  return { mode: 'compare', ids: ['deepseekWeb', 'moonshotWeb'], prompt: '', limit: 4096 }
}

// Pick allowed configuration fields explicitly. A Job also holds prior turns,
// notes, user content, and a live controller that must never follow a new task.
export function nextDraft({ mode, ids, limit, lead, reviewer, maxCalls, maxTokens }: Draft): Draft {
  return { mode, ids: [...ids], limit, lead, reviewer, maxCalls, maxTokens, prompt: '' }
}

export function participants(draft: Draft, ids: string[]): Draft {
  const role = (index?: number) => {
    if (index === undefined) return undefined
    const next = ids.indexOf(draft.ids[index])
    return next < 0 ? undefined : next
  }
  return { ...draft, ids, lead: role(draft.lead), reviewer: role(draft.reviewer) }
}

// The API picker controls only API slots in mixed tasks. Initial website
// defaults are replaced on first connection. Preserve explicit mixed order.
export function applyModels(draft: Draft, picked: string[]): Draft {
  let index = 0
  const ids = draft.ids.some(apiId)
    ? draft.ids.flatMap((id) => (!apiId(id) ? [id] : index < picked.length ? [picked[index++]] : []))
    : []
  ids.push(...picked.slice(index))
  const next = participants(draft, ids)
  if (ids.length === 1 && draft.mode !== 'single') next.mode = 'auto'
  return next
}

export function fullPrompt(question: string, quote: Quote | undefined, { t }: Words) {
  if (!quote) return question
  return (
    question + '\n\n' + t('引用回复（仅作参考）', 'Quoted reply (for reference only)') + '\n' + quote.text
  )
}
