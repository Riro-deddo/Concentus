import { useCallback, useEffect, useRef, useState } from 'react'
import { api, sources, type Provider } from './data'
import { language, t } from './i18n'

export type Member = { provider: Provider; model: string }
export type Message = {
  id: number
  at: number
  from: string
  to: string
  text: string
  replyTo?: number
  pinned?: boolean
}
export type BoardState = {
  revision: number
  members: Member[]
  messages: Message[]
  read: Record<string, number>
  run?: {
    calls: number
    limit: number
    usd?: number
    spent: number
    reserved: number
    unknown: number
    silent?: number
    status: 'active' | 'stopped' | 'limit' | 'error' | 'budget' | 'interrupted'
    reason?: string
  }
}
type Snapshot = {
  board?: BoardState
  active?: boolean
  current?: string
  mine?: boolean
  error?: string
  unchanged?: boolean
}
type Action =
  | { action: 'members'; members: Member[] }
  | { action: 'post'; to: string; text: string; replyTo?: number }
  | { action: 'pin' | 'delete'; message: number }
  | { action: 'clear' | 'stop' }
  | { action: 'start'; calls: number; usd?: number }

export const memberKey = (m: Member) => m.provider + ':' + m.model
export function providerOf(key: string) {
  const id = key.slice(0, key.indexOf(':')) as Provider
  return Object.hasOwn(sources, id) ? id : undefined
}
export function nameOf(key: string) {
  if (key === '*') return t('所有成员', 'Everyone')
  if (key === 'user') return t('我', 'You')
  const id = providerOf(key)
  return id ? sources[id].name + ' · ' + (key.slice(id.length + 1) || t('默认模型', 'Default')) : key
}
export function unread(board: BoardState, key: string) {
  return board.messages.filter(
    (m) => m.id > (board.read[key] ?? 0) && m.from !== key && (m.to === '*' || m.to === key),
  ).length
}

// Polling renews only this tab's approval. A late read must never replace a newer
// mutation response, and edits are never retried without another user action.
export function useBoard(id: string, onBusy: (busy: boolean) => void) {
  const [owner] = useState(() => crypto.randomUUID())
  const [snapshot, setSnapshot] = useState<Snapshot>({})
  const [pending, setPending] = useState<Action['action']>()
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const sequence = useRef(0)
  const revision = useRef<number>(undefined)
  const writing = useRef(false)
  const reading = useRef(false)
  const busy = !!snapshot.active || !!pending
  useEffect(() => {
    onBusy(busy)
  }, [busy, onBusy])
  const read = useCallback(async () => {
    if (writing.current || reading.current) return
    reading.current = true
    const token = ++sequence.current
    try {
      const res = await api('board', {
        id,
        owner,
        action: 'read',
        language: language(),
        knownRevision: revision.current,
      })
      const data: Snapshot = await res.json()
      if (token !== sequence.current) return
      if (data.board) revision.current = data.board.revision
      if (data.board || data.unchanged)
        setSnapshot((last) =>
          (data.unchanged || last.board?.revision === data.board?.revision) &&
          last.active === data.active &&
          last.current === data.current &&
          last.mine === data.mine
            ? last
            : { ...data, board: data.board ?? last.board },
        )
      setReadError(data.error || '')
    } catch (e) {
      if (token === sequence.current) setReadError((e as Error).message)
    } finally {
      reading.current = false
    }
  }, [id, owner])
  const leave = useCallback(() => {
    void fetch('/api/board', {
      method: 'POST',
      keepalive: true,
      headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'leave', id, owner, language: language() }),
    }).catch(() => {})
  }, [id, owner])
  useEffect(() => {
    void read()
    window.addEventListener('pagehide', leave)
    window.addEventListener('focus', read)
    return () => {
      ++sequence.current
      reading.current = false
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('focus', read)
      leave()
    }
  }, [leave, read])
  useEffect(() => {
    const timer = window.setInterval(read, snapshot.active ? 1000 : 4000)
    return () => window.clearInterval(timer)
  }, [read, snapshot.active])

  async function change(command: Action) {
    if (writing.current) return false
    writing.current = true
    const token = ++sequence.current
    setPending(command.action)
    setError('')
    let refresh = false
    try {
      const res = await api('board', {
        id,
        owner,
        language: language(),
        revision: command.action === 'stop' ? undefined : snapshot.board?.revision,
        ...command,
      })
      const data: Snapshot = await res.json()
      if (token !== sequence.current) return false
      if (data.board) {
        revision.current = data.board.revision
        setSnapshot(data)
      }
      setReadError('')
      setError(data.error || '')
      refresh = !data.board
      return !!data.board && !data.error
    } catch (e) {
      setError((e as Error).message)
      refresh = true
      return false
    } finally {
      // A user can leave while the server is still preparing an approval.
      if (command.action === 'start' && token !== sequence.current) leave()
      writing.current = false
      setPending(undefined)
      if (refresh && token === sequence.current) void read()
    }
  }
  return { ...snapshot, pending, error: readError || error, read, change, dismiss: () => setError('') }
}
