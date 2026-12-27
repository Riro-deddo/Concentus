import { carriedResults } from '../shared/relay-checkpoint.mjs'
import { comparisonPlan, comparisonRequest, taskSnapshot } from '../shared/task-checkpoint.mjs'
import { autoPool } from '../shared/saved-flows.mjs'
import { continuationTotals, runRows } from './data'
import { guardReplies } from './privacyGate'
import { runMixed } from '../shared/web-tasks.mjs'
import { correctionRequest } from '../shared/answer-review.mjs'
import { checkAnswer } from '../shared/answer-checks.mjs'
import { recordDispatch } from './dispatchScope'
import { rankModels, type RoutingContext } from '../shared/model-performance.mjs'
import type { autoPlan } from '../shared/auto-plan.mjs'
import type { Draft } from './Composer'
import { api, isCloud, type Client, type Run, type Spec, type Step, type Result } from './data'
import { connectionPlan } from '../shared/connection-plan.mjs'
import { t } from './i18n'
import { readProfiles, profileKey } from './modelProfiles'
import { learnTask } from '../shared/answer-review.mjs'

export async function stream(
  spec: Spec,
  signal: AbortSignal,
  update: (index: number, result: Result) => void,
  handoff?: (index: number, prompt: string) => Promise<string | null>,
  budgetStamp?: string,
  materialKey?: string,
  approval?: {
    taskId: string
    attemptId: string
    prior: Record<string, number>
    routes: Record<string, string>
    part: number
  },
  routeStamp?: string,
  catalogPins?: Record<string, string>,
  transport?: { id: string; schedule: (value: import('./taskSessions').Schedule) => void },
) {
  // An older server must reject the new route instead of silently running independent calls.
  const path = spec.limits
    ? 'budget-run'
    : spec.resumeTeam
      ? 'resume-team'
      : spec.resume
        ? 'resume-relay'
        : spec.team?.blind
          ? 'blind-review'
          : spec.team?.callBudget
            ? 'live-budget'
            : spec.team?.live
              ? 'live'
              : spec.team?.rounds
                ? 'discussion'
                : spec.team || spec.tokenLimit
                  ? 'workflow'
                  : 'run'
  const endpoint = spec.team?.independent ? 'independent/' + path : path
  const body = {
    ...spec,
    ...(approval &&
      spec.steps.some((s) => isCloud(s.provider)) && {
        apiApproval: { ...approval, part: approval.part++ },
      }),
    ...(materialKey && (spec.sharedMaterial || spec.steps.some((s) => s.material)) && { materialKey }),
    ...(routeStamp && !spec.demo && { routeStamp }),
    executionDetails: true,
    ...(!spec.demo && !spec.team && spec.mode !== 'relay' && { streamAnswers: true }),
    ...(spec.limits && { budgetStamp }),
    ...(!spec.limits && catalogPins && { catalogPins }),
  }
  const response = transport
    ? await (
        await import('./taskTransport')
      ).taskTransport(endpoint, body, signal, transport.id, transport.schedule)
    : await api(endpoint, body, signal)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let replyError: unknown
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      throw replyError ?? Error(t('服务连接已中断。', 'Connection to the local service was interrupted.'))
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      const { finished, index, ticket, ...result } = JSON.parse(line)
      if (finished) return
      if (ticket && handoff && result.status === 'handoff') {
        // Do not block delivery of sibling reports while a web reply is being entered.
        void handoff(index, result.webPrompt)
          .then((output) => api('reply', { ticket, output }, signal))
          .catch((error) => {
            replyError = error
            void reader.cancel().catch(() => {})
          })
      } else update(index, result)
    }
  }
}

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

