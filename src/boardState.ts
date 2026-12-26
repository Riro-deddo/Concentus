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
  requestId?: string
  pinned?: boolean
}
export type BoardState = {
  revision: number
  members: Member[]
  messages: Message[]
  read: Record<string, number>
  totals?: {
    batches: number
    calls: number
    spent: number
    reserved: number
    unknown: number
    silent: number
    partial?: boolean
  }
  run?: {
    calls: number
    limit: number
    usd?: number
    spent: number
    reserved: number
    unknown: number
    silent?: number
    once?: boolean
    status: 'active' | 'stopped' | 'limit' | 'error' | 'budget' | 'interrupted'
    reason?: string
  }
}
type Snapshot = {
  board?: BoardState
  hidden?: string
  identity?: string
  active?: boolean
  current?: string
  currentMessage?: number
  waiting?: 'offline' | 'empty' | 'busy' | 'scanning'
  online?: string[]
  connectionStamp?: string
  stopped?: boolean
  mine?: boolean
  error?: string
  unchanged?: boolean
}
type Action =
  | { action: 'members'; members: Member[] }
  | { action: 'post'; requestId: string; revision: number; to: string; text: string; replyTo?: number }
  | { action: 'pin' | 'delete'; message: number }
  | { action: 'clear' | 'stop' }
  | {
      action: 'start'
      calls: number
      usd?: number
      once?: true
      connectionStamp?: string
      identity?: string
      reviewedQueue: true
    }

export const memberKey = (m: Member) => m.provider + ':' + m.model
export function providerOf(key: string) {
  const id = key.slice(0, key.indexOf(':')) as Provider
  return Object.hasOwn(sources, id) ? id : undefined
}
export function nameOf(key: string) {
  if (key === '*') return t('所有成员', 'Everyone')
  if (key === 'user') return t('我', 'You')
  if (key === 'local') return t('仅自己', 'Only me')
  const id = providerOf(key)
  return id ? sources[id].name + ' · ' + (key.slice(id.length + 1) || t('默认模型', 'Default')) : key
}
export function unreadMessages(board: BoardState, key: string) {
  return board.messages.filter(
    (m) => m.id > (board.read[key] ?? 0) && m.from !== key && (m.to === '*' || m.to === key),
  )
}

// The model picker is refreshed separately from dispatch. Use the actual
// scan while running, and let a successful delivery supersede a stale badge.
export function useConnections(choices: Member[], snapshot: Snapshot) {
  const { board, online, current } = snapshot
  const previous = useRef<BoardState>(undefined)
  const [recent, setRecent] = useState<string[]>()
  useEffect(() => {
    setRecent(undefined)
  }, [choices, snapshot.connectionStamp])
  useEffect(() => {
    const before = previous.current
    previous.current = board
    if (online) setRecent(online)
    else if (board && before && board !== before) {
      const delivered = Object.keys(board.read).filter((key) => board.read[key] > (before.read[key] ?? 0))
      if (delivered.length) setRecent((last) => [...(last ?? choices.map(memberKey)), ...delivered])
    }
  }, [board, online, choices])
  const available = new Set(online ?? recent ?? choices.map(memberKey))
  if (current) available.add(current)
  return available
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
  const hidden = useRef<string>(undefined)
  const writing = useRef<AbortController>(undefined)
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
      const res = await api(
        'board',
        {
          id,
          owner,
          action: 'read',
          language: language(),
          knownRevision: revision.current,
          knownHidden: hidden.current,
        },
        AbortSignal.timeout(12000),
      )
      const data: Snapshot = await res.json()
      if (token !== sequence.current) return
      if (data.board) {
        revision.current = data.board.revision
        hidden.current = data.hidden
      }
      if (data.stopped && !data.board) {
        revision.current = undefined
        setSnapshot({ active: false })
      } else if (data.board || data.unchanged)
        setSnapshot((last) =>
          (data.unchanged || last.board?.revision === data.board?.revision) &&
          last.hidden === data.hidden &&
          last.identity === data.identity &&
          last.active === data.active &&
          last.current === data.current &&
          last.currentMessage === data.currentMessage &&
          last.waiting === data.waiting &&
          last.connectionStamp === data.connectionStamp &&
          JSON.stringify(last.online) === JSON.stringify(data.online) &&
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

  async function change(command: Action, rejected?: () => void) {
    // Stop must not queue behind an unacknowledged comment or pin. A late
    // post is reconciled by its request ID on the next authoritative read.
    if (writing.current && command.action !== 'stop') return false
    writing.current?.abort()
    const controller = new AbortController()
    writing.current = controller
    const token = ++sequence.current
    const timer = window.setTimeout(() => controller.abort(), 12000)
    setPending(command.action)
    setError('')
    let refresh = false
    try {
      const res = await api(
        'board',
        {
          id,
          owner,
          language: language(),
          revision: command.action === 'stop' ? undefined : snapshot.board?.revision,
          ...command,
        },
        controller.signal,
      )
      const data: Snapshot = await res.json()
      if (token !== sequence.current) return false
      if (data.board) {
        revision.current = data.board.revision
        hidden.current = data.hidden
        setSnapshot(data)
      } else if (data.stopped) {
        revision.current = undefined
        setSnapshot({ active: false })
      }
      setReadError('')
      setError(data.error || '')
      if (data.error) rejected?.()
      refresh = !data.board
      return !!data.board && !data.error
    } catch (e) {
      if (token !== sequence.current) return false
      setError(
        command.action === 'post'
          ? t(
              '尚未确认发布结果。正在核对记录，重试不会重复发布。',
              'Checking whether the post was saved. Retrying the same message is safe.',
            )
          : controller.signal.aborted
            ? t(
                '本地服务响应超时，正在检查最新状态。',
                'The local service timed out. Checking the latest status.',
              )
            : (e as Error).message,
      )
      refresh = true
      return false
    } finally {
      // A user can leave while the server is still preparing an approval.
      if (command.action === 'start' && token !== sequence.current) leave()
      window.clearTimeout(timer)
      if (writing.current === controller) {
        writing.current = undefined
        setPending(undefined)
      }
      if (refresh && token === sequence.current) void read()
    }
  }
  function cancelStart() {
    if (pending !== 'start' || !writing.current) return
    // Superseding the request triggers the owner-scoped leave in finally.
    // Do not stop a different window that won the race to start.
    ++sequence.current
    writing.current.abort()
  }
  return {
    ...snapshot,
    pending,
    error: readError || error,
    read,
    change,
    cancelStart,
    dismiss: () => setError(''),
  }
}
