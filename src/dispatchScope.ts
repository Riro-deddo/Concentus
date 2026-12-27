import type { Run, Spec, Step } from './data'
import { t } from './i18n'
import { optionsOf, type PriorPlan } from '../shared/conversation.mjs'

// Persistence and history hydration replace Run objects. Retain only the short-lived
// local run keys, not a second log of recipients, content or file names.
const submitted = new Map<string, number>()
export function recordDispatch(run: Run) {
  if (run.demo) return
  submitted.set(run.id, run.time)
  if (submitted.size > 40) submitted.delete(submitted.keys().next().value!)
}
export const hasDispatch = (run: Run) => submitted.get(run.id) === run.time

export function dispatchScope(spec: Spec, step: Step, slot: number) {
  const size = spec.thread?.isolated
    ? (spec.thread.attachmentLengths?.[slot] ?? 0)
    : (step.material?.length ?? 0)
  const own = !!spec.thread?.isolated && (step.material?.length ?? 0) > size
  const turns = spec.thread?.turns ?? []
  const history = turns.flatMap((turn, i) => {
    const refs = own
      ? turn.answerOptions
          ?.filter((a) => a.provider === step.provider && a.model === step.model)
          .map((a) => a.id)
      : (turn.references ?? (i === turns.length - 1 ? spec.thread?.sharedAnswers : undefined))
    if (spec.thread?.isolated && !(own && refs?.length)) return []
    const round = turn.round && Number.isSafeInteger(turn.round) && turn.round > 0 ? turn.round : undefined
    return [{ round, index: i, refs: Array.isArray(refs) ? refs.filter(Number.isSafeInteger) : undefined }]
  })
  const counts = spec.materialCounts ?? spec.materialEnds?.map((ends) => ends.length)
  const shared = spec.sharedMaterial ? counts?.[0] : 0
  const direct = size && slot >= 0 ? counts?.[slot + 1] : 0
  const files = shared === undefined || direct === undefined ? undefined : shared + direct
  const answers = history.at(-1)?.refs
  return { own, directed: !!size, answers, history, files }
}

function roundLabel(round: number | undefined, index: number) {
  return round
    ? t('第 ' + round + ' 轮', 'Turn ' + round)
    : t('本次片段 ' + (index + 1), 'Excerpt ' + (index + 1) + ' in this request')
}

export function newRecipient(baseline: PriorPlan, step: Step) {
  return !baseline.recipients.some((a) => a.provider === step.provider && a.model === step.model)
}

// Compare plans, never infer what the provider actually received. Older turns
// in the current scope are a subset of the immediately preceding plan.
export function scopeDelta(
  spec: Spec,
  step: Step,
  scope: ReturnType<typeof dispatchScope>,
  baseline?: PriorPlan,
) {
  if (!spec.thread || !baseline) return
  const added = newRecipient(baseline, step)
  const { turns } = spec.thread
  const fresh = scope.history.flatMap(({ round, index, refs }, i) => {
    const latest = index === turns.length - 1
    if (!latest && !added && !baseline.isolated) return []
    const turn = turns[index]
    const options = !latest && !added ? optionsOf(turn) : undefined
    if (!latest && !added && !options) return [t('无法比较来源', 'Source uncertain')]
    const extra = options
      ? refs?.filter(
          (id) => !options.some((o) => o.id === id && o.provider === step.provider && o.model === step.model),
        )
      : refs
    if (options && !extra?.length) return []
    return [roundLabel(round, i) + (extra?.length ? ' ' + extra.map((id) => '#' + id).join(', ') : '')]
  })
  return [
    added && t('新增接收者', 'New recipient'),
    t('相比上轮计划新增上文 · ', 'New history vs previous plan · ') + (fresh.join(' / ') || t('无', 'None')),
    scope.files ? t('本次新增资料 ', 'New materials · ') + scope.files : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

// This renders both sides of the confirmation. No parsing or copying of prose.
export function scopeDetails({ history, files }: ReturnType<typeof dispatchScope>) {
  const count = history.reduce((n, { refs }) => n + (refs?.length || 1), 0)
  const unknown = history.some(({ refs }) => refs?.length === 0)
  const refs = history.map(
    ({ round, refs }, i) =>
      roundLabel(round, i) + (refs?.length ? ' ' + refs.map((id) => '#' + id).join(', ') : ''),
  )
  return [
    history.length && t(history.length + ' 轮', history.length + (history.length === 1 ? ' turn' : ' turns')),
    history.length &&
      (unknown
        ? t('含截短片段，见预览', 'Includes clipped excerpts, see preview')
        : t(count + ' 段', count + (count === 1 ? ' excerpt' : ' excerpts'))),
    t('附件与引用 ', 'Attachments & references ') + (files ?? '—'),
    history.length > 0 && refs.join(' / '),
  ]
    .filter(Boolean)
    .join(' · ')
}
