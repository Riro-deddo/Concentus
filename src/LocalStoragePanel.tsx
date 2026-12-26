import { useEffect, useRef, useState } from 'react'
import { Download, Upload, Trash2 } from 'lucide-react'
import { decodeHistory, sources, type Provider, type Run } from './data'
import { clearProfiles, readProfiles } from './modelProfiles'
import type { Profiles, TaskKind } from '../shared/model-performance.mjs'
import {
  backupHistory,
  backupIsCurrent,
  changeHistory,
  withRunLock,
  HistoryConflict,
  unreadableHistory,
  historySize,
  legacyBackup,
  awaitingLegacyHistory,
  historyCleanupVerified,
  unverifiedCopies,
  sameHistory,
  repairedPreview,
} from './historyStore'
import { packHistory, unpackHistory } from '../shared/history-archive.mjs'
import { mergeArchive } from '../shared/task-checkpoint.mjs'
import { t } from './i18n'
import { DataControls } from './DataControls'
import { cleanableHistory } from './historyExpiry'
import { LocalPrivacyReview } from './LocalPrivacyReview'
import { checkExport } from './retainedPrivacy'
import { privacyRevision } from './privacySession'
import './local-storage.css'

type Props = { runs: Run[]; changed: (runs: Run[]) => void; busy: boolean; protectedId?: string }
type Action =
  | { type: 'import'; rows: Run[] }
  | { type: 'clean'; ids: string[] }
  | { type: 'reconcile' }
  | { type: 'isolated'; items: unknown[] }
