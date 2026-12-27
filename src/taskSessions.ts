import { useRef, useState } from 'react'
import type { Run } from './data'

export type Schedule = {
  state: 'queued' | 'running' | 'waiting'
  position: number
}
export type LiveTask = {
  run: Run
  cancel: AbortController
  replies: Record<number, string>
  pending: Map<number, (output: string | null) => void>
  schedule?: Schedule
  temporary: boolean
  stopping?: boolean
}

// Mutable handles belong to one run, never to the open chat or a step number.
// Only snapshots of the active executions are passed into React.
export function useTaskSessions() {
  const jobs = useRef(new Map<string, LiveTask>())
  const focus = useRef<string | undefined>(undefined)
  const [rows, render] = useState<LiveTask[]>([])
  const [recent, completed] = useState<string[]>([])
  const [selected, select] = useState<string>()
  const paint = () => render([...jobs.current.values()])
  function show(id?: string) {
    focus.current = id
    select(id)
  }
  function update(id: string, patch: Partial<LiveTask>) {
    const job = jobs.current.get(id)
    if (!job) return
    jobs.current.set(id, { ...job, ...patch })
    // Background stream fragments do not change counters or badges.
    if (
      !patch.run ||
      id === focus.current ||
      patch.run.results.some((r, i) => r.status !== job.run.results[i]?.status)
    )
      paint()
  }
  function start(run: Run, cancel: AbortController, temporary: boolean) {
    const pending: LiveTask['pending'] = new Map()
    jobs.current.set(run.id, { run, cancel, temporary, pending, replies: {} })
    paint()
    show(run.id)
    return pending
  }
  function finish(id: string, saved = false) {
    jobs.current.delete(id)
    paint()
    if (saved) completed((old) => [id, ...old.filter((key) => key !== id)].slice(0, 4))
    if (focus.current !== id) return false
    show()
    return true
  }
  function stop(id: string) {
    const job = jobs.current.get(id)
    if (!job || job.cancel.signal.aborted) return
    update(id, { stopping: true })
    job.cancel.abort()
  }
  return {
    rows,
    jobs,
    recent,
    start,
    finish,
    update,
    show,
    stop,
    clear: () => completed([]),
    current: selected ? jobs.current.get(selected) : undefined,
  }
}
