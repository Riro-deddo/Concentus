import { api, type Provider } from './data'
import { language, t } from './i18n'

type Model = { provider: Provider; model: string }
type Usage = { inputTokens?: number; outputTokens?: number }
type Call = { phase: 'plan' | 'develop' | 'review' | 'single'; index: number }
export type WorkspaceProgress = Call & { status: 'running' | 'done' }
export type WorkspaceReport = Call & Model & { summary: string; usage?: Usage }
export type WorkspaceResult = {
  summary: string
  changes: { path: string; before: string | null; after: string | null }[]
  status: 'answered' | 'pending' | 'applied'
  token?: string
  usage?: Usage
  reports: WorkspaceReport[]
}

type Task = {
  id: string
  prompt: string
  paths: string[]
  mode: string
  steps: Model[]
  team?: { lead: number; reviewer: number }
}

export async function runWorkspace(
  body: Task,
  signal: AbortSignal,
  onProgress: (event: WorkspaceProgress) => void,
): Promise<WorkspaceResult> {
  // An old single-Codex server must reject this action, never reinterpret the selection.
  const response = await api(
    'workspace',
    { ...body, action: 'develop', language: language(), stream: true },
    signal,
  )
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw Error(t('工作区连接已中断。', 'Workspace connection interrupted.'))
      const lines = (buffer + value).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        const event = JSON.parse(line)
        if (event.error) throw Error(event.error)
        if (event.result) return event.result
        if (event.progress) onProgress(event.progress)
      }
    }
  } finally {
    reader.releaseLock()
  }
}
