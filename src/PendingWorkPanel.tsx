import { useRef, useState } from 'react'
import { ChevronRight, Download, Trash2 } from 'lucide-react'
import { t } from './i18n'
import { Modal } from './ui'
import { useExportScope } from './ExportScope'
import type { NumberedItem } from './pendingWork'
import { ConflictCopy, DraftRecovery } from './DraftRecovery'
import './pending.css'

function PendingRow({
  item,
  close,
  edits,
}: {
  item: NumberedItem
  close: () => void
  edits: Map<string, string>
}) {
  const [clear, ask] = useState(false)
  const [message, notice] = useState('')
  const [saving, wait] = useState(false)
  const [editing, setEditing] = useState<string>()
  function edit(next?: string) {
    setEditing(next)
    if (next?.trim() && next !== item.text?.()) edits.set(item.key, next)
    else edits.delete(item.key)
  }
  const scope = useExportScope(item.run)
  async function save(copy?: string) {
    if (saving) return
    wait(true)
    try {
      const report = await import('./executionReport')
      if (item.run) await report.exportRun(item.run, scope.scope)
      else await report.exportDraftText(copy ?? item.text?.() ?? '')
      notice(t('已请求导出，请核对文件。', 'Export requested. Check the saved file.'))
    } catch {
      notice(
        t(
          '未导出，请核对内容与本地检查状态。',
          'Export paused. Check the content and the local review status.',
        ),
      )
    } finally {
      wait(false)
    }
  }
  const label = item.label + ' #' + item.number
  const locked = saving || item.disabled
  return (
    <li className="pending-item" aria-label={label}>
      <div className="pending-heading">
        <strong>{label}</strong>
        {!!item.open && (
          <button
            className="text pending-return"
            disabled={locked}
            onClick={() => {
              close()
              item.open?.()
            }}
          >
            {t('返回处理', 'Resume')}
            <ChevronRight />
          </button>
        )}
      </div>
      <DraftRecovery item={item} />
      {item.stored && <ConflictCopy id={item.key} save={save} disabled={locked} />}
      {!!item.linked.length && (
        <small>
          {t('关联未发输入', 'Linked unsent input')} {item.linked.map((n) => '#' + n).join(', ')}
        </small>
      )}
      {editing !== undefined && item.edit && (
        <>
          <small>
            {t(
              '关闭会在本窗口保留非空修改。点取消可恢复原文。',
              'Closing keeps non-empty edits in this window. Cancel restores the original.',
            )}
          </small>
          <textarea
            aria-label={label}
            maxLength={4000}
            value={editing}
            onChange={(e) => edit(e.target.value)}
          />
          <div className="pending-actions">
            <button className="outline" onClick={() => edit(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="primary"
              disabled={locked || !editing.trim()}
              onClick={() => {
                item.edit?.(editing)
                edit(undefined)
                notice(t('已在当前窗口更新，未发送。', 'Updated in this window. Nothing sent.'))
              }}
            >
              {t('保留修改', 'Keep edits')}
            </button>
          </div>
        </>
      )}
      {clear ? (
        <div className="pending-confirm">
          <p>
            {t('确认放弃以下内容？无法撤销。', 'Discard these items? This cannot be undone.')}{' '}
            {[item.number, ...item.linked].map((n) => '#' + n).join(', ')}
          </p>
          <div className="pending-actions">
            <button className="outline" onClick={() => ask(false)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              disabled={locked}
              className="danger pending-confirm-discard"
              onClick={() => {
                ask(false)
                item.discard?.()
              }}
            >
              {t('确认放弃', 'Confirm discard')}
            </button>
          </div>
        </div>
      ) : (
        editing === undefined && (
          <div className="pending-actions">
            {item.edit && (
              <button disabled={locked} className="outline" onClick={() => edit(item.text?.() ?? '')}>
                {t('编辑留言', 'Edit message')}
              </button>
            )}
            {scope.control}
            {(item.run || item.text?.()?.trim()) && (
              <button
                disabled={locked || scope.blocked}
                className="outline pending-export"
                title={
                  item.run
                    ? scope.notice
                    : t('只保存输入文字，不包含附件或上文。', 'Input text only. No files or prior turns.')
                }
                onClick={() => save()}
              >
                <Download />
                {item.run ? t('导出', 'Export') : t('导出文字', 'Export text')}
              </button>
            )}
            {item.discard && (
              <button
                className="text pending-discard"
                disabled={locked}
                onClick={() => {
                  notice('')
                  ask(true)
                }}
              >
                <Trash2 />
                {t('放弃', 'Discard')}
              </button>
            )}
          </div>
        )
      )}
      {message && <small role="status">{message}</small>}
    </li>
  )
}

export default function PendingWork({ items, close: dismiss }: { items: NumberedItem[]; close: () => void }) {
  const edits = useRef(new Map<string, string>())
  function close() {
    for (const item of items) {
      const text = edits.current.get(item.key)
      if (text) item.edit?.(text)
    }
    dismiss()
  }
  const local = items.filter((item) => item.stored)
  return (
    <Modal title={t('待处理内容', 'Pending work')} close={close}>
      <section className="pending-center">
        <p>
          {t(
            '临时回答和未发留言不会写入历史。导出文字不包含附件或上文。',
            'Temporary replies and unsent board messages stay out of history. Text exports omit files and prior turns.',
          )}
        </p>
        {items.length ? (
          <>
            {items.length > local.length && (
              <>
                <h3>{t('当前窗口', 'In this window')}</h3>
                <ul>
                  {items
                    .filter((item) => !item.stored)
                    .map((item) => (
                      <PendingRow key={item.key} item={item} close={close} edits={edits.current} />
                    ))}
                </ul>
              </>
            )}
            {!!local.length && (
              <>
                <h3>{t('本机已保存 · 未加载', 'Saved on this device · Not loaded')}</h3>
                <p>
                  {t(
                    '选择返回处理以读取草稿。已过期的内容无法恢复。',
                    'Resume to load a draft. Expired drafts cannot be recovered.',
                  )}
                </p>
                <ul>
                  {local.map((item) => (
                    <PendingRow key={item.key} item={item} close={close} edits={edits.current} />
                  ))}
                </ul>
              </>
            )}
          </>
        ) : (
          <p role="status">{t('已全部处理。', 'All caught up.')}</p>
        )}
      </section>
    </Modal>
  )
}
