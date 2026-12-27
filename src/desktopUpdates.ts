import { useCallback, useEffect, useRef, useState } from 'react'
import { guardUpdateRestart, retryUpdateCheck } from '../shared/update-events.mjs'
import { api } from './data'
import { t } from './i18n'

type Action = 'check' | 'download' | 'install' | 'discard'
type Status = {
  lastUpdate?: import('./updateReceipt').UpdateReceipt
  current: string
  phase: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'verifying' | 'error'
  release?: { version: string; size: number; notes: string; notesEn: string }
  received?: number
  clearing?: boolean
  retryAt?: number
  reconnectMs?: number
  retryAttempt?: number
  maxRetries?: number
  checkedAt?: number
  error?: Action | 'verify' | 'busy' | 'review' | 'login' | 'offline' | 'browser'
  offline?: boolean
  canInstall: boolean
}

const preference = 'concentus:update-reminder'
const hour = 3600000

type Reminder = { version: string; until: number }
function readReminder(): Reminder | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) || 'null')
    if (typeof saved?.version === 'string' && Number.isFinite(saved.until)) return saved
  } catch {
    // Session-only preferences.
  }
}

export function downloadPercent({ received, release }: Status) {
  return release?.size ? Math.min(100, Math.floor(((received || 0) / release.size) * 100)) : 0
}

function notification(status: Status, queued: boolean, reminder?: Reminder) {
  if (status.reconnectMs) return t('正在重新连接更新服务', 'Reconnecting to updater')
  if (status.clearing) return t('正在清理更新文件', 'Removing update files')
  switch (status.phase) {
    case 'downloading':
      return (
        (status.retryAt ? t('等待重试 ', 'Retry pending ') : t('正在下载 ', 'Downloading ')) +
        downloadPercent(status) +
        '%'
      )
    case 'ready':
      return queued ? t('等待重启', 'Restart pending') : t('更新已就绪', 'Update ready')
    case 'verifying':
      return t('正在核实安装状态', 'Verifying installation')
    case 'installing':
      return t('正在安装', 'Installing')
    case 'error':
      if (status.error === 'check' && status.received) return t('更新检查失败', 'Update check failed')
      if (status.error === 'discard') return t('更新清理失败', 'Update cleanup failed')
      if (status.error !== 'check' && status.error !== 'offline') return t('更新失败', 'Update failed')
      break
    case 'available': {
      const version = status.release?.version
      if (!version || (reminder?.version === version && (!reminder.until || reminder.until > Date.now())))
        return ''
      return (
        (status.received ? t('继续更新至 v', 'Resume update to v') : t('更新至 v', 'Update to v')) + version
      )
    }
  }
  return ''
}

