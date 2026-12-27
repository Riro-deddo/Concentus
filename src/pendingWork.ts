import type { Run } from './data'
import { useLayoutEffect, useRef } from 'react'

export type WorkItem = {
  key: string
  label: string
  open?: () => void
  discard?: () => void
  text?: () => string | undefined
  edit?: (text: string) => void
  run?: Run
  disabled?: boolean
  parent?: string
  stored?: boolean
  recovery?: { id?: string; materials?: number }
}
export type NumberedItem = WorkItem & { number: number; linked: number[] }
// Numbers are window-local. Never recycle an abandoned number or derive it from a history ID.
export function useWorkNumbers(items: WorkItem[]): NumberedItem[] {
  const sequence = useRef(0)
  const slots = useRef(new Map<string, number>())
  const seen = new Map<string, number>()
  let next = sequence.current
  const linked = new Map<string, number[]>()
  for (const item of items) {
    const number = slots.current.get(item.key) ?? ++next
    seen.set(item.key, number)
    if (item.parent) linked.set(item.parent, [...(linked.get(item.parent) ?? []), number])
  }
  useLayoutEffect(() => {
    slots.current = seen
    sequence.current = next
  })
  return items.map((item) => ({
    ...item,
    number: seen.get(item.key)!,
    linked: linked.get(item.key) ?? [],
  }))
}
export type WorkspaceWork = {
  key?: string
  draftId?: string
  tabs?: (WorkspaceWork & { slot: number; pending: boolean; activate: () => void })[]
  task: boolean
  memory: boolean
  files?: number
  open: (type: 'task' | 'memory' | 'board') => void
  remove: (type: 'task' | 'memory') => void
  text: (type: 'task' | 'memory') => string | undefined
}
