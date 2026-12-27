import { useEffect, useRef, useState } from 'react'
import { BookOpen } from 'lucide-react'
import {
  maxProjectNotes,
  memoryKey,
  readMemory,
  saveMemory,
  summaryDraft,
  validNotes,
  type ProjectProgress,
  type ProjectRecord,
} from '../shared/project-memory.mjs'
import { locale, t } from './i18n'
import { safeToStore } from './privacyGate'
import { Modal } from './ui'
import './project-memory.css'

type Draft = { notes: string; previous: string; excerpt: boolean; incoming?: string }
export type ProjectSettings = Pick<ProjectProgress, 'speed' | 'mode'>
export type TaskStats = Omit<ProjectProgress, 'time' | 'status' | 'restoredAt'>

export function useProjectMemory(projectKey: string | undefined, recipients: readonly unknown[]) {
  const [record, setRecord] = useState<ProjectRecord>({ notes: '' })
  const [draft, setDraft] = useState<Draft>()
  const [folded, fold] = useState(false)
  const [issue, setIssue] = useState<'read' | 'save' | 'stale' | 'private'>()
  const [checking, setChecking] = useState(false)
  const sequence = useRef(0)
  // A changed lineup or an edit to the note invalidates the previous audience.
  const [audience, approve] = useState<readonly unknown[]>()
  const clearingVersion = useRef<string | null>(null)
  const shared = !!record.notes && recipients === audience

  function cancelCheck() {
    sequence.current++
    setChecking(false)
  }
  function edit(next?: Draft) {
    cancelCheck()
    setDraft(next)
    if (issue === 'private') setIssue(undefined)
  }
  async function submit(change: Draft) {
    const ticket = ++sequence.current
    setChecking(true)
    const safe = await safeToStore(change.notes.trim())
    if (ticket !== sequence.current) return
    setChecking(false)
    if (safe) write(change)
    else setIssue('private')
  }

  function load(key?: string) {
    cancelCheck()
    approve(undefined)
    setIssue(undefined)
    try {
      setRecord(key ? readMemory(localStorage, key) : { notes: '' })
    } catch {
      setRecord({ notes: '' })
      setIssue('read')
    }
  }
  useEffect(() => {
    if (!projectKey) return
    const key = memoryKey(projectKey)
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === key) load(projectKey)
    }
    // Local storage's storage event only reaches other windows. A sibling
    // workspace can also edit a shared project note in this same window.
    function sibling(event: Event) {
      if ((event as CustomEvent).detail === key) load(projectKey)
    }
    window.addEventListener('storage', sync)
    window.addEventListener('concentus:project-note', sibling)
    return () => {
      sequence.current++
      window.removeEventListener('storage', sync)
      window.removeEventListener('concentus:project-note', sibling)
    }
  }, [projectKey])

  function write(change: Draft | { last: ProjectProgress } | null) {
    if (!projectKey) return
    try {
      if (!change) {
        if (localStorage.getItem(memoryKey(projectKey)) !== clearingVersion.current) {
          load(projectKey)
          setIssue('stale')
          return
        }
        localStorage.removeItem(memoryKey(projectKey))
        setRecord({ notes: '' })
      } else setRecord(saveMemory(localStorage, projectKey, change))
      if (!change || 'notes' in change) {
        edit(undefined)
        window.dispatchEvent(new CustomEvent('concentus:project-note', { detail: memoryKey(projectKey) }))
      }
      setIssue(undefined)
      approve(undefined)
    } catch {
      setIssue('save')
    }
  }

  function progress(details: TaskStats, status: ProjectProgress['status']) {
    write({ last: { ...details, status, time: Date.now() } })
  }

  // Receipts can arrive in another render (or after a reload). A newer
  // operation in another window, or clearing memory, takes precedence.
  function progressTime() {
    try {
      const last = projectKey ? readMemory(localStorage, projectKey).last : undefined
      return last?.restoredAt ?? last?.time
    } catch {
      return undefined
    }
  }
  function reconcile(
    key: string | undefined,
    time: number | undefined,
    details: TaskStats | undefined,
    status: ProjectProgress['status'] | 'snapshot',
  ) {
    if (!key || !time) return
    try {
      const last = readMemory(localStorage, key).last
      if (!last || (last.restoredAt ?? last.time) !== time) return
      if (status === 'snapshot')
        setRecord(saveMemory(localStorage, key, { last: { ...last, restoredAt: Date.now() } }))
      else if (details)
        setRecord(saveMemory(localStorage, key, { last: { ...details, status, time: Date.now() } }))
      setIssue(undefined)
    } catch {
      setIssue('save')
    }
  }

  function consume() {
    if (!shared || !projectKey) return
    approve(undefined)
    // Another tab may have cleared or edited the note since confirmation.
    try {
      if (readMemory(localStorage, projectKey).notes === record.notes)
        return { projectKey, notes: record.notes }
    } catch {
      // Fail closed when the agreed text cannot be verified.
    }
    load(projectKey)
    throw Error(t('记忆已更改，请重新查看。', 'Project memory changed. Review it again.'))
  }

  function open(summary?: string) {
    fold(false)
    if (draft && draft.notes !== draft.previous) {
      if (summary) edit({ ...draft, incoming: summaryDraft('', summary) })
      return
    }
    if (issue === 'stale') setIssue(undefined)
    const previous = record.notes
    edit({ previous, notes: summary ? summaryDraft(previous, summary) : previous, excerpt: !!summary })
  }

  return {
    record,
    draft,
    edit,
    folded,
    fold,
    issue,
    shared,
    share: (checked: boolean) => approve(checked ? recipients : undefined),
    progress,
    progressTime,
    reconcile,
    consume,
    load,
    prepareClear() {
      if (!projectKey) return false
      cancelCheck()
      try {
        const key = memoryKey(projectKey)
        clearingVersion.current = localStorage.getItem(key)
        if (!issue && JSON.stringify(readMemory(localStorage, projectKey)) !== JSON.stringify(record)) {
          load(projectKey)
          setIssue('stale')
          return false
        }
        return true
      } catch {
        setIssue('read')
        return false
      }
    },
    clear: () => write(null),
    submit,
    checking,
    open,
  }
}