function download(file: Blob, isolated = false) {
  const link = document.createElement('a')
  link.download =
    'Concentus-' + (isolated ? 'isolated' : 'history') + '-' + new Date().toISOString().slice(0, 10) + '.json'
  link.href = URL.createObjectURL(file)
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
function draftCount() {
  try {
    return Object.keys(localStorage).filter(
      (k) => k.startsWith('concentus:draft:v1:') && !k.startsWith('concentus:draft:v1:proposal:'),
    ).length
  } catch {
    return '—'
  }
}

function ModelProfiles({ disabled }: { disabled: boolean }) {
  const [rows, setRows] = useState(readProfiles)
  const [preview, setPreview] = useState<Profiles>()
  const [notice, setNotice] = useState<'cleared' | 'changed' | 'error'>()
  const categories: Record<TaskKind, string> = {
    writing: t('写作', 'Writing'),
    structured: t('结构化输出', 'Structured output'),
    math: t('计算', 'Math'),
    code: t('代码', 'Code'),
    analysis: t('分析', 'Analysis'),
    general: t('通用', 'General'),
  }
  useEffect(() => {
    const refresh = () => setRows(readProfiles())
    refresh()
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [disabled])
  function clear() {
    if (disabled || !preview) return
    setPreview(undefined)
    const current = readProfiles()
    if (JSON.stringify(current) !== JSON.stringify(preview)) {
      setRows(current)
      setNotice('changed')
      return
    }
    try {
      clearProfiles()
      setRows([])
      setNotice('cleared')
    } catch {
      setNotice('error')
    }
  }
  return (
    <details
      className="model-profiles"
      onToggle={() => {
        setPreview(undefined)
        setNotice(undefined)
        setRows(readProfiles())
      }}
    >
      <summary>{t('模型能力档案', 'Model performance')}</summary>
      <p>
        {t(
          '仅在本机按任务类别统计，不保存问题和回答。校验只检查格式、长度或算式，不能衡量事实正确率。无样本时显示 —。',
          'Local statistics by task type. Prompts and answers are excluded. Checks cover format, length or arithmetic and do not measure factual accuracy. A dash means no samples.',
        )}
      </p>
      {!!rows.length && (
        <ul className="profile-list" tabIndex={0} aria-label={t('各模型统计', 'Statistics by model')}>
          {rows.map((r) => (
            <li key={r.provider + '|' + r.model + '|' + r.kind}>
              <div className="profile-heading">
                <strong>
                  {Object.hasOwn(sources, r.provider) ? sources[r.provider as Provider].name : r.provider}
                  {r.model && ' · ' + r.model}
                </strong>
                <span>{categories[r.kind]}</span>
              </div>
              <dl>
                <div>
                  <dt>{t('调用成功', 'Calls completed')}</dt>
                  <dd>
                    {r.successes} / {r.attempts}
                  </dd>
                </div>
                <div>
                  <dt>{t('校验通过', 'Checks passed')}</dt>
                  <dd>{r.checks ? r.passed + ' / ' + r.checks : '—'}</dd>
                </div>
                <div>
                  <dt>{t('分工成功', 'Valid plans')}</dt>
                  <dd>{r.plans ? r.planned + ' / ' + r.plans : '—'}</dd>
                </div>
                <div>
                  <dt>{t('平均耗时', 'Mean duration')}</dt>
                  <dd>{r.timed ? (r.totalMs / r.timed / 1000).toFixed(2) + t(' 秒', ' s') : '—'}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      )}
      {!rows.length && notice !== 'cleared' && (
        <p>{t('尚无记录。实际运行任务后，这里会显示统计。', 'Run a task to start collecting statistics.')}</p>
      )}
      {notice === 'cleared' && !rows.length && <p role="status">{t('档案已清空。', 'Profiles cleared.')}</p>}
      {notice === 'changed' && (
        <p role="status">{t('档案已更新，请重新确认。', 'Profiles changed. Review them again.')}</p>
      )}
      {notice === 'error' && (
        <p className="error" role="alert">
          {t(
            '无法清空档案，请检查本地存储权限。',
            'Could not clear profiles. Check local storage permissions.',
          )}
        </p>
      )}
      {preview ? (
        <div role="group">
          <p>
            {t('清空所有模型统计？任务历史会保留。', 'Clear all model statistics? Task history will stay.')}
          </p>
          <div className="storage-buttons">
            <button className="outline" onClick={() => setPreview(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button className="danger" disabled={disabled} onClick={clear}>
              {t('确认清空档案', 'Confirm profile reset')}
            </button>
          </div>
        </div>
      ) : (
        !!rows.length && (
          <button
            className="text"
            disabled={disabled}
            onClick={() => {
              setNotice(undefined)
              setPreview(rows)
            }}
          >
            <Trash2 />
            {t('清空档案', 'Clear profiles')}
          </button>
        )
      )}
    </details>
  )
}

export default function LocalStoragePanel({ runs, changed, busy, protectedId }: Props) {
  const field = useRef<HTMLInputElement>(null)
  const [action, setAction] = useState<Action & { preview: Run[] }>()
  function confirm(plan?: Action) {
    setAction(plan && { ...plan, preview: runs })
  }
  const [working, wait] = useState(false)
  const [info, message] = useState('')
  const pending = runs.filter((r) => r.interrupted && !r.resumedBy).length
  const size = historySize(runs)
  const isolated = unreadableHistory()
  const cleanable = cleanableHistory(runs, protectedId)
  const legacyPending = awaitingLegacyHistory()
  const disabled = busy || working
  async function exportIsolated() {
    if (working) return
    wait(true)
    try {
      await checkExport(isolated)
      if (unreadableHistory() !== isolated) throw new HistoryConflict()
      download(new Blob([JSON.stringify({ isolated })], { type: 'application/json' }), true)
    } catch {
      message(
        t(
          '未导出。隔离记录已变化、含疑似凭据或本机检查未完成。',
          'Export paused. Isolated records changed, contain possible credentials or could not be checked.',
        ),
      )
    } finally {
      wait(false)
    }
  }
  async function backup() {
    if (working) return
    wait(true)
    message(t('正在准备并校验备份…', 'Preparing and verifying the backup…'))
    try {
      const rows = await backupHistory(runs)
      if ((!sameHistory(rows, runs) && !repairedPreview(rows, runs)) || !rows.length)
        throw new HistoryConflict()
      mergeArchive([], rows)
      const stamp = privacyRevision()
      await checkExport(rows)
      const { blob, volumes } = await packHistory(rows)
      if (!(await backupIsCurrent(rows)) || stamp !== privacyRevision()) throw new HistoryConflict()
      download(blob)
      if (legacyBackup(rows))
        return message(
          t(
            '已校验并导出当前可读的旧版副本。由于存储故障，记录可能不完整，请保留本机数据。',
            'The readable legacy copy was verified and exported. Storage issues may leave it incomplete. Keep your local data.',
          ),
        )
      message(
        t(
          '已校验 ' +
            rows.length +
            ' 条记录，' +
            volumes +
            ' 个数据分卷合并在一个 JSON 文件中。清理前请确认文件已保存。',
          'Verified ' +
            rows.length +
            ' records across ' +
            volumes +
            ' parts in one JSON file. Confirm it was saved before cleanup.',
        ),
      )
    } catch (e) {
      message(
        e instanceof HistoryConflict
          ? t('历史已更新，请重新导出。', 'History changed. Export again.')
          : t(
              '未导出。请先做本地隐私体检，检查凭据、服务连接和备份完整性。',
              'Export paused. Run the local privacy review and check credentials, service access and backup integrity.',
            ),
      )
    } finally {
      wait(false)
    }
  }
  async function read(file?: File) {
    if (!file) return
    wait(true)
    message('')
    try {
      const { valid, rejected } = decodeHistory(await unpackHistory(file))
      if (rejected.length) throw Error()
      mergeArchive([], valid)
      confirm({ type: 'import', rows: valid })
    } catch {
      message(
        t(
          '备份不完整、格式不支持或校验失败，未导入任何内容。',
          'Incomplete, unsupported or corrupt backup. Nothing was imported.',
        ),
      )
    } finally {
      wait(false)
    }
  }
  async function apply() {
    if (!action || disabled) return
    wait(true)
    try {
      if (action.type === 'reconcile') {
        const next = await withRunLock(() => changeHistory(undefined, false, [], 'reconcile'))
        changed(next)
        if (awaitingLegacyHistory()) throw Error()
        message(
          t(
            '已核对旧版历史。当前 ' + next.length + ' 条记录，隔离 ' + unreadableHistory().length + ' 条。',
            'Older history reviewed. ' +
              next.length +
              ' records, ' +
              unreadableHistory().length +
              ' isolated.',
          ),
        )
        return
      }
      const edit = () =>
        changeHistory(
          (all) => {
            // Recheck the preview under the IDB write lock before any mutation.
            if (!sameHistory(action.preview, all)) throw new HistoryConflict()
            if (action.type === 'import') {
              try {
                return mergeArchive(all, action.rows)
              } catch {
                throw new HistoryConflict('merge')
              }
            }
            if (action.type === 'isolated') {
              if (JSON.stringify(action.items) !== JSON.stringify(unreadableHistory()))
                throw new HistoryConflict()
              return all
            }
            if (action.type !== 'clean') throw new HistoryConflict()
            const safe = cleanableHistory(all, protectedId)
            return all.filter((r) => !safe.has(r.id) || !action.ids.includes(r.id))
          },
          action.type === 'isolated',
          action.type === 'import' ? 'all' : [],
          action.type === 'import' ? 'restore' : 'cleanup',
        )
      const next = await withRunLock(edit)
      changed(next)
      message(
        action.type === 'import'
          ? t('新增 ', 'Imported ') +
              (next.length - runs.length) +
              t(' 条，已跳过重复项。', ' tasks. Duplicates skipped.')
          : !historyCleanupVerified(next)
            ? t(
                '主存储移除 ' +
                  (action.type === 'isolated' ? action.items.length : runs.length - next.length) +
                  ' 条，保留任务 ' +
                  next.length +
                  ' 条。未能核实 ' +
                  unverifiedCopies(next) +
                  ' 处，请检查存储权限。',
                'Primary records removed · ' +
                  (action.type === 'isolated' ? action.items.length : runs.length - next.length) +
                  '. Tasks kept · ' +
                  next.length +
                  '. Unverified copies · ' +
                  unverifiedCopies(next) +
                  '. Check storage access.',
              )
            : t('清理完成。已核验，移除 ', 'Cleanup complete. Verified. Removed ') +
              (action.type === 'isolated' ? action.items.length : runs.length - next.length) +
              t(' 条，保留任务 ', ' records. Tasks kept · ') +
              next.length,
      )
    } catch (error) {
      if (error instanceof HistoryConflict && error.message !== 'merge')
        void changeHistory().then(changed, () => {})
      message(
        error instanceof HistoryConflict && error.message === 'orphan'
          ? t(
              '已暂停合并。发现同一任务的未关联追问草稿。请先核对并清理草稿，再重新导入。',
              'Merge paused. An unlinked draft matches this task. Review and clear the draft before importing.',
            )
          : action.type === 'reconcile' || (error instanceof HistoryConflict && error.message === 'legacy')
            ? t(
                '旧版记录尚未合并。请检查存储权限和空间后再核对。',
                'Older records are still pending. Check storage access and available space, then review again.',
              )
            : error instanceof HistoryConflict
              ? error.message === 'merge'
                ? t(
                    '备份与本机记录冲突或超过容量。未覆盖任何记录。',
                    'Conflicting records or too many tasks. Nothing was overwritten.',
                  )
                : t(
                    '任务正在运行或历史已更新，请重新检查。',
                    'A task is running or history changed. Review it again.',
                  )
              : t('无法写入，请检查存储空间和权限。', 'Could not save. Check storage space and permissions.'),
      )
    } finally {
      wait(false)
      confirm(undefined)
    }
  }
  return (
    <div className="local-store">
      <dl>
        <div>
          <dt>{t('任务记录', 'Task records')}</dt>
          <dd>{runs.length}</dd>
        </div>
        <div>
          <dt>{t('未完成断点', 'Open checkpoints')}</dt>
          <dd>{pending} / 20</dd>
        </div>
        <div>
          <dt>{t('本地草稿', 'Local drafts')}</dt>
          <dd>{draftCount()}</dd>
        </div>
        <div>
          <dt>{t('历史正文与元数据', 'History data')}</dt>
          <dd>{size < 1048576 ? Math.ceil(size / 1024) + ' KiB' : (size / 1048576).toFixed(1) + ' MiB'}</dd>
        </div>
      </dl>
      {legacyPending && (
        <section className="legacy-pending">
          <p className="error" role="alert">
            {t(
              '旧记录尚未合并。当前备份不含旧记录，历史清理已暂停。恢复存储权限后，请核对并合并。',
              'Older records are pending. Current backups exclude them. History cleanup is paused. Restore storage access, then review and merge.',
            )}
          </p>
          {!action && (
            <button className="outline" disabled={disabled} onClick={() => confirm({ type: 'reconcile' })}>
              {t('核对旧版历史', 'Review older history')}
            </button>
          )}
        </section>
      )}
      {pending >= 16 && (
        <p className="error">
          {t(
            '断点接近上限，请导出后在搜索任务中清理。',
            'Near checkpoint capacity. Export and remove old records in Search tasks.',
          )}
        </p>
      )}
      <p>
        {t(
          '备份以明文包含任务、上下文和回答，不含账号配置、草稿和暂存的修改。请妥善保管，仅导入可信备份。',
          'Backups include prompts, context and answers in plain text. Account settings, drafts and saved edits are excluded. Keep backups private. Import trusted files only.',
        )}
      </p>
      {!!isolated.length && (
        <p className="error" role="alert">
          {t('已隔离无法读取的记录 ', 'Unreadable records isolated · ')}
          {isolated.length}
        </p>
      )}
      {action ? (
        <div role="group">
          <p>
            {action.type === 'reconcile'
              ? t(
                  '将旧版记录合并到当前历史？未能合并的内容将单独隔离。不会自动发送任务。',
                  'Merge older records into current history? Unmergeable items will be isolated. No tasks will be sent.',
                )
              : action.type === 'import'
                ? t('合并备份中的 ', 'Merge ') +
                  action.rows.length +
                  t(
                    ' 条记录？不会自动执行任务或替换现有记录。',
                    ' records? No tasks will run and no records will be replaced.',
                  )
                : action.type === 'clean'
                  ? t(
                      '永久清理已完成的任务和相关续跑记录，共 ',
                      'Permanently remove completed tasks and their continuations · ',
                    ) +
                    action.ids.length +
                    t(
                      ' 条？同步清理本机兼容副本和相关追问草稿。关联的新建任务草稿保留并解绑。未完成任务、其他草稿和导出文件保留。其他对话仍可能包含上文。',
                      ' records? This also cleans the local mirror and linked follow-up drafts. Linked new task drafts are kept and detached. Open checkpoints, other drafts and exported files stay. Other conversations may retain earlier context.',
                    )
                  : t(
                      '永久删除隔离的记录？请先导出备份。',
                      'Permanently delete isolated records? Export them first.',
                    )}
          </p>
          <div className="actions">
            <button className="outline" disabled={working} onClick={() => confirm(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className={action.type === 'import' || action.type === 'reconcile' ? 'primary' : 'danger'}
              disabled={disabled}
              onClick={() => void apply()}
            >
              {action.type === 'reconcile'
                ? t('确认合并', 'Confirm merge')
                : action.type === 'import'
                  ? t('确认导入', 'Import backup')
                  : t('确认清理', 'Confirm cleanup')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="storage-buttons">
            <button className="outline" disabled={!runs.length || working} onClick={() => void backup()}>
              <Download />
              {t('导出全部历史', 'Export history')}
            </button>
            <button className="outline" disabled={disabled} onClick={() => field.current?.click()}>
              <Upload />
              {t('导入历史', 'Import history')}
            </button>
            <input
              hidden
              type="file"
              ref={field}
              accept=".json,application/json"
              onChange={(e) => {
                void read(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <button
              className="danger"
              disabled={disabled || legacyPending || !cleanable.size}
              onClick={() => confirm({ type: 'clean', ids: [...cleanable] })}
            >
              <Trash2 />
              {t('清理已完成任务', 'Remove completed tasks')}
            </button>
          </div>
          {isolated.length > 0 && (
            <div className="storage-buttons">
              <button className="text" disabled={working} onClick={() => void exportIsolated()}>
                {t('导出隔离记录', 'Export isolated records')}
              </button>
              <button
                className="danger"
                disabled={disabled || legacyPending}
                onClick={() => confirm({ type: 'isolated', items: isolated })}
              >
                {t('删除隔离记录', 'Delete isolated records')}
              </button>
            </div>
          )}
        </>
      )}
      {info && !action && <p role="status">{info}</p>}
      <LocalPrivacyReview
        disabled={disabled || !!action}
        runs={runs}
        protectedId={protectedId}
        changed={(next) => {
          message('')
          changed(next)
        }}
      />
      <DataControls disabled={disabled || !!action} runs={runs} protectedId={protectedId} changed={changed} />
      <ModelProfiles disabled={disabled || !!action} />
    </div>
  )
}
