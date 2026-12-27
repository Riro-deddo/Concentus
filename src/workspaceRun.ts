import { api, type Provider } from './data'
import { language, t } from './i18n'
import type { WorkspaceSpeed } from '../shared/workspace-speed.mjs'
import type { BudgetLimits, BudgetSummary } from '../shared/budget-controls.mjs'
import type { ContextOptions } from '../shared/context-plan.mjs'
import type { VerificationSummary, VerificationPlan } from './WorkspaceVerify'

type Model = { provider: Provider; model: string }
type Usage = { inputTokens?: number; outputTokens?: number }
type Call = {
  carried?: boolean
  phase: 'plan' | 'develop' | 'peer' | 'review' | 'single'
  index: number
  local?: boolean
  elapsedMs?: number
  checks?: number
}
type Update = Call & { status: 'running' | 'done'; delta?: string }
export type WorkspaceProgress = Update & { started: number; text: string }
export type WorkspaceReport = Call & Model & { summary: string; usage?: Usage }
export type WorkspaceResult = {
  cumulative?: {
    budget: BudgetSummary
    durationMs: number
    failed: number
    knownTokens: number
    unknownUsage: number
  }
  verification?: VerificationSummary
  verificationPlan?: VerificationPlan
  budget?: BudgetSummary
  durationMs: number | null
  summary: string
  changes: { path: string; before: string | null; after: string | null }[]
  status: 'answered' | 'pending' | 'applied'
  token?: string
  usage?: Usage
  reports: WorkspaceReport[]
}

type Task = {
  retryReview?: string
  approvedExports?: string[]
  requestId?: string
  context?: ContextOptions
  limits?: BudgetLimits
  stamp?: string
  id: string
  memory?: { projectKey: string; notes: string }
  prompt: string
  paths: string[]
  mode: string
  speed: WorkspaceSpeed
  steps: Model[]
  team?: { lead: number; reviewer: number }
}

// Only the progress panel subscribes. A token shouldn't redraw the entire file tree.
export function workspaceProgress() {
  let entries: WorkspaceProgress[] = []
  const listeners = new Set<() => void>()
  return {
    snapshot: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    update({ delta, ...event }: Update) {
      const index = entries.findIndex((p) => p.phase === event.phase && p.index === event.index)
      const previous = entries[index]
      const next = {
        ...previous,
        ...event,
        started: previous?.started ?? performance.now(),
        text: ((previous?.text ?? '') + (delta ?? '')).slice(0, 16384),
      }
      entries = entries.slice()
      entries[index < 0 ? entries.length : index] = next
      for (const listener of listeners) listener()
    },
  }
}

export async function runWorkspace(
  body: Task,
  signal: AbortSignal,
  onProgress: (event: Update) => void,
  onBudget: (summary: BudgetSummary) => void,
  onQueue?: (position: number) => void,
): Promise<WorkspaceResult> {
  const start = performance.now()
  // An old single-Codex server must reject this action, never reinterpret the selection.
  const request = {
    ...body,
    action: body.context || body.limits ? 'develop-v2' : 'develop',
    language: language(),
    stream: true,
  }
  const response = onQueue
    ? await (
        await import('./taskTransport')
      ).taskTransport('workspace', request, signal, body.requestId ?? crypto.randomUUID(), ({ position }) =>
        onQueue(position),
      )
    : await api('workspace', request, signal)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new TypeError(t('工作区连接已中断。', 'Workspace connection interrupted.'))
      const lines = (buffer + value).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        const event = JSON.parse(line)
        if (event.error) throw Error(event.error)
        if (event.result)
          return { ...event.result, durationMs: event.result.durationMs ?? performance.now() - start }
        if (event.progress?.budget) onBudget(event.progress.budget)
        else if (event.progress) onProgress(event.progress)
      }
    }
  } finally {
    reader.releaseLock()
  }
}
