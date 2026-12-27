import { useState } from 'react'
import { draftCache } from '../shared/draft-cache.mjs'
import { verifiedDraft } from './draftStorage'
import { t } from './i18n'
import type { WorkItem } from './pendingWork'

type Saved = { draft?: { prompt?: string }; prompt?: string; follow?: boolean; source?: string }

function text(value: unknown) {
  const entry = value as Saved | undefined
  const prompt = typeof value === 'string' ? value : (entry?.draft?.prompt ?? entry?.prompt)
  return typeof prompt === 'string' ? prompt : ''
}

export function DraftRecovery({ item }: { item: WorkItem }) {
  if (!item.recovery) return null
  const { id, materials } = item.recovery
  const prompt = item.text?.()
  let saved = false
  try {
    saved = !!id && verifiedDraft(id) && !!prompt && text(draftCache(localStorage).read(id)) === prompt
  } catch {
    // Never promise recovery if browser storage cannot be read.
  }
  return (
    <small className="draft-recovery">
      {saved
        ? t('正文已存于本机', 'Text saved on this device')
        : t('当前输入仅在本窗口', 'Current input in this window only')}
      {!!materials &&
        t(
          ' · ' + materials + ' 项资料或文件选择需重新添加并核对',
          ' · Re-add and review materials or file selections (' + materials + ')',
        )}
    </small>
  )
}

export function ConflictCopy({
  id,
  save,
  disabled,
}: {
  id: string
  save: (text: string) => void
  disabled?: boolean
}) {
  const [open, show] = useState(false)
  if (!id.startsWith('compose:conflict:') && !id.startsWith('workspace:conflict:')) return null
  const workspace = id.startsWith('workspace:')
  let other = '',
    latest = ''
  if (open) {
    try {
      const local = draftCache(localStorage)
      const copy = local.read(id) as Saved | undefined
      const key = workspace
        ? 'workspace:' + id.split(':').slice(2, -1).join(':')
        : copy?.follow
          ? 'follow:' + copy.source
          : 'compose'
      other = text(copy)
      latest = text(local.read(key))
    } catch {
      // Do not retain either value when storage is cleared or disabled.
    }
  }
  return (
    <div className="draft-conflict">
      <small>
        {t(
          '两页编辑了同一份草稿，已分开保留。',
          'Two tabs edited this draft. Both versions were kept separately.',
        )}
      </small>
      <button type="button" className="text" aria-expanded={open} onClick={() => show(!open)}>
        {open ? t('收起', 'Collapse') : t('对比正文', 'Compare text')}
      </button>
      {open && (
        <div className="conflict-pair">
          {[other, latest].map((body, i) => (
            <label key={i}>
              {i === 0 ? t('保留的副本', 'Preserved copy') : t('当前本机草稿', 'Current local draft')}
              {body ? (
                <textarea readOnly value={body} onFocus={(e) => e.currentTarget.select()} />
              ) : (
                <small>{t('已移走或不可用', 'Moved or unavailable')}</small>
              )}
            </label>
          ))}
        </div>
      )}
      {open && other && (
        <button
          type="button"
          className="outline pending-export"
          disabled={disabled}
          onClick={() => save(other)}
        >
          {t('另存副本文字', 'Export copy as text')}
        </button>
      )}
    </div>
  )
}
