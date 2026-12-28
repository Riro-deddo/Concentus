import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Quote as QuoteIcon,
  RotateCcw,
  ChevronLeft,
  Columns2,
  MessagesSquare,
  Network,
  Paperclip,
  Star,
  Check,
  Zap,
  Cable,
  WandSparkles,
  SlidersHorizontal,
  MessageSquare,
  X,
} from 'lucide-react'
import { blank, fullPrompt, participants, type Draft, type Quote } from './draft'
import { HarmonyWave } from '../src/HarmonyWave'
import { selectionLimit, type Route } from './Directory'
import { planTask, budgetError, sites, type Mode, type Plan, type Lang } from './engine.mjs'
import { apiId, icons, problem, type Words } from './model'

const modes = { auto: WandSparkles, single: Star, compare: Columns2, team: MessagesSquare, relay: Network }
export function Composer({
  words,
  draft,
  set,
  begin,
  quote,
  changeQuote,
  cancelReply,
  lang,
  connect,
  login,
  reconnecting,
  connectionAlert,
  routes,
  opening,
  note,
}: {
  words: Words
  draft: Draft
  set: (next: Draft) => void
  begin: (prompt: string) => void
  quote?: Quote
  changeQuote: (text: string) => void
  cancelReply: () => void
  lang: Lang
  routes: Map<string, Route>
  connect: () => void
  login: () => void
  reconnecting: boolean
  connectionAlert: boolean
  opening: string
  note: (text: string) => void
}) {
  const { mode, ids, prompt } = draft
  const { t, name } = words
  const message = fullPrompt(prompt, quote, words)
  const defaults = blank()
  const customized =
    mode !== defaults.mode ||
    draft.limit !== defaults.limit ||
    draft.maxCalls !== undefined ||
    draft.maxTokens !== undefined ||
    ids.length !== defaults.ids.length ||
    ids.some((id, i) => id !== defaults.ids[i])
  const file = useRef<HTMLInputElement>(null)
  const [loading, load] = useState(false)
  const [fileError, notify] = useState('')
  const [showSites, expandSites] = useState(false)
  useEffect(() => {
    if (ids.length && ids.every(apiId)) expandSites(false)
  }, [ids])
  const manual = showSites || ids.some((id) => !apiId(id))
  function toggleManual() {
    expandSites(!manual)
    if (manual) {
      const next = participants(draft, ids.filter(apiId))
      if (next.ids.length < 2 && next.mode !== 'single') next.mode = 'auto'
      set(next)
    } else if (!ids.length) {
      set({
        ...draft,
        mode: mode === 'auto' ? 'compare' : mode,
        ids: mode === 'single' ? ['deepseekWeb'] : ['deepseekWeb', 'moonshotWeb'],
      })
    }
  }
  const autoExpand = useRef(!!quote && quote.text.length > 10000)
  const warning =
    message.length > 12000
      ? {
          block: true,
          message: t('请将任务缩短到 12,000 字以内。', 'Shorten the task to 12,000 characters.'),
        }
      : problem(message, words)
  const approve = useRef<HTMLDialogElement>(null)
  let plan: Plan | undefined
  let error = ''
  try {
    const spec = { ...draft, prompt: message, lang }
    plan = planTask(spec)
    error = budgetError(spec, plan)
  } catch {
    error = t('请检查模式和参与模型。', 'Check the mode and participants.')
  }
  if (!ids.length || (mode !== 'single' && mode !== 'auto' && ids.length < 2))
    error = ids.length
      ? t('再选一个模型即可开始。', 'Select one more model to start.')
      : t('请选择模型。', 'Select a model to start.')
  if (quote && !quote.text.trim())
    error = t('请在引用中保留需要追问的内容。', 'Keep the excerpt you want to ask about.')
  if (ids.some((id) => apiId(id) && !routes.has(id)))
    error = t('模型不可用，请重新连接或移除。', 'Reconnect or remove unavailable models.')
  if (opening.length > 12000 || problem(opening, words).block)
    error = t('请检查预算与留言中的内容。', 'Review the board note.')
  const cap = plan?.apiCalls
    ? plan.apiCalls *
      Math.min(draft.limit, Math.floor((draft.maxTokens ?? plan.apiCalls * draft.limit) / plan.apiCalls))
    : 0
  const enabled = !!prompt.trim() && !warning.block && !error && !loading
  function start() {
    if (!enabled) return
    if (plan?.apiCalls) approve.current?.showModal()
    else begin(message)
  }
  function choose(next: Mode) {
    if (next === mode) return
    let list = ids
    if (next === 'single') list = ids.slice(0, 1)
    else if (mode === 'single' && next !== 'auto' && ids.length === 1 && !apiId(ids[0]))
      list = [...ids, ids[0] === 'moonshotWeb' ? 'deepseekWeb' : 'moonshotWeb']
    set({ ...draft, mode: next, ids: list, lead: undefined, reviewer: undefined })
  }
  function change(list: string[]) {
    set(participants(draft, list))
  }
  function toggle(id: string) {
    change(
      mode === 'single' && !apiId(id) ? [id] : ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    )
  }
  function earlier(n: number) {
    const copy = [...ids]
    ;[copy[n], copy[n - 1]] = [ids[n - 1], ids[n]]
    change(copy)
  }
  async function attach(item?: File) {
    if (!item) return
    load(true)
    notify('')
    try {
      if (item.size > 48000 || !/\.(md|txt|csv|json)$/i.test(item.name)) throw Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await item.arrayBuffer())
      const next = prompt + (prompt ? '\n\n' : '') + text
      if (!text.trim() || text.includes('\0') || fullPrompt(next, quote, words).length > 12000) throw Error()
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
  const automated = ids.every(apiId)
  const mixed = !automated && ids.some(apiId)
  const automatic = (plan?.apiCalls ?? 0) > 0
  const hints = {
    auto: t('根据任务难度选择模型。', 'Choose models for the task.'),

    single: automated
      ? t('由所选模型直接回答。', 'The selected model answers directly.')
      : t(
          '选择一家网站，复制任务后前往官网发送。',
          'Pick a site, copy the task, then send it on the official site.',
        ),
    compare: automated
      ? t('各自独立回答，完成后并排对比。', 'Models work independently and return answers side by side.')
      : t(
          '在各家官网发送同一个问题，贴回回答后并排对比。',
          'Send the same question to each site, then paste the answers side by side.',
        ),
    team: t(
      '先独立作答，再交叉讨论，最后由检验模型汇总。',
      'Independent answers, one peer review round, then a final synthesis.',
    ),
    relay: automated
      ? t(
          '接近每步输出上限时，由下一位接手未完成的内容。',
          'Hand off unfinished work near the per-step output limit.',
        )
      : t(
          '接近每棒预算且任务未完成时，保留交接标记，下一家按序续写。',
          'Keep the handoff marker when work remains near the suggested budget. The next site picks up there.',
        ),
  }
  const action = {
    auto: automatic ? t('自动运行', 'Run automatically') : t('开始任务', 'Start task'),
    single: t('开始任务', 'Start task'),
    compare: t('开始对比', 'Compare answers'),
    team: t('开始讨论', 'Start discussion'),
    relay: t('开始接力', 'Start relay'),
  }
  return (
    <section className="compose">
      {quote ? (
        <div className="follow-heading">
          <h1>{t('继续追问', 'Follow up')}</h1>
          <button className="cancel-follow" onClick={cancelReply}>
            <X />
            {t('返回原草稿', 'Back to draft')}
          </button>
        </div>
      ) : (
        <div className="intro">
          <HarmonyWave />
          <h1>{t('今天想完成什么？', 'What would you like to do today?')}</h1>
        </div>
      )}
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
      {quote && (
        <details className="quote" open={autoExpand.current || undefined}>
          <summary>
            <QuoteIcon />
            <b>
              {t('引用', 'From')} · {quote.label}
            </b>
            <span>{quote.text.slice(0, 150)}</span>
            <small>{t('编辑引用', 'Edit quote')}</small>
          </summary>
          <textarea
            aria-label={t('引用的回答', 'Quoted reply')}
            spellCheck={false}
            autoComplete="off"
            value={quote.text}
            onChange={(e) => changeQuote(e.target.value)}
          />
          <small>
            {t('仅将这段引用与新问题一起发送。', 'Only this excerpt will accompany your new question.')}
          </small>
        </details>
      )}
      <div className="box">
        <textarea
          aria-label={t('输入任务', 'Task')}
          id="prompt"
          value={prompt}
          spellCheck={false}
          autoComplete="off"
          readOnly={loading}
          placeholder={
            quote
              ? t('想继续问什么？', 'What would you like to ask about this reply?')
              : t('输入任务，或添加文本文件…', 'Enter a task or attach a text file…')
          }
          onChange={(e) => {
            notify('')
            set({ ...draft, prompt: e.target.value })
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && enabled) {
              e.preventDefault()
              start()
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
          <small>{message.length} / 12000</small>
          {!ids.length && !routes.size && !manual ? (
            <button className="primary quick-login" onClick={login} disabled={reconnecting || loading}>
              {reconnecting ? t('正在重连…', 'Reconnecting…') : t('登录 OpenRouter', 'Connect OpenRouter')}
            </button>
          ) : (
            <button id="start" className="primary" disabled={!enabled} onClick={start}>
              {quote ? t('发送追问', 'Ask') : action[mode]}
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
      {(fileError || warning.message) && (
        <p className="warning" role="alert">
          {fileError || warning.message}
        </p>
      )}
      <div className="models" role="group" aria-label={t('参与模型', 'Models')}>
        <button className="light pick-model" disabled={loading || reconnecting} onClick={connect}>
          <Cable />
          {routes.size ? t('选择模型', 'Select models') : t('连接模型', 'Connect models')}
        </button>
        <button
          type="button"
          className="manual-toggle"
          aria-pressed={manual}
          disabled={loading}
          onClick={toggleManual}
        >
          {t('手动使用官网', 'Use websites manually')}
        </button>
        {[...ids, ...(manual ? sites.map((s) => s.id).filter((id) => !ids.includes(id)) : [])].map((id) => {
          const n = ids.indexOf(id)
          const ordered = mode === 'relay' || mode === 'auto' || mode === 'team'
          const move = t('将' + name(id) + '前移一位', 'Move ' + name(id) + ' earlier')
          const api = apiId(id)
          const route = routes.get(id)
          return (
            <div className="site" key={id}>
              <button
                data-site={id}
                disabled={loading || (n < 0 && ids.length >= selectionLimit)}
                aria-pressed={n >= 0}
                onClick={() => toggle(id)}
                title={
                  api
                    ? name(id) +
                      ' · ' +
                      (route ? new URL(route.conn.baseURL).host : t('已断开', 'Disconnected'))
                    : t('官网手动回填', 'Manual web reply')
                }
              >
                {ordered && n >= 0 && <b>{n + 1}</b>}
                {api ? <Zap /> : <img src={icons[id]} alt="" />}
                <span>{name(id)}</span>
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
      {connectionAlert && (
        <button className="connection-alert" onClick={connect}>
          {t('部分连接需要处理，查看详情', 'A connection needs attention. View details')}
        </button>
      )}
      <p className={error && ids.length ? 'hint invalid' : 'hint'} aria-live="polite">
        {!ids.length && !manual
          ? routes.size
            ? t('选择模型后即可自动协作。', 'Choose models to start collaborating.')
            : t(
                '登录后选择模型即可自动协作。接入 DeepSeek、豆包或 Kimi，请点「连接模型」。',
                'Sign in and select models to collaborate. For DeepSeek, Doubao or Kimi, choose Connect models.',
              )
          : error ||
            (mode === 'auto' && plan
              ? t('自动选择', 'Selected') +
                ' · ' +
                words.mode[plan.mode] +
                ' · ' +
                plan.ids.map(name).join(' + ')
              : mixed
                ? t(
                    'API 自动执行，官网步骤需手动回填。',
                    'API steps run automatically. Website steps need a pasted reply.',
                  )
                : hints[mode])}
      </p>
      {mode === 'team' && ids.length > 1 && (
        <div className="roles">
          {(['lead', 'reviewer'] as const).map((field) => (
            <label key={field}>
              {field === 'lead' ? t('主模型', 'Lead') : t('检验', 'Review')}
              <select
                className={field}
                value={draft[field] ?? (field === 'lead' ? 0 : -1)}
                onChange={(e) =>
                  set({ ...draft, [field]: e.target.value === '-1' ? undefined : Number(e.target.value) })
                }
              >
                {field === 'reviewer' && <option value="-1">{t('跟随主模型', 'Follow lead')}</option>}
                {ids.map((id, i) => (
                  <option key={id} value={i}>
                    {i + 1} · {name(id)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <details className="limits">
        <summary>
          <SlidersHorizontal />
          {t('预算与留言', 'Budget & notes')}
          {plan && (
            <small>
              {plan.apiCalls > 0
                ? t('最多 ' + plan.apiCalls + ' 次 API 调用', 'Up to ' + plan.apiCalls + ' API calls')
                : t('手动回填', 'Manual replies')}
            </small>
          )}
          {opening && <MessageSquare />}
        </summary>
        <div className="budget-row">
          <label>
            {t('每步输出', 'Per step')}
            <select
              value={draft.limit}
              disabled={loading}
              onChange={(e) => set({ ...draft, limit: Number(e.target.value) })}
            >
              {[256, 512, 1024, 2048, 4096, 8192, 16384, 32768].map((n) => (
                <option key={n} value={n}>
                  {n} tokens
                </option>
              ))}
            </select>
          </label>
          {(['maxCalls', 'maxTokens'] as const).map((field) => (
            <label key={field}>
              {field === 'maxCalls'
                ? t('API 调用上限', 'API calls')
                : t('API 总输出上限', 'Total output tokens')}
              <input
                type="number"
                min={field === 'maxCalls' ? 1 : 256}
                max={field === 'maxCalls' ? 512 : 16777216}
                value={draft[field] ?? ''}
                name={field}
                placeholder={String(
                  field === 'maxCalls' ? (plan?.apiCalls ?? 0) : (plan?.apiCalls ?? 0) * draft.limit,
                )}
                onChange={(e) =>
                  set({ ...draft, [field]: e.target.value === '' ? undefined : Number(e.target.value) })
                }
              />
            </label>
          ))}
        </div>
        <textarea
          className="initial-note"
          spellCheck={false}
          autoComplete="off"
          value={opening}
          placeholder={t(
            '共享留言（可选），所有参与者都会收到',
            'Optional note shared with all participants',
          )}
          onChange={(e) => note(e.target.value)}
        />
        <small>
          {t(
            '总输出由计划内的自动调用平分。输入也可能计费。官网只接收建议预算。',
            'Total output is split across planned API calls. Input may be billed separately. Website budgets are advisory.',
          )}
        </small>
      </details>
      {customized && (
        <button
          className="reset-setup"
          disabled={loading}
          onClick={() => {
            expandSites(false)
            set({ ...blank(), prompt })
          }}
        >
          <RotateCcw />
          {t('恢复默认组合', 'Reset setup')}
        </button>
      )}
      <dialog className="approval" ref={approve}>
        <div className="job-bar">
          <h2>{t('确认任务', 'Review task')}</h2>
          <button className="icon" aria-label={t('关闭', 'Close')} onClick={() => approve.current?.close()}>
            <X />
          </button>
        </div>
        {plan && (
          <>
            <p>
              {words.mode[plan.mode]} ·{' '}
              {t('最多 ' + plan.apiCalls + ' 次自动调用', 'Up to ' + plan.apiCalls + ' API calls')} · {cap}{' '}
              {t('输出 token 上限', 'output tokens max')}
            </p>
            <div className="recipients">
              {plan.ids.map((id) => (
                <div key={id}>
                  <b>{name(id)}</b>
                  <small>
                    {apiId(id) ? routes.get(id)?.conn.baseURL : t('官网手动回填', 'Manual web step')}
                  </small>
                </div>
              ))}
            </div>
            <p>
              {t(
                '任务和附件文本将发给所列自动模型。',
                'API models listed here receive your task and attachment text.',
              )}{' '}
              {plan.mode === 'team' || plan.mode === 'relay'
                ? t('后续模型会看到之前的回复或节选。', 'Later steps may see previous replies or excerpts.')
                : ''}{' '}
              {t('按服务商标准计费。', 'Provider charges apply.')}
            </p>
            <details>
              <summary>{t('查看发送内容', 'Review input')}</summary>
              <pre>
                {message}
                {opening ? '\n\n' + opening : ''}
              </pre>
            </details>
          </>
        )}
        <div className="pick-actions">
          <button className="light" onClick={() => approve.current?.close()}>
            {t('取消', 'Cancel')}
          </button>
          <button
            className="primary confirm-run"
            disabled={!enabled}
            onClick={() => {
              approve.current?.close()
              begin(message)
            }}
          >
            {t('确认并运行', 'Confirm and run')}
          </button>
        </div>
      </dialog>
    </section>
  )
}
