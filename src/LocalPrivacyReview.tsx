import { useEffect, useRef, useState } from 'react'
import { t, locale } from './i18n'
import type { Run } from './data'
import { draftCounts, draftKind, draftParent, composeKey, type DraftKind } from './cleanupDrafts'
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

function focusReview(el: HTMLDivElement | null) {
  el?.focus()
}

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
  const [receiptNote, setReceiptNote] = useState('')
  const [receiptItems, setReceiptItems] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [progress, showProgress] = useState<{ index: number; bytes: number }>()
  const [keepRemainder, confirmKeep] = useState(false)
  const [shownFile, reveal] = useState<number>()
  const [issue, error] = useState(false)
  const [, refresh] = useState(0)
  const task = useRef<AbortController | undefined>(undefined)
  const details = useRef<HTMLDetailsElement>(null)
  const revision = usePrivacyRevision()
  const orphans = pendingDraftCount(runs)
  const legacy = awaitingLegacyHistory()
  const receipt = awaitingCleanup()
  const pending = !!receipt || !!orphans
  const locked = busy || disabled
  const reset = () => {
    setReceiptNote('')
    setReceiptItems([])
    showProgress(undefined)
    reveal(undefined)
    confirmKeep(false)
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
  const draftLabels = {
    compose: t('新建任务草稿', 'New task draft'),
    follow: t('追问草稿', 'Follow-up draft'),
    workspace: t('工作区草稿', 'Workspace draft'),
  }
  const fileLabels = {
    task: t('任务', 'Task'),
    history: t('历史备份', 'History backup'),
    diagnostics: t('诊断', 'Diagnostics'),
    isolated: t('隔离记录', 'Isolated records'),
  }
  const skippedReasons = {
    read: t('已跳过，读取失败或编码不是 UTF-8', 'Skipped · unreadable or invalid UTF-8'),
    type: t('已跳过，未识别为本应用导出', 'Skipped · unrecognized export'),
    size: t('已跳过，超过 64 MiB', 'Skipped · over 64 MiB'),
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
        (index, bytes) => {
          if (!control.signal.aborted) showProgress({ index, bytes })
        },
      )
      if (control.signal.aborted) return
      setReview(result)
      notify('')
      if (retry) {
        const chosen = new Set(result.report.flatMap((r, i) => (r.orphan ? [i] : [])))
        select(chosen)
        // Never preselect a regular draft. A failed cleanup may predate
        // a replacement draft saved under exactly the same name.
        if (chosen.size === result.drafts.size) setPlan(prepareRemoval(result, chosen, false, protectedId))
        else
          notify(
            t(
              '上次清理未核实。请重新选择需要删除的草稿，未选中的草稿会保留。',
              'Previous cleanup unverified. Reselect drafts to remove. Unselected drafts will be kept.',
            ),
          )
      }
    } catch {
      if (!control.signal.aborted) failure()
    } finally {
      if (task.current === control) {
        task.current = undefined
        showProgress(undefined)
        wait(false)
      }
    }
  }
  async function confirm() {
    if (
      !plan ||
      locked ||
      stale ||
      plan.overflow ||
      (plan.keep && !keepRemainder) ||
      plan.protectedId !== protectedId
    )
      return
    wait(true)
    try {
      const { rows, failed } = await executeRemoval(plan)
      changed(rows)
      reset()
      refresh((t) => t + 1)
      error(!!failed)
      setReceiptItems([
        ...targets.map(
          (label) =>
            (failed ? t('请求删除 · ', 'Removal requested · ') : t('已删除 · ', 'Removed · ')) + label,
        ),
        ...(kept
          ? [
              (failed
                ? t('请求保留并解绑 · ', 'Detach requested · ')
                : t('保留并解绑 · ', 'Kept and detached · ')) + kept,
            ]
          : []),
      ])
      setReceiptNote(
        [
          failed
            ? t('待核验 ', 'Pending verification · ') + failed
            : plan.keep
              ? t('上次操作仍未核验', 'Previous cleanup still unverified')
              : t('已核验删除 ', 'Verified removed · ') + (plan.ids.size + totalDrafts),
          !failed && plan.detach ? t('保留并解绑 1', 'Kept and detached · 1') : '',
          t('未完整检查 ', 'Incomplete · ') + incomplete,
          t('跳过文件 ', 'Skipped files · ') + plan.review.skipped,
          t(
            '未覆盖其他对话引文、编辑器、隔离记录和磁盘导出。',
            'Other conversations’ quotes, editors, isolated records and files on disk are outside this cleanup.',
          ),
        ]
          .filter(Boolean)
          .join(' · '),
      )
      notify(
        failed
          ? t(
              '主存储已更新，仍待核对 ' + failed + ' 处。请复查未清理副本。',
              'Primary storage updated. Locations pending review · ' + failed + '. Review pending copies.',
            )
          : (plan.keep
              ? t(
                  '已保留未选草稿，上次删除未获核实。',
                  'Unselected drafts kept. Previous deletion not verified.',
                )
              : t('已核验本次操作。', 'This operation was verified.')) +
              t(
                '移除任务 ' +
                  plan.ids.size +
                  ' 条，删除草稿 ' +
                  totalDrafts +
                  ' 份，保留并解绑 ' +
                  Number(plan.detach) +
                  ' 份。',
                ' Tasks removed · ' +
                  plan.ids.size +
                  ' · Drafts removed · ' +
                  totalDrafts +
                  ' · Kept and detached · ' +
                  Number(plan.detach),
              ) +
              (byType ? ' ' + byType : '') +
              (plan.reopened ? t(' 重新开放断点 ', ' Reopened checkpoints · ') + plan.reopened : ''),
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
  const incomplete = review?.report.filter((r) => r.incomplete).length ?? 0
  const stamp = (time: number) =>
    new Date(time).toLocaleString(locale(), {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  function labelAt(item: Review['report'][number], index: number) {
    return [
      item.group && t('对话 ', 'Conversation ') + item.group,
      item.orphan && t('未关联追问', 'Unlinked follow-up'),
      (item.draftKind ? draftLabels[item.draftKind] : labels[item.area]) +
        ' #' +
        (item.fileNumber ?? index + 1),
      item.fileKind && fileLabels[item.fileKind],
      item.time !== undefined && stamp(item.time),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  // Only transient labels from this review. Linked entries outside the scope
  // must be visible too, without revealing their prompt, path or storage key.
  const targets: string[] = []
  let kept = ''
  if (plan && !stale) {
    const linkedLabel = t('关联 · ', 'Linked · ')
    const outside = linkedLabel + t('体检范围外 · ', 'Outside selection · ')
    const byId = new Map<string, string>()
    const byKey = new Map<string, string>()
    let next = plan.review.report.length
    plan.review.report.forEach((item, i) => {
      if (item.runId) byId.set(item.runId, labels[item.area] + ' #' + (i + 1))
      if (item.draftKey) byKey.set(item.draftKey, labelAt(item, i))
    })
    const remaining = new Set(plan.ids)
    plan.review.report.forEach((item, i) => {
      if (item.runId && remaining.delete(item.runId))
        targets.push((picked.has(i) ? '' : linkedLabel) + labelAt(item, i))
    })
    for (const row of plan.review.rows) {
      if (!remaining.has(row.id)) continue
      const ref = (row.interrupted && !row.resumedBy ? labels.checkpoint : labels.history) + ' #' + ++next
      byId.set(row.id, ref)
      targets.push(outside + ref + ' · ' + stamp(row.time))
    }
    for (const [key, raw] of plan.drafts) {
      if (raw === null) continue
      const kind = draftKind(key)
      const source = byId.get(draftParent(key, raw) ?? '')
      const found = byKey.get(key)
      const name = found
        ? ([...picked].some((index) => plan.review.report[index]?.draftKey === key) ? '' : linkedLabel) +
          found
        : outside + (kind ? draftLabels[kind] : labels.draft) + ' #' + ++next
      const label = name + (source ? t(' · 来源 ', ' · From ') + source : '')
      if (key === composeKey && plan.detach) kept = label
      else targets.push(label)
    }
  }
  const count = review?.report.filter((r) => r.risks.length).length ?? 0
  const groups = new Set(review?.report.flatMap((r) => (r.group && r.risks.length ? [r.group] : []))).size
  const totalDrafts = plan
    ? [...plan.drafts.values()].filter((v) => v !== null).length - Number(plan.detach)
    : 0
  const consent = plan?.ids.size || totalDrafts
  const counts = draftCounts(
    [...(plan?.drafts ?? [])].flatMap(([key, raw]) =>
      raw === null || (key === composeKey && plan?.detach) ? [] : [key],
    ),
  )
  const byType = (Object.keys(counts) as DraftKind[])
    .map((kind) => draftLabels[kind] + ' × ' + counts[kind])
    .join(' / ')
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
          {!!receipt?.kinds.length && (
            <small>
              {t('待复核的草稿类别', 'Draft categories to review')} ·{' '}
              {receipt.kinds
                .map((kind) => draftLabels[kind] + (receipt.counts[kind] ? ' × ' + receipt.counts[kind] : ''))
                .join(' / ')}
            </small>
          )}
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
        {(!plan || stale) && !review?.retry && (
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
        {busy && task.current && (
          <div className="review-progress">
            {progress && files[progress.index] && (
              <>
                <span>
                  {t('读取文件 ', 'Reading file ')}
                  {progress.index + 1} / {files.length}
                </span>
                <progress
                  aria-label={t('文件读取进度', 'File reading progress')}
                  max={Math.max(files[progress.index].size, 1)}
                  value={progress.bytes}
                />
              </>
            )}
            <button
              type="button"
              className="outline"
              onClick={() => {
                task.current?.abort()
                reset()
                notify(t('已取消体检。', 'Review canceled.'))
              }}
            >
              {t('取消体检', 'Cancel review')}
            </button>
          </div>
        )}
        {review?.retry && (!plan || stale) && (
          <button type="button" className="text" disabled={locked} onClick={reset}>
            {t('退出复查', 'Exit recheck')}
          </button>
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
        {receiptNote && (
          <p className="review-receipt" role="status">
            {receiptNote}
          </p>
        )}
        {!!receiptItems.length && (
          <details className="cleanup-receipt">
            <summary>
              {t('清理回执', 'Cleanup receipt')} · {receiptItems.length}
            </summary>
            <p>
              {t(
                '仅清理列出的本机副本。已导出的文件和已发送的内容不会被撤回。',
                'Only the listed local copies are cleared. Exported files and previously sent content remain outside this cleanup.',
              )}
            </p>
            <ol className="review-targets" tabIndex={0} aria-label={t('本次清理明细', 'Cleanup details')}>
              {receiptItems.map((label, i) => (
                <li key={i}>{label}</li>
              ))}
            </ol>
          </details>
        )}
        {review && !stale && !plan && (
          <>
            <p className="review-count" role="status" aria-atomic="true">
              {t('发现风险 ', 'Flagged · ')}
              {count}
              {t(' 项，已检查 ', ' / Checked · ')}
              {review.report.length - incomplete - review.skipped}
              {t('，未完整检查 ', ' / Incomplete · ')}
              {incomplete}
              {t('，跳过文件 ', ' / Files skipped · ')}
              {review.skipped}
              {t('，涉及对话 ', ' / Conversations flagged · ')}
              {groups}
            </p>
            {!!(review.skipped + incomplete) && (
              <p role="alert" className="error">
                {t(
                  '检查不完整，请检查权限、文件类型和大小。',
                  'Review incomplete. Check permissions, file types and sizes.',
                )}
              </p>
            )}
            <div className="review-findings">
              {review.report.map((r, i) => (
                <div key={i} className="review-item">
                  <label>
                    {(r.runId !== undefined || r.draftKey !== undefined) && (
                      <input
                        type="checkbox"
                        checked={picked.has(i)}
                        disabled={
                          locked || (r.runId === protectedId && !!protectedId) || (legacy && !r.orphan)
                        }
                        onChange={() => select(toggle(picked, i))}
                      />
                    )}
                    <span>
                      {labelAt(r, i)}
                      <small>
                        {r.skipped
                          ? skippedReasons[r.skipped]
                          : r.incomplete
                            ? t('检查不完整', 'Incomplete')
                            : r.risks.length
                              ? r.risks.map((s) => reasons[s]).join(' · ')
                              : t('未匹配', 'No match')}
                      </small>
                    </span>
                  </label>
                  {r.fileNumber && (
                    <div className="review-file">
                      <button
                        type="button"
                        className="text"
                        aria-expanded={shownFile === r.fileNumber}
                        onClick={() => reveal(shownFile === r.fileNumber ? undefined : r.fileNumber)}
                      >
                        {shownFile === r.fileNumber
                          ? t('隐藏文件名', 'Hide file name')
                          : t('查看文件名', 'Show file name')}
                      </button>
                      {shownFile === r.fileNumber && (
                        <bdi>{files[r.fileNumber - 1]?.name.split(/[\\/]/).at(-1)}</bdi>
                      )}
                    </div>
                  )}
                </div>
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
              disabled={locked || (!picked.size && (!review.retry || legacy))}
              onClick={() => {
                try {
                  confirmKeep(false)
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
          <div className="review-confirm" tabIndex={-1} ref={focusReview}>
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
            {byType && <p>{byType}</p>}
            {kept && (
              <p className="review-kept">
                {t('保留并解绑 · ', 'Keep and detach · ')}
                {kept}
              </p>
            )}
            {targets.length > 0 && (
              <ol className="review-targets" tabIndex={0} aria-label={t('将删除的条目', 'Items to delete')}>
                {targets.map((label, i) => (
                  <li key={i}>{label}</li>
                ))}
              </ol>
            )}
            {(plan.reopened > 0 || plan.redirected > 0) && (
              <p>
                {t('重新开放断点 ', 'Reopened checkpoints · ')}
                {plan.reopened}
                {t('，调整续跑链接 ', ' / Redirected continuations · ')}
                {plan.redirected}
                {t('，清理后断点 ', ' / Open after cleanup · ')}
                {plan.pending} / 20
              </p>
            )}
            {plan.overflow && (
              <p className="error" role="alert">
                {t(
                  '删除后会超过 20 条断点上限。请先清理其他未完成任务，或返回勾选整段续跑链。',
                  'This would exceed 20 open checkpoints. Remove another open task or select the whole continuation chain.',
                )}
              </p>
            )}
            {plan.mayDetach && (
              <label>
                <input
                  type="checkbox"
                  checked={!plan.detach}
                  disabled={locked}
                  onChange={(e) => setPlan({ ...plan, detach: !e.target.checked })}
                />
                {t(
                  '同时删除关联的新建任务草稿。默认保留草稿并解除与原对话的关联。',
                  'Also delete the linked new task draft. By default it is kept and detached from the original conversation.',
                )}
              </label>
            )}
            {!!plan.keep && (
              <label>
                <input
                  type="checkbox"
                  checked={keepRemainder}
                  disabled={locked}
                  onChange={(e) => confirmKeep(e.target.checked)}
                />
                {t(
                  '保留未选中的 ' + plan.keep + ' 份草稿并结束复查。上次删除仍未核实。',
                  'Keep ' +
                    plan.keep +
                    ' unselected drafts and close the review. Previous deletion remains unverified.',
                )}
              </label>
            )}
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
                disabled={locked || plan.overflow || (!!plan.keep && !keepRemainder)}
                className={consent ? 'danger' : 'outline'}
                onClick={() => void confirm()}
              >
                {consent
                  ? t('永久删除所选内容', 'Delete selection permanently')
                  : plan.detach
                    ? t('保留并解绑', 'Keep and detach')
                    : t('重新核验副本', 'Verify copies again')}
              </button>
            </div>
          </div>
        )}
      </details>
    </>
  )
}
