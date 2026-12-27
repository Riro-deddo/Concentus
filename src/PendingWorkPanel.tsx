import { useState } from 'react'
import { ChevronRight, Download, Trash2 } from 'lucide-react'
import { t } from './i18n'
import { Modal } from './ui'
import { useExportScope } from './ExportScope'
import type { WorkItem } from './pendingWork'
import './pending.css'

function PendingRow({ item, index, close }: { item: WorkItem; index: number; close: () => void }) {
  const [clear, ask] = useState(false)
  const [message, notice] = useState('')
  const [saving, wait] = useState(false)
  const [editing, edit] = useState<string>()
  const scope = useExportScope(item.run)
  async function save() {
    if (saving) return
    wait(true)
    try {
      const report = await import('./executionReport')
      if (item.run) await report.exportRun(item.run, scope.scope)
      else await report.exportDraftText(item.text?.() ?? '')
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
  const label = item.label + ' #' + (index + 1)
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
      {editing !== undefined && item.edit && (
        <>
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
            {t(
              '放弃此项和它的未发输入？此操作无法撤销。',
              'Discard this item and its unsent input? This cannot be undone.',
            )}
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
                onClick={save}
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

export default function PendingWork({ items, close }: { items: WorkItem[]; close: () => void }) {
  return (
    <Modal title={t('待处理内容', 'Pending work')} close={close}>
      <section className="pending-center">
        <p>
          {t(
            '仅列出当前窗口中的内容。临时回答和未发留言不会写入历史。导出文字不包含附件或上文。',
            'Items in this window only. Temporary replies and unsent board messages stay out of history. Text exports omit files and prior turns.',
          )}
        </p>
        {items.length ? (
          <ul>
            {items.map((item, index) => (
              <PendingRow key={item.key} item={item} index={index} close={close} />
            ))}
          </ul>
        ) : (
          <p role="status">{t('已全部处理。', 'All caught up.')}</p>
        )}
      </section>
    </Modal>
  )
}
