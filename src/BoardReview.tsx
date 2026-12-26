import { useEffect, useMemo, useState } from 'react'
import type { Message } from './boardState'
import { t } from './i18n'
import { Modal } from './ui'
import { riskLabel } from './PrivacyPreview'
import { inspectFields } from './privacyGate'
import { usePrivacyRevision } from './privacySession'
import { scanPrivacy } from '../shared/privacy-review.mjs'

type Props = {
  messages: Message[]
  hidden?: string
  locked: boolean
  remove: (id: number) => void
  close: () => void
}
type Finding = { id: number; labels: string[] }

// Review only the currently loaded board, on request. A hidden message stays
// hidden even in the confirmation dialog. Do not persist copies or findings.
export function BoardReview({ messages, hidden, locked, remove, close }: Props) {
  const revision = usePrivacyRevision()
  const [attempt, retry] = useState(0)
  const key = useMemo(() => ({ messages, hidden, revision, attempt }), [messages, hidden, revision, attempt])
  const [result, set] = useState<{ key: typeof key; rows?: Finding[] }>()
  useEffect(() => {
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)])
    const masked = new Set(hidden?.split(',').map(Number))
    async function review() {
      const rows: Finding[] = []
      // Keep the local check bounded even for long or heavily escaped posts.
      for (let start = 0; start < messages.length; start += 32) {
        const batch = messages.slice(start, start + 32)
        const { blocked, identity } = await inspectFields(
          batch.map((m) => m.text),
          signal,
        )
        signal.throwIfAborted()
        for (const [i, message] of batch.entries()) {
          const labels =
            masked.has(message.id) || blocked[i]
              ? [riskLabel('credential')]
              : scanPrivacy(message.text).map(riskLabel)
          if (identity[i]) labels.push(t('代理标识', 'Proxy identifier'))
          if (labels.length) rows.push({ id: message.id, labels })
        }
      }
      return rows
    }
    review().then(
      (rows) => {
        if (!abort.signal.aborted) set({ key, rows })
      },
      () => {
        if (!abort.signal.aborted) set({ key })
      },
    )
    return () => abort.abort()
  }, [key])
  return (
    <Modal title={t('复查本板留言', 'Review this board')} close={close}>
      <div className="board-dialog board-review">
        <p>
          {t(
            '仅复查当前留言板，包含隐藏和仅本机可见的留言。删除须单独确认，不会清理引用副本、任务结果或其他留言板。',
            'Checks only this board, including hidden and local notes. Each deletion requires confirmation. Copies, task results and other boards are unchanged.',
          )}
        </p>
        {result?.key !== key ? (
          <small role="status">{t('正在本机检查…', 'Checking locally…')}</small>
        ) : !result.rows ? (
          <small role="alert" className="error">
            {t('复查未完成，未删除任何留言。', 'Review incomplete. Nothing was deleted.')}
            <button className="text" onClick={() => retry((n) => n + 1)}>
              {t('重试检查', 'Retry check')}
            </button>
          </small>
        ) : (
          <>
            <strong role="status">
              {t('需复查', 'Flagged')} · {result.rows.length} / {messages.length}
            </strong>
            {result.rows.map((row) => (
              <div className="board-tools" key={row.id}>
                <small>
                  #{row.id} · {row.labels.join(' · ')}
                </small>
                <button className="text danger" disabled={locked} onClick={() => remove(row.id)}>
                  {t('删除留言', 'Delete message')} #{row.id}
                </button>
              </div>
            ))}
          </>
        )}
        <button className="outline" onClick={close}>
          {t('关闭', 'Close')}
        </button>
      </div>
    </Modal>
  )
}
