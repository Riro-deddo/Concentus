import type { Run, Spec, Step } from './data'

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
  const answers = own
    ? spec.thread?.turns
        .at(-1)
        ?.answerOptions?.filter((a) => a.provider === step.provider && a.model === step.model)
        .map((a) => a.id)
    : spec.thread?.sharedAnswers
  return { own, directed: !!size, answers }
}
