import type { Run } from './data'

export type WorkItem = {
  key: string
  label: string
  open?: () => void
  discard?: () => void
  text?: () => string | undefined
  edit?: (text: string) => void
  run?: Run
  disabled?: boolean
}
export type WorkspaceWork = {
  key?: string
  task: boolean
  memory: boolean
  open: (type: 'task' | 'memory' | 'board') => void
  remove: (type: 'task' | 'memory') => void
  text: (type: 'task' | 'memory') => string | undefined
}
