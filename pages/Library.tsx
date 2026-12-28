import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, ChevronRight, LockKeyhole, Save, Trash2, X } from 'lucide-react'
import {
  libraryKey,
  readLibrary,
  resetLibrary,
  unlockLibrary,
  type Entry,
  type LocalLibrary,
  type SavedSetup,
} from './storage.mjs'
import type { Job, Words } from './model'
import './library.css'

type Props = {
  words: Words
  draft: SavedSetup
  hasPending?: boolean
  current?: Job
  jobs: Job[]
  apply: (value: SavedSetup) => boolean
}

export function Library({ words, draft, hasPending, current, jobs, apply }: Props) {
  const { t } = words
  const dialog = useRef<HTMLDialogElement>(null)
  const vault = useRef<LocalLibrary | null>(null)
  const revision = useRef(0)
  const [visible, show] = useState(false)
  const [snapshot, expect] = useState<string | null>()
  const [tab, select] = useState<Entry['kind']>('preset')
  const [items, list] = useState<readonly Entry[]>([])
  const [auto, enable] = useState(false)
  const completed = useRef(new Set<number>())
  const [error, fail] = useState('')
  const [notice, tell] = useState('')
  const [busy, wait] = useState(false)
  const session = vault.current
  const presets = tab === 'preset'
  const records = items.filter((item) => item.kind === tab)
  const title = t('组合与历史', 'Presets & history')
  const source = current ?? draft
  const label = (id: string) =>
    id.startsWith('api:') ? id.slice(21) : words.name(id as 'deepseekWeb' | 'doubaoWeb' | 'moonshotWeb')
  const models = (setup: SavedSetup) => setup.ids.map(label).join(setup.mode === 'relay' ? ' → ' : ' · ')
  const errors: Record<string, string> = {
    storage: t(
      '无法访问加密存储，请检查浏览器权限后重试。',
      'Check browser storage permissions and try again.',
    ),
    password: t('口令至少需要 12 个字符。', 'Use at least 12 characters.'),
    confirm: t('两次输入的口令不一致。', 'The passphrases do not match.'),
    unlock: t(
      '口令错误或记录损坏。已保留原数据。',
      'Incorrect passphrase or unreadable records. Your data is unchanged.',
    ),
    private: t(
      '含疑似密钥、本机路径、私有地址或不支持的模型标识，未保存。',
      'Not saved. Check for keys, local paths, private addresses or unsupported model IDs.',
    ),
    invalid: t('请检查所选模型、预算和任务是否完整。', 'Check the selected models, budgets and task.'),
    quota: t(
      '浏览器存储空间不足，未保存。请腾出空间后重试。',
      'Browser storage is full. Free some space and try again.',
    ),
    size: t(
      '本地库最多 100 项、共 2 MiB。请缩短文本或清理旧记录。',
      'The library holds up to 100 items and 2 MiB. Shorten the text or remove older entries.',
    ),
    stale: t('其他标签页改动了记录，请重新解锁。', 'Records changed in another tab. Unlock again.'),
    missing: t('部分模型未连接，请先连接对应的服务。', 'Connect the missing model providers first.'),
  }
  function refresh() {
    try {
      expect(readLibrary())
    } catch {
      expect(undefined)
      fail('storage')
    }
  }
  function lock() {
    revision.current++
    vault.current?.lock()
    vault.current = null
    enable(false)
    list([])
    tell('')
    fail('')
    expect(undefined)
    wait(false)
  }
  function handle(reason: unknown) {
    const code = reason instanceof Error ? reason.message : 'storage'
    if (code === 'stale') {
      lock()
      refresh()
    }
    tell('')
    fail(Object.hasOwn(errors, code) ? code : 'storage')
  }
  async function perform(action: () => Promise<void>, message = '') {
    const ticket = revision.current
    wait(true)
    fail('')
    tell('')
    try {
      await action()
      if (ticket === revision.current) {
        list(vault.current?.entries ?? [])
        tell(message)
      }
    } catch (reason) {
      if (ticket === revision.current) handle(reason)
    } finally {
      if (ticket === revision.current) wait(false)
    }
  }
  useEffect(() => {
    function onChange(event: StorageEvent) {
      if (event.key !== null && event.key !== libraryKey) return
      if (!vault.current && !dialog.current?.open) return
      lock()
      refresh()
      fail('stale')
    }
    function leave() {
      lock()
      dialog.current?.close()
    }
    window.addEventListener('storage', onChange)
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('storage', onChange)
      window.removeEventListener('pagehide', leave)
      vault.current?.lock()
      revision.current++
    }
  }, [])
  useEffect(() => {
    if (visible && !dialog.current?.open) dialog.current?.showModal()
  }, [visible])
  useEffect(() => {
    if (!auto || !session) return
    for (const job of jobs) {
      if (job.status !== 'done' || completed.current.has(job.id)) continue
      completed.current.add(job.id)
      void session.saveTask(job).then(
        () => {
          if (session === vault.current) list(session.entries)
        },
        (reason) => {
          if (session === vault.current) handle(reason)
        },
      )
    }
  }, [auto, jobs, session])

  function enter() {
    if (!session) refresh()
    select(current?.status === 'done' ? 'history' : 'preset')
    tell('')
    show(true)
  }
  function unlock(form: HTMLFormElement) {
    if (snapshot === undefined) return
    const input = new FormData(form)
    const password = String(input.get('passphrase'))
    if (snapshot === null && password !== input.get('repeat')) {
      fail('confirm')
      return
    }
    form.reset()
    void perform(async () => {
      const ticket = revision.current
      const opened = await unlockLibrary(password, snapshot)
      if (ticket !== revision.current) {
        opened.lock()
        return
      }
      vault.current = opened
      expect(undefined)
    })
  }
  function reuse(entry: Entry) {
    if (
      entry.kind === 'history' &&
      (hasPending || (draft.prompt && draft.prompt !== entry.setup.prompt)) &&
      !confirm(
        t(
          '用历史记录替换未发送的草稿、留言和追问？',
          'Replace unsent drafts, notes and follow-ups with this saved task?',
        ),
      )
    )
      return
    if (!apply({ ...entry.setup, ids: [...entry.setup.ids] })) {
      fail('missing')
      return
    }
    dialog.current?.close()
  }
  const storeLabel = t('保存', 'Save')
  const del = t('删除', 'Delete')
  const lockLabel = t('锁定', 'Lock')
  const unlockLabel = snapshot === null ? t('创建本地库', 'Create library') : t('解锁', 'Unlock')
  const confirmDelete = t('删除这条本地记录？', 'Delete this saved entry?')
  return (
    <>
      <button type="button" className="lib-open" onClick={enter} aria-haspopup="dialog">
        <Bookmark />
        {title}
        {error ? (
          <small role="status" title={errors[error]}>
            !
          </small>
        ) : auto ? (
          <small>{t('自动', 'Auto')}</small>
        ) : null}
      </button>
      {visible &&
        createPortal(
          <dialog
            ref={dialog}
            className="lib-dialog"
            aria-labelledby="lib-title"
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.stopPropagation()
            }}
            onClose={() => {
              show(false)
              tell('')
            }}
            onCancel={(e) => {
              if (busy) e.preventDefault()
            }}
          >
            <div className="job-bar">
              <h2 id="lib-title">{title}</h2>
              {session && (
                <button
                  type="button"
                  className="lib-lock"
                  disabled={busy}
                  onClick={() => {
                    lock()
                    refresh()
                  }}
                >
                  <LockKeyhole />
                  {lockLabel}
                </button>
              )}
              <button
                type="button"
                className="icon"
                aria-label={t('关闭', 'Close')}
                disabled={busy}
                onClick={() => dialog.current?.close()}
              >
                <X />
              </button>
            </div>
            {error ? (
              <p className="lib-error" role="alert">
                {errors[error]}
              </p>
            ) : notice ? (
              <p className="lib-notice" role="status">
                {notice}
              </p>
            ) : null}
            {!session ? (
              <>
                {snapshot === undefined ? (
                  <button
                    type="button"
                    className="light"
                    onClick={() => {
                      fail('')
                      refresh()
                    }}
                  >
                    {t('重试', 'Retry')}
                  </button>
                ) : (
                  <form
                    className="lib-access"
                    autoComplete="off"
                    key={String(snapshot === null)}
                    onSubmit={(e) => {
                      e.preventDefault()
                      unlock(e.currentTarget)
                    }}
                  >
                    <p>
                      {snapshot === null
                        ? t(
                            '只在此浏览器加密保存。请设置独立口令，遗忘后无法找回。',
                            'Saved only in this browser. Choose a separate passphrase. It cannot be recovered.',
                          )
                        : t('输入口令，解锁此浏览器中的记录。', 'Enter the passphrase for this browser.')}
                    </p>
                    <label>
                      {t('本地口令', 'Local passphrase')}
                      <input
                        type="password"
                        name="passphrase"
                        autoComplete="new-password"
                        required
                        minLength={12}
                        maxLength={512}
                        placeholder={t('至少 12 个字符', 'At least 12 characters')}
                      />
                    </label>
                    {snapshot === null && (
                      <label>
                        {t('再次输入', 'Repeat passphrase')}
                        <input
                          type="password"
                          name="repeat"
                          autoComplete="new-password"
                          required
                          minLength={12}
                          maxLength={512}
                        />
                      </label>
                    )}
                    <div className="lib-line">
                      {snapshot !== null && (
                        <button
                          className="lib-reset"
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (
                              confirm(
                                t(
                                  '清除此浏览器中所有加密组合与历史？此操作无法撤回。',
                                  'Erase all encrypted presets and history in this browser? This cannot be undone.',
                                ),
                              )
                            )
                              void perform(async () => {
                                await resetLibrary(snapshot)
                                expect(null)
                              })
                          }}
                        >
                          {t('清空本地库', 'Erase library')}
                        </button>
                      )}
                      <button type="submit" className="primary" disabled={busy}>
                        {busy ? t('处理中…', 'Working…') : unlockLabel}
                      </button>
                    </div>
                    <small>
                      {t(
                        '同一域名的页面共享浏览器存储。请在可信设备使用，用完后锁定。',
                        'Pages on this origin share storage. Use a trusted device and lock when done.',
                      )}
                    </small>
                  </form>
                )}
              </>
            ) : (
              <>
                <div className="lib-tabs">
                  {(['preset', 'history'] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      disabled={busy}
                      aria-pressed={tab === kind}
                      onClick={() => {
                        select(kind)
                        fail('')
                        tell('')
                      }}
                    >
                      {kind === 'preset' ? t('常用组合', 'Presets') : t('历史记录', 'History')}
                      <small>{items.filter((e) => e.kind === kind).length}</small>
                    </button>
                  ))}
                </div>
                {presets ? (
                  <form
                    className="lib-save"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const form = e.currentTarget
                      const name = String(new FormData(form).get('name')).trim()
                      if (
                        items.some((item) => item.kind === 'preset' && item.name === name) &&
                        !confirm(t('替换同名组合？', 'Replace this preset?'))
                      )
                        return
                      void perform(
                        async () => {
                          await session.savePreset(name, source)
                          form.reset()
                        },
                        t('已保存组合，不含任务正文。', 'Saved the setup without any task text.'),
                      )
                    }}
                  >
                    <p>
                      {words.mode[source.mode]} · {models(source)}
                    </p>
                    <div className="lib-line">
                      <input
                        name="name"
                        required
                        maxLength={60}
                        autoComplete="off"
                        aria-label={t('组合名称', 'Preset name')}
                        placeholder={t('给组合起名', 'Preset name')}
                      />
                      <button className="primary" type="submit" disabled={busy}>
                        {storeLabel}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="lib-save">
                    <button
                      type="button"
                      className="light"
                      disabled={busy || current?.status !== 'done'}
                      onClick={() =>
                        void perform(
                          () => session.saveTask(current),
                          t('已保存问题和回复。', 'Saved the prompt and replies.'),
                        )
                      }
                    >
                      <Save />
                      {t('保存当前结果', 'Save current result')}
                    </button>
                    <label className="lib-auto">
                      <input
                        type="checkbox"
                        checked={auto}
                        onChange={(e) => {
                          completed.current = new Set(
                            jobs.filter((j) => j.status === 'done').map((j) => j.id),
                          )
                          enable(e.target.checked)
                          fail('')
                        }}
                      />
                      {t('本次解锁期间自动保存新完成的任务', 'Auto-save newly completed tasks until locked')}
                    </label>
                  </div>
                )}
                {!records.length && (
                  <p className="lib-empty">
                    {presets
                      ? t('还没有保存的组合。', 'No saved presets yet.')
                      : t('完成任务后可在这里保存结果。', 'Save a task here once it finishes.')}
                  </p>
                )}
                {records.map((entry) => (
                  <div className="lib-row" key={entry.id}>
                    <div className="lib-line">
                      <strong>
                        {entry.kind === 'preset' ? entry.name : entry.setup.prompt?.slice(0, 96)}
                      </strong>
                      <button type="button" className="lib-apply" onClick={() => reuse(entry)}>
                        {entry.kind === 'preset' ? t('选用', 'Apply') : t('填入草稿', 'Use as draft')}
                      </button>
                      <button
                        type="button"
                        className="icon danger"
                        aria-label={del}
                        disabled={busy}
                        title={del}
                        onClick={() => {
                          if (confirm(confirmDelete)) void perform(() => session.remove(entry.id))
                        }}
                      >
                        <Trash2 />
                      </button>
                    </div>
                    <small>
                      {new Date(entry.time).toLocaleDateString()} · {words.mode[entry.setup.mode]} ·{' '}
                      {models(entry.setup)}
                    </small>
                    {entry.kind === 'history' && (
                      <details>
                        <summary>
                          <ChevronRight />
                          {t('查看结果', 'View result')}
                        </summary>
                        <pre>{entry.setup.prompt}</pre>
                        {entry.turns.map((turn, i) => (
                          <section key={i}>
                            <b>{label(turn.id)}</b>
                            <pre>{turn.reply}</pre>
                          </section>
                        ))}
                        {entry.final && !entry.turns.some((turn) => turn.reply === entry.final) && (
                          <section>
                            <b>{t('最终结果', 'Final result')}</b>
                            <pre>{entry.final}</pre>
                          </section>
                        )}
                      </details>
                    )}
                  </div>
                ))}
                {!!records.length && (
                  <button
                    className="lib-reset"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          presets
                            ? t('删除所有已保存的组合？', 'Delete all presets?')
                            : t('删除所有已保存的历史记录？', 'Delete all saved history?'),
                        )
                      )
                        void perform(() => session.clear(tab))
                    }}
                  >
                    {presets ? t('清空组合', 'Clear presets') : t('清空历史', 'Clear history')}
                  </button>
                )}
              </>
            )}
          </dialog>,
          document.body,
        )}
    </>
  )
}
