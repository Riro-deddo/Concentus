import { useState, type ComponentType } from 'react'
import { History, Trash2 } from 'lucide-react'
import { Modal } from './ui'
import { t, locale } from './i18n'

type Entry = { id: string; time: number; count?: number; kind?: string; unreadable?: boolean }
type List = { entries: Entry[]; days: number; limit: number }
type Change = { path: string; before: string | null; after: string | null }
type Preview = Change & { state: 'ready' | 'unchanged' | 'conflict' }
type Props = {
  disabled: boolean
  pending: boolean
  root: string
  request: <T>(action: string, data?: object) => Promise<T>
  Diff: ComponentType<{ changes: Change[] }>
  onBusy?: (busy: boolean) => void
  onRestored: (changes: Change[]) => void
  reconciling: boolean
  cancelLookup: () => void
  retryLookup?: () => void
}
function title(e: Entry) {
  return new Date(e.time).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'medium' })
}
function kind(e: Entry) {
  if (e.unreadable) return t('无法读取', 'Unreadable')
  if (e.kind === 'undo') return t('撤销前', 'Before undo')
  if (e.kind === 'restore') return t('恢复前', 'Before restore')
  if (e.kind === 'auto') return t('自动写入前', 'Before auto-write')
  return t('应用前', 'Before apply')
}
export default function WorkspaceSnapshots({
  disabled,
  pending,
  root,
  request,
  Diff,
  onBusy,
  onRestored,
  reconciling,
  cancelLookup,
  retryLookup,
}: Props) {
  const [open, show] = useState(false)
  const [working, wait] = useState(false)
  const [list, setList] = useState<List>()
  const [entry, current] = useState<Entry>()
  const [preview, inspect] = useState<Preview[]>([])
  const [selection, select] = useState<string[]>([])
  const [confirm, ask] = useState<'delete' | 'restore'>()
  const [error, fail] = useState('')
  const [info, message] = useState('')
  const locked = disabled || working
  async function task(work: () => Promise<void>, writing = false) {
    if (locked) return
    wait(true)
    fail('')
    message('')
    if (writing) onBusy?.(true)
    try {
      await work()
    } catch (error) {
      fail((error as Error).message)
      if (confirm === 'delete') reset()
      else ask(undefined)
    } finally {
      wait(false)
      if (writing) onBusy?.(false)
    }
  }
  function reset() {
    current(undefined)
    inspect([])
    select([])
    ask(undefined)
  }
  async function load() {
    reset()
    setList(undefined)
    setList(await request<List>('snapshots'))
  }
  function examine(e: Entry) {
    void task(async () => {
      const { changes } = await request<{ changes: Preview[] }>('snapshot-diff', { snapshot: e.id })
      current(e)
      inspect(changes)
      select([])
    })
  }
  function apply() {
    if (!entry || !confirm) return
    const snapshot = entry.id
    void task(async () => {
      if (confirm === 'delete') {
        await request('snapshot-delete', { snapshot, confirm: true })
        reset()
        setList((old) => old && { ...old, entries: old.entries.filter((e) => e.id !== snapshot) })
        message(t('已删除快照。项目文件未变。', 'Snapshot deleted. Project files unchanged.'))
      } else {
        if (pending || !selection.length) return
        await request('snapshot-restore', { snapshot, confirm: true, paths: selection })
        onRestored(preview.filter((c) => selection.includes(c.path)))
        reset()
        show(false)
      }
    }, true)
  }
  const label = t('项目快照', 'Snapshots')
  return (
    <>
      <button
        className="outline ws-snapshot-open"
        disabled={locked}
        aria-haspopup="dialog"
        onClick={() => {
          show(true)
          void task(load)
        }}
      >
        <History />
        {label}
      </button>
      {open && (
        <Modal
          title={label}
          close={() => {
            if (!working) show(false)
          }}
        >
          <section className="ws-snapshots">
            <small>{root}</small>
            {confirm && entry ? (
              <>
                <p>
                  {confirm === 'delete'
                    ? t(
                        '永久删除这份快照？项目文件不会更改。',
                        'Permanently delete this snapshot? Project files will not change.',
                      )
                    : t(
                        '将所选文件恢复到这次写入前。新增文件会删除，原先删除的文件会重建。恢复前将另存快照。',
                        'Restore selected files to their state before this write. New files will be removed and deleted files recreated. A new snapshot will be saved first.',
                      )}
                </p>
                <strong>
                  {title(entry)} · {kind(entry)}
                </strong>
                {confirm === 'restore' && <pre className="ws-code">{selection.join('\n')}</pre>}
                <div className="actions">
                  <button
                    className="outline"
                    disabled={locked}
                    onClick={() => (confirm === 'delete' ? reset() : ask(undefined))}
                  >
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    className={confirm === 'delete' ? 'danger' : 'primary'}
                    disabled={locked}
                    onClick={apply}
                  >
                    {confirm === 'delete'
                      ? t('确认删除', 'Confirm deletion')
                      : t('确认恢复', 'Confirm restore')}
                  </button>
                </div>
              </>
            ) : entry ? (
              <>
                <div className="line">
                  <button className="text" disabled={locked} onClick={() => void task(load)}>
                    {t('返回快照', 'Back to snapshots')}
                  </button>
                  <small>{title(entry)}</small>
                </div>
                <p>
                  {t(
                    '绿色是准备恢复的内容。快照之后又有修改的文件不会覆盖，可先恢复较新的快照。',
                    'Green shows the content to restore. Later edits are protected. Restore newer snapshots first if needed.',
                  )}
                </p>
                {preview.map((c) => (
                  <div className="ws-snap-file" key={c.path}>
                    <label>
                      <input
                        type="checkbox"
                        disabled={locked || pending || c.state !== 'ready'}
                        checked={selection.includes(c.path)}
                        aria-label={t('恢复 ', 'Restore ') + c.path}
                        onChange={(ev) =>
                          select(
                            ev.target.checked
                              ? [...selection, c.path]
                              : selection.filter((p) => p !== c.path),
                          )
                        }
                      />
                      {c.state === 'unchanged'
                        ? t('已是此版本', 'Already restored')
                        : c.state === 'conflict'
                          ? t('文件有变更或无法读取', 'Changed or unreadable')
                          : c.after === null
                            ? t('删除新增文件', 'Remove created file')
                            : c.before === null
                              ? t('恢复已删除文件', 'Recreate deleted file')
                              : t('恢复原内容', 'Restore previous content')}
                    </label>
                    <Diff changes={[c]} />
                  </div>
                ))}
                {pending && <small>{t('请先处理待审修改。', 'Resolve the pending review first.')}</small>}
                <div className="actions">
                  <button className="outline" disabled={locked} onClick={() => examine(entry)}>
                    {t('重新核对', 'Recheck')}
                  </button>
                  <button
                    className="primary"
                    disabled={locked || pending || !selection.length}
                    onClick={() => ask('restore')}
                  >
                    {t('恢复所选', 'Restore selected')} ({selection.length})
                  </button>
                </div>
              </>
            ) : list ? (
              <>
                <p>
                  {t(
                    '每次写入前自动备份本次变更的文件。仅在本机应用数据目录加密保存，密钥也在该目录。保留最近 ',
                    'Changed files are backed up before each write. Encrypted snapshots and their key stay in local app data. Keep the latest ',
                  )}
                  {list.limit}
                  {t(' 批，最多 ', ' batches for up to ')}
                  {list.days}
                  {t(' 天。', ' days.')}
                </p>
                {!list.entries.length && (
                  <p>{t('此项目还没有快照。', 'No snapshots for this project yet.')}</p>
                )}
                {list.entries.map((e) => (
                  <div className="ws-snap-row" key={e.id}>
                    <button className="text" disabled={locked || e.unreadable} onClick={() => examine(e)}>
                      <strong>{title(e)}</strong>
                      <small>
                        {kind(e)}
                        {!e.unreadable && ' · ' + e.count + t(' 个文件', e.count === 1 ? ' file' : ' files')}
                      </small>
                    </button>
                    <button
                      className="icon"
                      aria-label={t('删除快照 ', 'Delete snapshot ') + title(e)}
                      disabled={locked}
                      onClick={() => {
                        current(e)
                        ask('delete')
                        message('')
                        fail('')
                      }}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </>
            ) : (
              !working && (
                <button className="outline" onClick={() => void task(load)}>
                  {t('重新加载', 'Reload')}
                </button>
              )
            )}
            {reconciling ? (
              <button className="text" onClick={cancelLookup}>
                {t('正在核对结果，停止查询', 'Checking result. Stop checking')}
              </button>
            ) : (
              working && <small role="status">{t('正在处理…', 'Working…')}</small>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {retryLookup && !working && (
              <button
                className="outline"
                onClick={() => {
                  reset()
                  show(false)
                  retryLookup()
                }}
              >
                {t('重新核对操作', 'Check operation again')}
              </button>
            )}
            {info && <p role="status">{info}</p>}
          </section>
        </Modal>
      )}
    </>
  )
}