// Recheck required API calls under the run lock before touching either
// history record. Omit optional live speakers, restored rows and all text.
export async function checkContinuation(
  spec: Spec,
  approval: ReturnType<typeof apiApproval>,
  signal: AbortSignal,
) {
  if (!approval || spec.demo) return
  const { required, optional } = connectionPlan(spec)
  const calls = spec.tokenLimit ? [...required, ...optional] : required
  const steps = calls.flatMap(({ index }) => {
    const { provider, model } = spec.steps[index]
    return isCloud(provider) ? [{ provider, model }] : []
  })
  if (!steps.length) return
  const answer = await api(
    'connection-plan',
    { language: spec.language, steps, apiApproval: approval },
    signal,
  )
  if ((await answer.json()).ready !== true)
    throw Error(t('请更新本地服务后重试。', 'Restart the updated local service and try again.'))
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

export function initialTask(spec: Spec, id: string, draft?: Draft, source?: Run, followId?: string) {
  const { resume, resumeTeam, thread = source?.thread, ...base } = spec
  const comparison = source && comparisonPlan(source)
  const carried: (Result | undefined)[] = resume
    ? carriedResults(resume, spec.language)
    : (comparison?.carried ?? [])
  if (source && resumeTeam) {
    for (const { index } of [...resumeTeam.rows, ...(resumeTeam.quiet ?? [])]) {
      const { inputTokens, outputTokens, ...row } = source.results[index]
      carried[index] = { ...row, carried: true }
    }
  }
  // Candidate routes stay local. The request above contains only approved participants.
  const pool = spec.automatic ? (source ? source.autoPool : draft && autoPool(draft)) : undefined
  // A standalone review retry has one recipient. Keep its correction request
  // on the wire and the original question in the conversation and history.
  const reviewRetry =
    source?.automatic &&
    source.mode === 'single' &&
    source.steps.length === 2 &&
    !spec.automatic &&
    spec.mode === 'single' &&
    spec.steps.length === 1 &&
    spec.steps[0].provider === source.steps[1].provider &&
    spec.steps[0].model === source.steps[1].model
  let task: Run = {
    ...base,
    ...(reviewRetry && {
      prompt: source.prompt,
      correctionChecks: source.correctionChecks,
      reviewInput: spec.prompt === source.prompt ? 'original' : 'guided',
    }),
    ...(pool && { autoPool: pool }),
    ...(source && { prior: continuationTotals(source) }),
    ...(thread && { thread: followId ? { ...thread, parentId: followId } : thread }),
    time: Date.now(),
    id,
    results: runRows(spec).map((_, i) => carried[i] ?? { status: 'waiting' }),
  }

  return task
}

// This closure owns every mutable field for one approved task. It can finish
// offscreen without changing the selected conversation or another task's draft.
export async function executeJob({
  spec,
  request,
  task,
  comparison,
  cancel,
  backup,
  ephemeral,
  notify,
  persist,
  publish,
  pendingReplies,
  approvedStamp,
  materialKey,
  approval,
  routeStamp,
  pins,
  transport,
  discussion,
  englishService,
}: {
  spec: Spec
  request: Spec
  task: Run
  comparison: ReturnType<typeof comparisonPlan>
  cancel: AbortController
  backup?: Step
  ephemeral: boolean
  notify: (message: string) => void
  persist: (snapshot: Run) => Promise<Run[]>
  publish: (run: Run) => void
  pendingReplies: import('./taskSessions').LiveTask['pending']
  approvedStamp?: string
  materialKey?: string
  approval: ReturnType<typeof apiApproval>
  routeStamp?: string
  pins?: Record<string, string>
  transport?: Parameters<typeof stream>[9]
  discussion: boolean
  englishService: boolean
}) {
  // Paint partial text at most once per frame. Never put stream fragments
  // into the history, even while waiting for an earlier disk commit.
  let frame = 0
  let warned = false
  const protect = guardReplies()
  let writing = Promise.resolve()
  function checkpoint(snapshot: Run) {
    if (ephemeral) return Promise.resolve([] as Run[])
    // Preserve commit order even when two privacy checks take different times.
    const saved = writing.then(async () => persist(await protect(snapshot)))
    writing = saved.then(
      () => {},
      () => {},
    )
    return saved.catch(() => {
      if (!warned)
        notify(t('断点保存失败，请导出重要结果。', 'Checkpoint unavailable. Export any important results.'))
      warned = true
      return undefined
    })
  }
  function update(index: number, result: Result) {
    if (cancel.signal.aborted || !task.results[index]) return
    if (result.apiCalls) {
      const { apiCalls, ...row } = result
      task = { ...task, apiCalls }
      result = row
    }
    if (result.budget) {
      const { budget, ...row } = result
      task = { ...task, budget }
      result = row
    }
    const old = task.results[index]
    if (result.delta !== undefined) {
      if (old.status !== 'running' || typeof result.delta !== 'string') return
      if (!spec.team?.live && (spec.team || spec.mode === 'relay')) return
      const output = (old.output ?? '') + result.delta
      task = { ...task, results: task.results.map((r, i) => (i === index ? { ...old, output } : r)) }
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          if (!cancel.signal.aborted) publish(task)
        })
      return
    }
    // Accounting frames update an admitted call without replacing its draft.
    if (result.status === 'running' && old.status === 'running') result = { ...old, ...result }
    // A large continuation only transports the excerpts the reviewer sees.
    // The full source was checked under the history lock before dispatch.
    if (result.carried && old.carried && result.status === 'done' && old.output !== undefined)
      result = { ...result, output: old.output }
    task = { ...task, results: task.results.map((r, i) => (i === index ? result : r)) }
    publish(task)
    if (
      !result.carried &&
      (result.status === 'done' ||
        result.status === 'error' ||
        // A provider can bill an uncapped request before any answer arrives.
        // Dispatch and accounting updates are durable, never streaming deltas.
        (result.status === 'running' && !task.demo) ||
        (result.status === 'skipped' && result.attempted))
    )
      void checkpoint(taskSnapshot(task))
  }
  function handoff(index: number, webPrompt: string) {
    return new Promise<string | null>((resolve, reject) => {
      const { signal } = cancel
      signal.throwIfAborted()
      function abort() {
        pendingReplies.delete(index)
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      pendingReplies.set(index, (value) => {
        pendingReplies.delete(index)
        signal.removeEventListener('abort', abort)
        resolve(value)
      })
      update(index, { ...task.results[index], status: 'handoff', webPrompt })
    })
  }
  try {
    const originalIndex = (i: number) => comparison?.remaining[i] ?? i
    await runMixed(
      comparison ? comparisonRequest(spec, comparison.remaining) : request,
      cancel.signal,
      (index, row) => update(originalIndex(index), row),
      (s, signal, update, reply) =>
        stream(s, signal, update, reply, approvedStamp, materialKey, approval, routeStamp, pins, transport),
      (index, prompt) => handoff(originalIndex(index), prompt),
      discussion,
      englishService,
    )
    const correction = correctionRequest(spec, task.results[0], backup)
    if (correction && !cancel.signal.aborted) {
      // Keep both calls and both usage records. Only the new, independently
      // constructed single request leaves this browser. No recursive retry.
      const first = task.results[0]
      task = {
        ...task,
        correctionChecks: checkAnswer(spec.prompt, first.output ?? '').failed,
        reviewInput: correction.prompt === spec.prompt ? 'original' : 'guided',
        steps: [...task.steps, ...correction.steps],
        results: [first, { status: 'waiting' }],
      }
      publish(task)
      if (!(await checkpoint(taskSnapshot(task))))
        throw Error(
          t('无法保存复核记录，未发起额外调用。', 'Could not save the review. No extra call was made.'),
        )
      cancel.signal.throwIfAborted()
      await stream(
        correction,
        cancel.signal,
        (_, row) => update(1, row),
        undefined,
        undefined,
        undefined,
        approval,
        routeStamp,
        pins,
        transport,
      )
    }
  } catch (e) {
    const error = cancel.signal.aborted ? t('已手动停止。', 'Stopped manually.') : (e as Error).message
    task = {
      ...task,
      results: taskSnapshot(task).results.map((r, i) =>
        ['running', 'waiting', 'handoff'].includes(task.results[i].status)
          ? {
              ...r,
              status: cancel.signal.aborted ? 'stopped' : 'error',
              ...(task.results[i].output &&
                isCloud(runRows(task)[i].provider) && { output: task.results[i].output }),
              error,
            }
          : r,
      ),
    }
  } finally {
    if (frame) cancelAnimationFrame(frame)
    cancel.abort()
    pendingReplies.clear()
  }
  await writing
  task = ephemeral ? taskSnapshot(task) : await protect(taskSnapshot(task))
  recordDispatch(task)
  const recorded = await checkpoint(task)

  return { task, recorded }
}