export function useDesktopUpdates(
  enabled: boolean,
  busy: boolean,
  pending: boolean,
  loginPending = false,
  unsaved = false,
  temporary = false,
  openDraft = false,
) {
  const [browserOpen, setBrowserOpen] = useState(false)
  const otherBlock = pending || loginPending || unsaved || browserOpen
  const protectInput = temporary || openDraft
  const blocked = otherBlock || protectInput
  const [status, setStatus] = useState<Status>()
  const [reminder, setReminder] = useState<Reminder>()
  const [open, setOpen] = useState(false)
  const [requesting, setRequesting] = useState<Action>()
  // Installation consent is for this version and this session only.
  const [approved, approve] = useState<string>()
  const skipAfterDiscard = useRef<string | undefined>(undefined)
  const sequence = useRef(0)
  useEffect(() => {
    if (!enabled) return
    const sync = () => {
      const open = document.documentElement.dataset.concentusBrowser === 'open'
      setBrowserOpen(open)
      if (open) approve(undefined)
    }
    sync()
    window.addEventListener('concentus:browser', sync)
    return () => window.removeEventListener('concentus:browser', sync)
  }, [enabled])

  const remember = useCallback((version: string, until: number) => {
    const next = { version, until }
    setReminder(next)
    try {
      localStorage.setItem(preference, JSON.stringify(next))
    } catch {
      // Storage may be disabled by the host.
    }
    setOpen(false)
  }, [])

  const request = useCallback(
    async (action?: Action, version?: string) => {
      const id = ++sequence.current
      if (action) setRequesting(action)
      try {
        const response = await api(
          'updates',
          action && { action, version },
          action ? undefined : AbortSignal.timeout(10000),
        )
        const data: Status = await response.json()
        if (id !== sequence.current) return
        setStatus(data)
        // Only hide the version after the service confirms cleanup. Keep the
        // intent through an interrupted poll or a retryable file lock.
        const skipped = skipAfterDiscard.current
        if (skipped && !data.clearing && data.error !== 'discard') {
          skipAfterDiscard.current = undefined
          if (skipped === data.release?.version && data.phase === 'available' && data.received === 0)
            remember(skipped, 0)
        }
        if (
          data.clearing ||
          data.error === 'discard' ||
          data.error === 'check' ||
          data.error === 'review' ||
          data.error === 'login' ||
          data.error === 'browser' ||
          !data.canInstall ||
          (data.phase !== 'downloading' && data.phase !== 'ready')
        )
          approve(undefined)
        if (data.phase === 'installing') setOpen(true)
        return data
      } catch {
        if (id !== sequence.current) return
        approve(undefined)
        setStatus((previous) => {
          // A failed first read must leave Settings usable and schedule another check.
          if (!previous) return { current: '', canInstall: false, phase: 'error', error: 'check' }
          // A lost status read says nothing about the operation. Keep the
          // last confirmed progress, and retry only GET with bounded backoff.
          if (
            !action &&
            (previous.clearing ||
              ['checking', 'downloading', 'installing', 'verifying'].includes(previous.phase))
          )
            return { ...previous, reconnectMs: Math.min((previous.reconnectMs ?? 500) * 2, 30000) }
          return {
            ...previous,
            phase: 'error',
            clearing: false,
            error: action ?? 'check',
          }
        })
      } finally {
        if (id === sequence.current) setRequesting(undefined)
      }
    },
    [remember],
  )

  useEffect(() => {
    if (!enabled) return
    setReminder(readReminder())
    void request().then((state) => {
      if (state && ['idle', 'ready'].includes(state.phase) && !state.offline) void request('check')
    })
    return () => {
      sequence.current++
    }
  }, [enabled, request])

  const version = status?.release?.version
  const queued = !!version && version === approved
  const phase = status?.phase
  const clearing = !!status?.clearing || requesting === 'discard'
  const retryDiscard = phase === 'error' && status?.error === 'discard' && !!version
  const canRetryDownload = phase === 'error' && status?.error === 'download' && !!version && status.canInstall
  useEffect(() => {
    if (!enabled || !status || status.offline || requesting || retryDiscard || (phase === 'ready' && queued))
      return
    if (phase === 'error' && status.error === 'check')
      return retryUpdateCheck(window, () => void request('check'))
    const poll =
      clearing ||
      phase === 'checking' ||
      phase === 'downloading' ||
      phase === 'installing' ||
      phase === 'verifying'
    const timeout = window.setTimeout(
      () => void request(poll ? undefined : 'check'),
      status.reconnectMs ??
        (phase === 'verifying' ? 3000 : phase === 'installing' ? 1000 : poll ? 500 : 6 * hour),
    )
    return () => clearTimeout(timeout)
  }, [enabled, phase, status, requesting, queued, request, clearing, retryDiscard])

  useEffect(() => {
    if (!enabled || !queued || requesting === 'install') return
    if (blocked) {
      approve(undefined)
      return
    }
    const ready = phase === 'ready' && !busy && !requesting && status?.canInstall
    const delay = status?.error === 'busy' ? 5000 : 300
    return guardUpdateRestart(
      window,
      () => approve(undefined),
      () => void request('install', version),
      ready ? delay : undefined,
    )
  }, [enabled, busy, blocked, queued, version, phase, status, requesting, request])

  function dismiss(skip: boolean) {
    if (!version || requesting || clearing || phase !== 'available') return
    if (skip && status?.received) {
      skipAfterDiscard.current = version
      cancel()
      return
    }
    remember(version, skip ? 0 : Date.now() + 24 * hour)
  }

  function cancel() {
    if (!version || requesting || clearing) return
    approve(undefined)
    void request('discard', version)
  }

  function retry() {
    if (requesting || clearing) return
    if (retryDiscard) return cancel()
    // Retrying a failed transfer doesn't renew consent to restart.
    approve(undefined)
    if (canRetryDownload) void request('download', version)
    else void request('check')
  }

  function update() {
    if (
      !version ||
      !status?.canInstall ||
      requesting ||
      clearing ||
      (phase !== 'available' && phase !== 'ready')
    )
      return
    approve(blocked ? undefined : version)
    if (phase !== 'ready') void request('download', version)
  }

  function show(check = false) {
    setOpen(true)
    if (
      check &&
      !clearing &&
      !retryDiscard &&
      !status?.offline &&
      !requesting &&
      (phase === 'idle' || phase === 'available' || phase === 'error' || (phase === 'ready' && !queued))
    ) {
      void request('check')
    }
  }

  return {
    status,
    temporary,
    openDraft,
    canDiscard:
      protectInput && !otherBlock && !busy && !requesting && phase === 'ready' && status?.canInstall,
    discardAndInstall() {
      // A one-time explicit choice. Never queue consent for a future temporary result.
      if (
        !protectInput ||
        otherBlock ||
        busy ||
        requesting ||
        clearing ||
        phase !== 'ready' ||
        !version ||
        !status?.canInstall
      )
        return
      approve(undefined)
      void request('install', version)
    },
    open,
    show,
    notice: enabled && status ? notification(status, queued, reminder) : '',
    busy,
    pending,
    blocked,
    loginPending,
    browserOpen,
    unsaved,
    queued,
    requesting,
    clearing,
    refreshStatus: () => void request(),
    close: () => setOpen(false),
    later: () => dismiss(false),
    skip: () => dismiss(true),
    cancel,
    retry,
    canRetryDownload,
    update,
  }
}

export type UpdateControls = ReturnType<typeof useDesktopUpdates>
