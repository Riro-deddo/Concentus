import { useEffect, useRef, useState } from 'react'
import { t, locale } from './i18n'
import type { Run } from './data'
import { awaitingCleanup, awaitingLegacyHistory, sameHistory } from './historyStore'
import {
  areas,
  pendingDraftCount,
  prepareRemoval,
  executeRemoval,
  scanReview,
  type Area,
  type Removal,
  type Review,
} from './localReview'
import { usePrivacyRevision } from './privacySession'

const toggle = <T,>(set: Set<T>, item: T) => {
  const next = new Set(set)
  if (!next.delete(item)) next.add(item)
  return next
}

type Props = { runs: Run[]; changed: (rows: Run[]) => void; disabled: boolean; protectedId?: string }
export function LocalPrivacyReview({ runs, changed, disabled, protectedId }: Props) {
  const [scope, setScope] = useState(new Set<Area>())
  const [files, setFiles] = useState<File[]>([])
  const [review, setReview] = useState<Review>()
  const [picked, select] = useState(new Set<number>())
  const [linked, link] = useState(false)
  const [plan, setPlan] = useState<Removal>()
  const [message, notify] = useState('')
  const [busy, wait] = useState(false)
  const [issue, error] = useState(false)
  const [, refresh] = useState(0)
  const task = useRef<AbortController | undefined>(undefined)
  const details = useRef<HTMLDetailsElement>(null)
  const revision = usePrivacyRevision()
  const orphans = pendingDraftCount(runs)
  const legacy = awaitingLegacyHistory()
  const pending = awaitingCleanup() || !!orphans
  const locked = busy || disabled
  const reset = () => {
    setReview(undefined)
    setPlan(undefined)
    select(new Set())
    link(false)
    error(false)
    notify('')
  }
  useEffect(() => {
    const change = () => refresh((t) => t + 1)
    window.addEventListener('storage', change)
    window.addEventListener('concentus:cleanup-status', change)
    return () => {
      task.current?.abort()
      window.removeEventListener('storage', change)
      window.removeEventListener('concentus:cleanup-status', change)
    }
  }, [])
  const stale =
    !!review &&
    (!sameHistory(review.rows, runs) ||
      revision !== review.revision ||
      (!!plan && (plan.legacy !== legacy || plan.protectedId !== protectedId)))
  const labels = {
    history: t('历史', 'History'),
    checkpoint: t('未完成断点', 'Open checkpoints'),
    draft: t('草稿', 'Drafts'),
    mirror: t('兼容副本', 'Compatibility copy'),
    isolated: t('隔离记录', 'Isolated records'),
    file: t('导出文件', 'Export'),
  }
  const reasons: Record<string, string> = {
    credential: t('疑似凭据', 'Possible credential'),
    identity: t('代理标识', 'Proxy identifier'),
    path: t('路径', 'Path'),
    network: t('本机地址', 'Local address'),
    timezone: t('时区', 'Time zone'),
  }
  const changedNote = t(
    '数据或连接已变化，或存储不可用。请核对权限并重新检查。',
    'Data or connections changed, or storage is unavailable. Check permissions and review again.',
  )
  function failure() {
    error(true)
    notify(changedNote)
    setPlan(undefined)
  }
  async function scan(retry = false) {
    if (locked) return
    reset()
    const control = new AbortController()
    task.current = control
    wait(true)
    notify(t('正在本机检查…', 'Checking locally…'))
    try {
      const result = await scanReview(
        runs,
        retry ? new Set(['draft', 'mirror']) : scope,
        retry ? [] : files,
        control.signal,
        retry,
      )
      if (control.signal.aborted) return
      setReview(result)
      notify('')
      if (retry) {
        const chosen = new Set(result.report.flatMap((r, i) => (r.orphan ? [i] : [])))
        select(chosen)
        setPlan(prepareRemoval(result, chosen, false, protectedId))
      }
    } catch {
      if (!control.signal.aborted) failure()
    } finally {
      wait(false)
    }
  }
  async function confirm() {
    if (!plan || locked || stale || plan.protectedId !== protectedId) return
    wait(true)
    try {
      const { rows, failed } = await executeRemoval(plan)
      changed(rows)
      reset()
      refresh((t) => t + 1)
      error(!!failed)
      notify(
        failed
          ? t('仍有未核实的位置，请恢复权限再试。', 'Copies remain unverified. Restore access and retry.')
          : t('已核验本次操作。', 'This operation was verified.'),
      )
    } catch {
      failure()
    } finally {
      wait(false)
    }
  }
  function chooseFiles() {
    const field = document.createElement('input')
    field.type = 'file'
    field.multiple = true
    field.accept = '.md,.json'
    field.onchange = () => {
      reset()
      const selected = Array.from(field.files ?? [])
      if (selected.length > 8) {
        setFiles([])
        error(true)
        return notify(t('一次最多选择 8 个文件。', 'Choose up to 8 files per review.'))
      }
      setFiles(selected)
    }
    field.click()
  }
  const picks = review?.report.filter((_, i) => picked.has(i))
  const failed = review?.report.filter((r) => r.incomplete).length ?? 0
  const count = review?.report.filter((r) => r.risks.length).length ?? 0
  const groups = new Set(review?.report.flatMap((r) => (r.group && r.risks.length ? [r.group] : []))).size
  const totalDrafts = plan ? [...plan.drafts.values()].filter((v) => v !== null).length : 0
  const consent = plan?.ids.size || totalDrafts
  return (
    <>
      {(pending || orphans === undefined) && (
        <section className="legacy-pending review-pending">
          <p role="alert" className="error">
            {orphans === undefined
              ? t('无法核实草稿，请恢复存储权限。', 'Restore storage access to verify drafts.')
              : t(
                  '仍有待核对的清理记录。未关联追问草稿 ',
                  'Cleanup needs review. Unlinked follow-up drafts · ',
                ) + orphans}
          </p>
          {pending && (
            <button
              className="outline"
              disabled={locked || (legacy && !orphans)}
              onClick={() => {
                if (details.current) details.current.open = true
                void scan(true)
              }}
            >
              {t('复查未清理副本', 'Review pending copies')}
            </button>
          )}
        </section>
      )}
      <details
        ref={details}
        className="model-profiles local-review"
        onToggle={(e) => {
          if (!e.currentTarget.open) {
            task.current?.abort()
            reset()
            setFiles([])
          }
        }}
      >
        <summary>{t('本地隐私体检', 'Local privacy review')}</summary>
        <p>
          {t(
            '仅检查勾选的本机内容。当前连接的凭据由本机服务比对，不发给模型。结果只列类别和数量，关闭即清除。',
            'Only selected data is checked. The local service compares current credentials. Nothing goes to models. Findings show categories and counts and clear on close.',
          )}
        </p>
        {(!plan || stale) && (
          <>
            <div className="review-scope">
              {areas.map((area) => (
                <label key={area}>
                  <input
                    type="checkbox"
                    checked={scope.has(area)}
                    disabled={locked}
                    onChange={() => {
                      reset()
                      setScope(toggle(scope, area))
                    }}
                  />
                  {labels[area]}
                </label>
              ))}
            </div>
            <p>
              {t(
                '可选本应用的 Markdown 或 JSON 导出，每份最多 64 MiB。仅检查，文件需自行删除。',
                'Optionally choose Concentus Markdown or JSON exports up to 64 MiB each. Files are read-only. Remove them separately.',
              )}
            </p>
            <div className="storage-buttons">
              <button className="text" disabled={locked} onClick={chooseFiles}>
                {t('选择导出文件', 'Choose exports')}
                {!!files.length && ' (' + files.length + ')'}
              </button>
              {!!files.length && (
                <button
                  className="text"
                  disabled={locked}
                  onClick={() => {
                    reset()
                    setFiles([])
                  }}
                >
                  {t('移除文件选择', 'Deselect files')}
                </button>
              )}
              <button
                className="outline run-review"
                disabled={locked || (!files.length && !scope.size)}
                onClick={() => void scan()}
              >
                {t('开始体检', 'Run review')}
              </button>
            </div>
          </>
        )}
        {stale && (
          <p role="alert" className="error">
            {changedNote}
          </p>
        )}
        {message && (
          <p role={issue ? 'alert' : 'status'} className={issue ? 'error' : ''}>
            {message}
          </p>
        )}
        {review && !stale && !plan && (
          <>
            <p className="review-count">
              {t('发现风险 ', 'Flagged · ')}
              {count}
              {t(' 项，已检查 ', ' / Checked · ')}
              {review.report.length - failed}
              {t('，未完整检查 ', ' / Incomplete · ')}
              {failed}
              {t('，跳过文件 ', ' / Files skipped · ')}
              {review.skipped}
              {t('，涉及对话 ', ' / Conversations flagged · ')}
              {groups}
            </p>
            {!!(review.skipped + failed) && (
              <p role="alert" className="error">
                {t(
                  '检查不完整，请检查权限、文件类型和大小。',
                  'Review incomplete. Check permissions, file types and sizes.',
                )}
              </p>
            )}
            <div className="review-findings">
              {review.report.map((r, i) => (
                <label key={i}>
                  {(r.runId !== undefined || r.draftKey !== undefined) && (
                    <input
                      type="checkbox"
                      checked={picked.has(i)}
                      disabled={locked || (r.runId === protectedId && !!protectedId) || (legacy && !r.orphan)}
                      onChange={() => select(toggle(picked, i))}
                    />
                  )}
                  <span>
                    {r.group ? t('对话 ', 'Conversation ') + r.group + ' · ' : ''}
                    {r.orphan ? t('未关联追问', 'Unlinked follow-up') : labels[r.area]} #{i + 1}
                    {r.time !== undefined && ' · ' + new Date(r.time).toLocaleDateString(locale())}
                    <small>
                      {r.incomplete
                        ? t('检查不完整', 'Incomplete')
                        : r.risks.length
                          ? r.risks.map((s) => reasons[s]).join(' · ')
                          : t('未匹配', 'No match')}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            <p>
              {t(
                '勾选需要删除的记录或草稿。兼容副本随历史同步，隔离记录另行处理。',
                'Select records or drafts to remove. The compatibility copy follows history. Manage isolated records separately.',
              )}
            </p>
            {picks?.some((p) => p.runId !== undefined) && (
              <label>
                <input type="checkbox" checked={linked} disabled={locked} onChange={() => link(!linked)} />
                {t(
                  '包括整段关联对话和续跑链，可含未勾选记录',
                  'Include linked turns and continuations, even if unchecked',
                )}
              </label>
            )}
            <button
              className="outline preview-cleanup"
              disabled={locked || !picked.size}
              onClick={() => {
                try {
                  setPlan(prepareRemoval(review, picked, linked, protectedId))
                } catch {
                  failure()
                }
              }}
            >
              {t('预览清理', 'Preview cleanup')}
            </button>
          </>
        )}
        {plan && !stale && (
          <div className="review-confirm">
            <p>
              {t('将永久删除任务 ', 'Permanently remove tasks · ')}
              {plan.ids.size}
              {t(' 条，含未完成断点 ', ' / Open checkpoints included · ')}
              {plan.checkpoints}
              {t(' 条。另删除本机草稿 ', ' / Additional local drafts · ')}
              {totalDrafts}
              {t(' 份。保留任务 ', ' / Tasks kept · ')}
              {runs.length - plan.ids.size}
            </p>
            <p>
              {plan.legacy
                ? t(
                    '这些草稿可能关联尚未合并的旧记录。本次只处理所选草稿，保留旧记录。',
                    'These drafts may refer to unmerged legacy records. Only the selected drafts will be removed. Legacy records stay intact.',
                  )
                : t(
                    '同时核验主存储并同步兼容副本。其他对话中的引文、已打开的编辑器、隔离记录和导出文件不受影响。',
                    'This verifies primary storage and syncs the compatibility copy. Quotes in other conversations, open editors, isolated records and exports stay untouched.',
                  )}
            </p>
            <div className="storage-buttons">
              <button disabled={locked} className="outline" onClick={() => setPlan(undefined)}>
                {t('返回', 'Back')}
              </button>
              <button
                disabled={locked}
                className={consent ? 'danger' : 'outline'}
                onClick={() => void confirm()}
              >
                {consent
                  ? t('永久删除所选内容', 'Delete selection permanently')
                  : t('重新核验副本', 'Verify copies again')}
              </button>
            </div>
          </div>
        )}
      </details>
    </>
  )
}
