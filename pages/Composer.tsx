import { useRef, useState } from 'react'
import { ArrowUp, ChevronLeft, Columns2, MessagesSquare, Network, Paperclip, Star, Check } from 'lucide-react'
import { HarmonyWave } from '../src/HarmonyWave'
import { sites, type Spec, type Mode, type SiteId } from './engine.mjs'
import { icons, problem, type Words } from './model'

const modes = { single: Star, compare: Columns2, team: MessagesSquare, relay: Network }
export type Draft = Omit<Spec, 'lang'>
export function blank(): Draft {
  return { mode: 'compare', ids: ['deepseekWeb', 'moonshotWeb'], prompt: '', limit: 4096 }
}
export function Composer({
  words,
  draft,
  set,
  begin,
}: {
  words: Words
  draft: Draft
  set: (next: Draft) => void
  begin: () => void
}) {
  const { mode, ids, prompt } = draft
  const { t, name } = words
  const file = useRef<HTMLInputElement>(null)
  const [loading, load] = useState(false)
  const [fileError, notify] = useState('')
  const warning =
    prompt.length > 12000
      ? {
          block: true,
          message: t('请将任务缩短到 12,000 字以内。', 'Shorten the task to 12,000 characters.'),
        }
      : problem(prompt, words)
  const enough = mode === 'single' ? ids.length === 1 : ids.length > 1
  const enabled = !!prompt.trim() && !warning.block && enough && !loading
  function choose(next: Mode) {
    const list = next === 'single' ? ids.slice(0, 1) : ids
    if (next !== 'single' && mode === 'single' && list.length === 1) {
      const extra = list[0] === 'moonshotWeb' ? 'deepseekWeb' : 'moonshotWeb'
      set({ ...draft, mode: next, ids: [...list, extra] })
    } else set({ ...draft, mode: next, ids: list })
  }
  function toggle(id: SiteId) {
    set({
      ...draft,
      ids: mode === 'single' ? [id] : ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    })
  }
  function earlier(n: number) {
    const copy = [...ids]
    ;[copy[n], copy[n - 1]] = [ids[n - 1], ids[n]]
    set({ ...draft, ids: copy })
  }
  async function attach(item?: File) {
    if (!item) return
    load(true)
    notify('')
    try {
      if (item.size > 48000 || !/\.(md|txt|csv|json)$/i.test(item.name)) throw Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await item.arrayBuffer())
      const next = prompt + (prompt ? '\n\n' : '') + text
      if (!text.trim() || text.includes('\0') || next.length > 12000) throw Error()
      set({ ...draft, prompt: next })
    } catch {
      notify(
        t(
          '请选择 UTF-8 文本文件，合计不超过 12,000 字。',
          'Choose a UTF-8 text file. The combined limit is 12,000 characters.',
        ),
      )
    } finally {
      load(false)
    }
  }
  const hints = {
    single: t(
      '选择一家网站，复制任务后前往官网发送。',
      'Pick a site, copy the task, then send it on the official site.',
    ),
    compare: t(
      '在各家官网发送同一个问题，贴回回答后并排对比。',
      'Send the same question to each site, then paste the answers side by side.',
    ),
    team: t(
      '第一家主持和汇总。全员先独立作答，再交叉讨论一轮。',
      'The first site leads and summarizes. Each site answers independently, then reviews the others.',
    ),
    relay: t(
      '接近每棒预算且任务未完成时，保留交接标记，下一家按序续写。',
      'Keep the handoff marker when work remains near the suggested budget. The next site picks up there.',
    ),
  }
  const action = {
    single: t('开始任务', 'Start task'),
    compare: t('开始对比', 'Compare answers'),
    team: t('开始讨论', 'Start discussion'),
    relay: t('开始接力', 'Start relay'),
  }
  return (
    <section className="compose">
      <div className="intro">
        <HarmonyWave />
        <h1>{t('今天想完成什么？', 'What would you like to do today?')}</h1>
      </div>
      <div className="modes" role="group" aria-label={t('执行模式', 'Run mode')}>
        {(Object.keys(modes) as Mode[]).map((key) => {
          const Icon = modes[key]
          return (
            <button
              key={key}
              data-mode={key}
              aria-pressed={mode === key}
              disabled={loading}
              onClick={() => choose(key)}
            >
              <Icon />
              {words.mode[key]}
            </button>
          )
        })}
      </div>
      <div className="box">
        <textarea
          aria-label={t('输入任务', 'Task')}
          id="prompt"
          value={prompt}
          spellCheck={false}
          autoComplete="off"
          readOnly={loading}
          placeholder={t('输入任务，或添加文本文件…', 'Enter a task or attach a text file…')}
          onChange={(e) => {
            notify('')
            set({ ...draft, prompt: e.target.value })
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && enabled) {
              e.preventDefault()
              begin()
            }
          }}
        />
        <div className="toolbar">
          <input
            ref={file}
            hidden
            type="file"
            accept=".txt,.md,.csv,.json"
            onChange={(e) => {
              void attach(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <button
            className="attach"
            disabled={loading}
            onClick={() => file.current?.click()}
            title="TXT · Markdown · CSV · JSON"
            aria-label={t('添加文本文件', 'Attach text file')}
          >
            <Paperclip />
            <span>{t('添加文本', 'Attach text')}</span>
          </button>
          <small>{prompt.length} / 12000</small>
          <button id="start" className="primary" disabled={!enabled} onClick={begin}>
            {action[mode]}
            <ArrowUp />
          </button>
        </div>
      </div>
      {(fileError || warning.message) && (
        <p className="warning" role="alert">
          {fileError || warning.message}
        </p>
      )}
      <div className="models" role="group" aria-label={t('参与网站', 'Participating sites')}>
        <strong>{t('参与模型', 'Models')}</strong>
        {[...ids, ...sites.map((s) => s.id).filter((id) => !ids.includes(id))].map((id) => {
          const n = ids.indexOf(id)
          const ordered = mode === 'relay' || mode === 'team'
          const move = t('将' + name(id) + '前移一位', 'Move ' + name(id) + ' earlier')
          return (
            <div className="site" key={id}>
              <button data-site={id} disabled={loading} aria-pressed={n >= 0} onClick={() => toggle(id)}>
                {ordered && n >= 0 && <b>{n + 1}</b>}
                <img src={icons[id]} alt="" />
                {name(id)}
                {n >= 0 && !ordered && <Check />}
              </button>
              {n > 0 && ordered && (
                <button
                  data-earlier={id}
                  disabled={loading}
                  title={move}
                  aria-label={move}
                  onClick={() => earlier(n)}
                >
                  <ChevronLeft />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <p className="hint">
        {!enough ? t('请至少选择两家网站。', 'Select at least two sites.') : hints[mode]}
      </p>
      {mode === 'relay' && (
        <label className="budget">
          {t('每棒建议预算', 'Suggested per step')}{' '}
          <select
            value={draft.limit}
            disabled={loading}
            onChange={(e) => set({ ...draft, limit: Number(e.target.value) })}
          >
            {[1024, 2048, 4096, 8192, 16384, 32768].map((n) => (
              <option key={n} value={n}>
                {n} tokens
              </option>
            ))}
          </select>
        </label>
      )}
    </section>
  )
}
