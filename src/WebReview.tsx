import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { scanPrivacy } from '../shared/privacy-review.mjs'
import { inspectFields } from './privacyGate'
import { privacyRevision, usePrivacyRevision } from './privacySession'
import { recordPrivacyEvent } from './privacyEvents'
import { t } from './i18n'

type Review = { state: 'passed' | 'blocked' | 'failed'; warning?: boolean; identity?: boolean }

async function inspect(text: string, signal: AbortSignal): Promise<Review> {
  try {
    const { blocked, identity } = await inspectFields(
      [text],
      AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    )
    if (blocked[0]) return { state: 'blocked' }
    return { state: 'passed', warning: identity[0] || !!scanPrivacy(text).length, identity: identity[0] }
  } catch {
    return { state: 'failed' }
  }
}

// A preview is useful feedback but not a grant to use the clipboard. Recheck
// the complete, assembled text at the point of use. Invalidate asynchronous
// continuations on edits, reconnects, navigation and canceled manual steps.
export function useWebReview(text: string, delay = 0, lifetime?: AbortSignal) {
  const revision = usePrivacyRevision()
  const [attempt, retry] = useState(0)
  const source = useMemo(() => ({ text, revision, attempt }), [text, revision, attempt])
  const [result, set] = useState<{ source: typeof source; review: Review }>()
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortSignal>(undefined)
  const review = result?.source === source ? result.review : undefined
  useLayoutEffect(() => {
    setBusy(false)
    const controller = new AbortController()
    const signal = lifetime ? AbortSignal.any([lifetime, controller.signal]) : controller.signal
    active.current = signal
    const timer = text
      ? window.setTimeout(async () => {
          if (signal.aborted) return
          const review = await inspect(text, signal)
          if (signal.aborted || revision !== privacyRevision()) return
          set({ source, review })
          if (review.state === 'blocked') recordPrivacyEvent('blocked')
          else if (review.warning) recordPrivacyEvent('warning')
        }, delay)
      : undefined
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [source, delay, lifetime])

  const ready = review?.state === 'passed' && !busy && !lifetime?.aborted
  async function useChecked(accept: (value: string, signal: AbortSignal) => Promise<void> | void) {
    const signal = active.current
    if (!ready || !signal || signal.aborted || privacyRevision() !== revision) return
    setBusy(true)
    try {
      const next = await inspect(text, signal)
      if (signal.aborted || privacyRevision() !== revision) return
      if (next.state !== 'passed' || (next.identity && !review.identity)) {
        set({ source, review: next })
        if (next.state === 'blocked') recordPrivacyEvent('blocked')
        else if (next.warning) recordPrivacyEvent('warning')
        return
      }
      await accept(text, signal)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  return { source, ready, busy, review, useChecked, retry: () => retry((n) => n + 1) }
}

export function WebNotice({ check, reply }: { check: ReturnType<typeof useWebReview>; reply?: boolean }) {
  const { review, busy, retry } = check
  if (!review || busy) return <small role="status">{t('正在本机检查…', 'Checking locally…')}</small>
  if (review.state === 'failed')
    return (
      <small className="error" role="alert">
        {t('本机检查未完成，操作已暂停。', 'Local check incomplete. Action paused.')}
        <button className="text" type="button" onClick={retry}>
          {t('重试检查', 'Retry check')}
        </button>
      </small>
    )
  if (review.state === 'blocked')
    return (
      <small className="error" role="alert">
        {reply
          ? t(
              '回复疑似含凭据，请移除后再提交。',
              'Possible credential in reply. Remove it before submitting.',
            )
          : t(
              '本步任务疑似含凭据，已隐藏原文并暂停复制。',
              'Possible credential in this step. Original hidden and copying paused.',
            )}
      </small>
    )
  if (review.warning)
    return (
      <small role="status">
        {t(
          '可能包含本机路径、网络地址、时区或代理标识。请先核对内容。',
          'Check for local paths, network addresses, time zones or proxy identifiers before continuing.',
        )}
      </small>
    )
  return null
}

// Remove the entire credential-bearing field. Never reconstruct part of a
// multiline credential or try to locate a configured proxy value in the UI.
export function redactedWebText(text: string, review: Review) {
  if (review.state !== 'passed' || review.identity) return ''
  return text
    .split(/\r?\n/)
    .filter((line) => !scanPrivacy(line).length)
    .join('\n')
    .trim()
}