function statusText(status: ProjectProgress['status']) {
  return {
    started: t('已发起', 'Started'),
    stopped: t('未完成', 'Interrupted'),
    answered: t('已回答', 'Answered'),
    pending: t('方案未写入', 'Changes not applied'),
    applied: t('已写入', 'Applied'),
    discarded: t('已放弃', 'Discarded'),
    undone: t('已撤销', 'Undone'),
  }[status]
}

type Props = {
  memory: ReturnType<typeof useProjectMemory>
  locked: boolean
  pending: boolean
  count: number
  reuse: (settings: ProjectSettings) => void
}

export function ProjectMemory({ memory, locked, pending, count, reuse }: Props) {
  const {
    record: { notes, last },
    draft,
    issue,
    shared,
  } = memory
  const [clearing, setClearing] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const dirty = !!draft && draft.notes !== draft.previous
  const incoming = draft?.incoming
  const appended = draft && incoming ? [draft.notes, incoming].filter(Boolean).join('\n\n') : ''
  function close() {
    // Closing the dialog also cancels any in-flight save check.
    memory.edit(dirty && draft ? { ...draft, incoming: undefined } : undefined)
    memory.fold(dirty)
    setDiscarding(false)
    setClearing(false)
  }
  const title = t('项目记忆', 'Project memory')
  const share = t('本次共享项目记忆', 'Share project memory for this task')
  const changed = draft && draft.previous !== notes
  const warning = (issue || changed) && (
    <small role="alert" className="error">
      {changed || issue === 'stale'
        ? t(
            '笔记已在其他窗口更改，请复制草稿后重新打开。',
            'Notes changed in another window. Copy your draft and reopen.',
          )
        : issue === 'private'
          ? t(
              '笔记未保存。请移除疑似凭据或检查本地服务。',
              'Notes not saved. Remove suspected credentials or check the local service.',
            )
          : issue === 'read'
            ? t(
                '无法读取本地记忆。请检查存储权限或清除损坏的记忆。',
                'Cannot read memory. Check local storage or clear damaged data.',
              )
            : t(
                '项目记忆未能保存。请检查本地存储空间及权限。',
                'Could not save project memory. Check local storage space and permissions.',
              )}
    </small>
  )

  return (
    <div className="ws-memory">
      <div className="ws-row">
        <button
          className="ws-memory-toggle"
          disabled={locked}
          aria-haspopup="dialog"
          onClick={() => memory.open()}
        >
          <BookOpen />
          {title}
        </button>
        {notes && (
          <label title={count ? undefined : t('请先选择模型', 'Choose a model first')}>
            <input
              type="checkbox"
              className="ws-memory-share"
              aria-label={share}
              checked={shared}
              disabled={locked || pending || !count}
              onChange={(event) => memory.share(event.target.checked)}
            />
            {share}
          </label>
        )}
      </div>
      {shared && (
        <div className="ws-memory-preview">
          <small>
            {count === 1
              ? t(
                  '本次任务会将以下笔记发送给所选模型。',
                  'These notes will go to the selected model for this task.',
                )
              : t(
                  `本次任务会将以下笔记发送给全部 ${count} 个所选模型。`,
                  `These notes will go to all ${count} selected models for this task.`,
                )}
          </small>
          <pre>{notes}</pre>
        </div>
      )}
      {!draft && warning}
      {draft && !memory.folded && (
        <Modal title={title} close={close}>
          <div className="ws-memory-editor">
            {discarding ? (
              <>
                <p>
                  {t(
                    '放弃未保存的项目笔记？此操作无法撤销。',
                    'Discard unsaved project notes? This cannot be undone.',
                  )}
                </p>
                <div className="actions">
                  <button className="outline" onClick={() => setDiscarding(false)}>
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    className="danger ws-memory-discard"
                    onClick={() => {
                      memory.edit(undefined)
                      setDiscarding(false)
                    }}
                  >
                    {t('确认放弃', 'Confirm discard')}
                  </button>
                </div>
              </>
            ) : incoming !== undefined ? (
              <>
                <p>
                  {t(
                    '项目笔记已有未保存的修改。选择如何加入摘录，取消会保留原稿。',
                    'You have unsaved project notes. Choose how to use this excerpt or cancel to keep your draft.',
                  )}
                </p>
                <div className="ws-memory-preview">
                  <strong>{t('当前草稿', 'Current draft')}</strong>
                  <pre>{draft.notes}</pre>
                  <strong>{t('新增摘录', 'Incoming excerpt')}</strong>
                  <pre>{incoming || t('未找到可加入的摘录。', 'No usable excerpt found.')}</pre>
                </div>
                {appended.length > maxProjectNotes && (
                  <small role="alert">
                    {t('剩余空间不足，请先缩短草稿。', 'Shorten your draft to make room for this excerpt.')}
                  </small>
                )}
                <div className="actions">
                  <button className="outline" onClick={() => memory.edit({ ...draft, incoming: undefined })}>
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    className="outline ws-memory-replace"
                    disabled={!incoming}
                    onClick={() =>
                      memory.edit({ ...draft, notes: incoming, excerpt: true, incoming: undefined })
                    }
                  >
                    {t('替换草稿', 'Replace draft')}
                  </button>
                  <button
                    className="primary ws-memory-append"
                    disabled={!incoming || appended.length > maxProjectNotes}
                    onClick={() =>
                      memory.edit({ ...draft, notes: appended, excerpt: true, incoming: undefined })
                    }
                  >
                    {t('追加到草稿', 'Append to draft')}
                  </button>
                </div>
              </>
            ) : clearing ? (
              <>
                <p>
                  {t(
                    '清除此项目的笔记和上次进度？项目文件不会改变。',
                    'Clear notes and progress for this project? Project files will stay intact.',
                  )}
                </p>
                {warning}
                <div className="actions">
                  <button className="outline" onClick={() => setClearing(false)}>
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    className="outline danger ws-memory-confirm"
                    disabled={!!changed || issue === 'stale'}
                    onClick={() => {
                      memory.clear()
                      setClearing(false)
                    }}
                  >
                    {t('确认清除', 'Confirm clear')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>
                  {t(
                    '仅保存在本机。发送任务前勾选共享，才会将笔记发给所选模型。请勿保存密钥或其他敏感内容。',
                    'Stored locally. Notes go to selected models only when you opt in for that task. Keep secrets out of notes.',
                  )}
                </p>
                {last && (
                  <div className="ws-memory-last">
                    <strong>
                      {t('上次任务', 'Last task')} · {statusText(last.status)}
                      {last.restoredAt && t(' · 此后恢复过快照', ' · Snapshot restored since then')}
                    </strong>
                    <small>
                      {new Date(last.time).toLocaleString(locale(), {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}{' '}
                      ·{' '}
                      {t(
                        `${last.files} 个文件 · ${last.models} 个模型`,
                        `Files ${last.files} · Models ${last.models}`,
                      )}
                    </small>
                    <div className="ws-row">
                      <small>
                        {last.speed === 'fast'
                          ? t('极速', 'Fast')
                          : last.speed === 'deep'
                            ? t('深度', 'Deep')
                            : t('均衡', 'Balanced')}{' '}
                        · {last.mode === 'read' ? t('只读', 'Read only') : t('修改前确认', 'Review edits')}
                      </small>
                      {!pending && draft.notes === notes && (
                        <button
                          className="text"
                          onClick={() => {
                            reuse(last)
                            close()
                          }}
                        >
                          {t('沿用执行设置', 'Reuse settings')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <label htmlFor="project-notes">{t('项目笔记', 'Project notes')}</label>
                {draft.excerpt && (
                  <small role="status">
                    {draft.notes === draft.previous
                      ? t(
                          '未能加入摘要，请检查内容和剩余字数。',
                          'Could not add the excerpt. Check the text and space left.',
                        )
                      : t(
                          '已加入部分回复，请在保存前核对。',
                          'A reply excerpt was added. Check it before saving.',
                        )}
                  </small>
                )}
                <textarea
                  id="project-notes"
                  value={draft.notes}
                  maxLength={maxProjectNotes}
                  spellCheck={false}
                  placeholder={t(
                    '记录项目约定、当前进度或下一步计划…',
                    'Record conventions, progress or next steps…',
                  )}
                  onChange={(event) => memory.edit({ ...draft, notes: event.target.value })}
                />
                <small className="ws-memory-count">
                  {draft.notes.length} / {maxProjectNotes}
                </small>
                {warning}
                <div className="actions">
                  {(notes || last || issue) && (
                    <button
                      className="left danger ws-memory-clear"
                      onClick={() => {
                        if (memory.prepareClear()) setClearing(true)
                      }}
                      disabled={!!changed || issue === 'stale'}
                    >
                      {t('清除记忆', 'Clear memory')}
                    </button>
                  )}
                  {draft.notes !== draft.previous && (
                    <button
                      className="outline ws-memory-fold"
                      disabled={memory.checking}
                      onClick={() => memory.fold(true)}
                    >
                      {t('稍后继续', 'Continue later')}
                    </button>
                  )}
                  <button
                    className="outline ws-memory-cancel"
                    disabled={memory.checking}
                    onClick={() => (dirty ? setDiscarding(true) : close())}
                  >
                    {draft.notes !== draft.previous ? t('放弃修改', 'Discard changes') : t('取消', 'Cancel')}
                  </button>
                  <button
                    className="primary ws-memory-save"
                    disabled={memory.checking || changed || !validNotes(draft.notes) || !draft.notes.trim()}
                    onClick={() => void memory.submit(draft)}
                  >
                    {t('保存记忆', 'Save memory')}
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
