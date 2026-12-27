import { rankModels, type RoutingContext } from '../shared/model-performance.mjs'
import type { autoPlan } from '../shared/auto-plan.mjs'
import type { Draft } from './Composer'
import { type Client, type Run, type Step } from './data'
import { readProfiles, profileKey } from './modelProfiles'
import { learnTask } from '../shared/answer-review.mjs'

export { checkAnswer } from '../shared/answer-checks.mjs'
export { correctionRequest } from '../shared/answer-review.mjs'
export { runMixed } from '../shared/web-tasks.mjs'
export { recordDispatch } from './dispatchScope'

// Never send the connection inventory. A provider receives only the payload
// constructed by the adapter. These IDs stay between the UI and local service.
export function apiApproval(task: Run, clients: Client[], source?: Run, backup?: Step) {
  if (task.demo) return
  const recipients = new Set(task.steps.map((step) => step.provider))
  if (backup) recipients.add(backup.provider)
  const routes: Record<string, string> = {}
  for (const client of clients)
    if (client.apiStatus && recipients.has(client.id)) routes[client.id] = client.apiStatus.revision
  if (!Object.keys(routes).length) return
  const taskId = source?.apiTaskId ?? (source && /^[0-9a-f-]{36}$/.test(source.id) ? source.id : task.id)
  return { taskId, attemptId: task.id, prior: source?.apiCalls ?? {}, routes, part: 0 }
}

// Capture what was known when the user approved the task. Never rerank
// a history entry using newer samples, or send these details to a provider.
export function selectionDetails({
  draft,
  plan,
  routing,
}: {
  draft: Draft
  plan?: ReturnType<typeof autoPlan>
  routing: RoutingContext
}): Run['selection'] {
  const ids = plan?.selected ?? draft.selected
  const ordered = plan ? rankModels(draft.prompt, draft.selected, routing) : []
  const ranks = new Map(
    ordered.map(({ id, score }, i) => [
      id,
      {
        rank: i + 1,
        tied: ordered[i - 1]?.score === score || ordered[i + 1]?.score === score,
      },
    ]),
  )
  const pinned = new Set(draft.materials?.map((m) => m.to))
  const policies = new Map(draft.slots.map((s) => [s.id, s.policy]))
  return ids.map((id) => ({
    ...ranks.get(id),
    ...(pinned.has(id) && { recipient: true }),
    ...(policies.get(id) && { policy: policies.get(id) }),
    ...(!plan &&
      draft.mode === 'parallel' &&
      !draft.compare &&
      !draft.blind &&
      !draft.lead && { autoLead: true }),
  }))
}

export function rememberTask(run: Run) {
  try {
    const prior = readProfiles()
    const updated = learnTask(prior, run)
    if (updated !== prior) localStorage.setItem(profileKey, JSON.stringify(updated))
  } catch {
    // A full or unavailable profile store must never prevent saving an answer.
  }
}
