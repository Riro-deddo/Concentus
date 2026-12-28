import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CircleHelp,
  Download,
  Languages,
  PanelLeft,
  SquarePen,
  X,
  Cable,
  ArrowUpRight,
  BookOpen,
} from 'lucide-react'
import { Picker } from './Directory'
import { useDirectory } from './connections'
import { saveSetup } from './setup'
import { consumeOpenRouterLogin, beginOpenRouterLogin } from './api.mjs'
import { Library } from './Library'
import { Composer } from './Composer'
import { blank, applyModels, participants, nextDraft, type Draft, type Quote } from './draft'
import { SessionList } from './SessionList'
import { Conversation } from './Conversation'
import { labels, apiId, useTasks, external, repo, type Job } from './model'
import type { Lang } from './engine.mjs'
import mark from '../src/mark-small.svg'
import './style.css'
import './automation.css'
import './compose.css'

function App() {
  const [lang, language] = useState<Lang>(() =>
    navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en',
  )
  const words = labels(lang)
  const { t } = words
  const [base, setBase] = useState(blank)
  const [entry, setEntry] = useState<'popup' | 'domestic' | 'default'>('default')
  const directory = useDirectory(lang, (restored) => {
    setBase((prev) =>
      prev.ids.length ||
      prev.mode !== 'auto' ||
      prev.maxCalls !== undefined ||
      prev.maxTokens !== undefined ||
      prev.limit !== 4096
        ? prev
        : { ...restored, prompt: prev.prompt },
    )
  })
  const desk = useTasks(directory.rejected)
  const [picking, pick] = useState(false)
  const routes = directory.routes
  function login() {
    setEntry('popup')
    pick(true)
    void directory.load((signal) => beginOpenRouterLogin(lang, signal))
  }
  const [baseNote, setBaseNote] = useState('')
  const [reply, setReply] = useState<{ draft: Draft; opening: string; quote: Quote }>()
  const draft = reply?.draft ?? base
  const opening = reply?.opening ?? baseNote
  function set(next: Draft) {
    if (reply) {
      setReply({ ...reply, draft: next })
      return
    }
    setBase(next)
    if (
      directory.sources.some((s) => s.saved) &&
      (next.ids !== base.ids ||
        next.mode !== base.mode ||
        next.limit !== base.limit ||
        next.maxTokens !== base.maxTokens ||
        next.maxCalls !== base.maxCalls ||
        next.lead !== base.lead ||
        next.reviewer !== base.reviewer)
    ) {
      void saveSetup(next, directory.sources).catch(() => directory.warn('setup'))
    }
  }
  const note = (text: string) => (reply ? setReply({ ...reply, opening: text }) : setBaseNote(text))
  const [menu, show] = useState(() => !matchMedia('(max-width: 830px)').matches)
  const help = useRef<HTMLDialogElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const current = desk.current
  const protect = !!(base.prompt || baseNote || reply || desk.jobs.length)
  useEffect(() => {
    document.documentElement.lang = t('zh-CN', 'en')
    document.title = t('Concentus · 和声网页版', 'Concentus · Web')
  }, [lang])
  useEffect(() => {
    if (!protect) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [protect])
  const [narrow, resize] = useState(() => matchMedia('(max-width: 830px)').matches)
  useEffect(() => {
    const screen = matchMedia('(max-width: 830px)')
    function change() {
      resize(screen.matches)
      show(!screen.matches)
    }
    screen.addEventListener('change', change)
    return () => screen.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    if (!menu || !narrow) return
    sidebar.current?.querySelector('button')?.focus()
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        show(false)
        opener.current?.focus()
      }
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [menu, narrow])
  function open(id?: number) {
    desk.choose(id)
    if (narrow) show(false)
    if (!id) requestAnimationFrame(() => document.getElementById('prompt')?.focus())
  }
  function follow(job: Job, text: string, label: string, id?: string) {
    if (reply && !confirm(t('替换尚未发送的追问？', 'Replace the unsent follow-up?'))) return
    const recipient =
      id ?? (job.plan.mode === 'team' ? job.plan.ids[job.plan.reviewer] : job.turns.at(-1)?.id)
    if (!recipient) return
    setReply({
      draft: { ...nextDraft(job), mode: 'single', ids: [recipient], lead: undefined, reviewer: undefined },
      opening: '',
      quote: { text, label },
    })
    open()
  }
  function remove(job: Job) {
    if (
      !confirm(
        t(
          '删除此任务和本页中的回复？官网对话不会删除。',
          'Delete this task and its replies here? Website chats will remain.',
        ),
      )
    )
      return
    desk.remove(job)
  }
  const newTask = t('新建任务', 'New task')
  const toggle = t('切换侧栏', 'Toggle sidebar')
  const guide = t('使用说明', 'How it works')
  const close = t('关闭', 'Close')
  return (
    <div className="app">
      {picking && (
        <Picker
          lang={lang}
          words={words}
          chosen={draft.ids}
          single={draft.mode === 'single'}
          dir={directory}
          entry={entry}
          detached={(prefix) => {
            const without = (d: Draft) => {
              const ids = d.ids.filter((id) => !id.startsWith(prefix))
              return ids.length === d.ids.length ? d : participants(d, ids)
            }
            setBase(without)
            setReply((prev) => (prev ? { ...prev, draft: without(prev.draft) } : undefined))
          }}
          close={() => {
            setEntry('default')
            pick(false)
          }}
          locked={(prefix) =>
            desk.jobs.some((j) => j.status === 'active' && j.plan.ids.some((id) => id.startsWith(prefix)))
          }
          apply={(ids) => {
            set(applyModels(draft, ids))
            open()
          }}
        />
      )}
      {menu && narrow && (
        <button className="shade" tabIndex={-1} onClick={() => show(false)} aria-label={close} />
      )}
      <aside ref={sidebar} id="sidebar" hidden={!menu}>
        <div className="brand">
          <img src={mark} alt="" />
          Concentus
          {narrow && (
            <button aria-label={close} className="icon" onClick={() => show(false)}>
              <X />
            </button>
          )}
        </div>
        <button className="create" aria-current={!current ? 'page' : undefined} onClick={() => open()}>
          <SquarePen />
          {newTask}
        </button>
        <button className="connect-nav" disabled={directory.recovering} onClick={() => pick(true)}>
          <Cable />
          {t('模型与 API', 'Models & APIs')}
          {routes.size > 0 && <small>{routes.size}</small>}
        </button>
        <Library
          words={words}
          draft={draft}
          hasPending={!!(reply || baseNote)}
          current={current}
          jobs={desk.jobs}
          apply={(saved) => {
            if (saved.ids.some((id) => apiId(id) && !routes.has(id))) return false
            if (saved.prompt !== undefined && reply) {
              setReply(undefined)
              setBase({ ...saved, prompt: saved.prompt })
              setBaseNote('')
            } else {
              set({ ...saved, prompt: saved.prompt ?? draft.prompt })
              if (saved.prompt !== undefined) note('')
            }
            open()
            return true
          }}
        />
        <SessionList jobs={desk.jobs} current={current} words={words} open={open} remove={remove} />
        <div className="bottom">
          <a href={repo} {...external}>
            <BookOpen />
            GitHub <ArrowUpRight />
          </a>
          <a href={repo + '/releases/latest'} {...external}>
            <Download />
            {t('下载完整版', 'Download full app')}
          </a>
        </div>
      </aside>
      <main inert={menu && narrow}>
        <header>
          <button
            className="icon"
            ref={opener}
            title={toggle}
            aria-label={toggle}
            aria-controls="sidebar"
            aria-expanded={menu}
            onClick={() => show(!menu)}
          >
            <PanelLeft />
          </button>
          <strong>{menu && !narrow ? t('网页版', 'Web') : t('Concentus 网页版', 'Concentus Web')}</strong>
          <button className="help" onClick={() => help.current?.showModal()} aria-label={guide}>
            <CircleHelp />
            <span>{guide}</span>
          </button>
          <button id="language" onClick={() => language(lang === 'zh' ? 'en' : 'zh')}>
            <Languages />
            {t('English', '中文')}
          </button>
          {current && (
            <button
              id="new-task"
              className="icon"
              title={newTask}
              aria-label={newTask}
              onClick={() => open()}
            >
              <SquarePen />
            </button>
          )}
        </header>
        <div className="scroll" key={current?.id ?? 0}>
          {current ? (
            <Conversation
              job={current}
              words={words}
              edit={desk.edit}
              post={desk.post}
              useReply={(text, label, id) => follow(current, text, label, id)}
              remove={() => remove(current)}
            />
          ) : (
            <Composer
              key={reply ? 'follow' : 'new'}
              draft={draft}
              lang={lang}
              routes={routes}
              connect={() => {
                setEntry('domestic')
                pick(true)
              }}
              login={login}
              reconnecting={directory.recovering}
              connectionAlert={!!directory.notice}
              opening={opening}
              note={note}
              words={words}
              set={set}
              quote={reply?.quote}
              changeQuote={(text) => {
                if (reply) setReply({ ...reply, quote: { ...reply.quote, text } })
              }}
              cancelReply={() => {
                if (
                  (draft.prompt || opening) &&
                  !confirm(
                    t('放弃这条追问并返回原草稿？', 'Discard this follow-up and return to your draft?'),
                  )
                )
                  return
                setReply(undefined)
                open()
              }}
              begin={(prompt) => {
                desk.begin({ ...draft, prompt, lang }, routes, opening)
                if (reply) setReply(undefined)
                else {
                  setBaseNote('')
                  setBase(nextDraft(draft))
                }
              }}
            />
          )}
          <footer>
            {t(
              '任务仅保留在本页，可在「组合与历史」保存。',
              'Tasks stay in this tab unless saved to Presets & history.',
            )}
          </footer>
        </div>
      </main>
      <dialog ref={help} aria-labelledby="help-heading">
        <div className="job-bar">
          <h2 id="help-heading">{guide}</h2>
          <button className="icon" aria-label={close} onClick={() => help.current?.close()}>
            <X />
          </button>
        </div>
        <ol>
          <li>
            {t(
              '登录 OpenRouter 或点「连接模型」接入网关，选择模型后确认一次即可自动协作。也可点「手动使用官网」。添加文本会将文件内容放进输入框，发送前请核对。',
              'Connect OpenRouter or a gateway and select models to run automatically. You can also choose websites. Attached text appears in the prompt. Review it before sharing.',
            )}
          </li>
          <li>
            {t(
              '新任务沿用本页上一次的模型组合和预算，点「恢复默认组合」可重置。API 模型自动执行。选择官网时，请复制任务到对应网站的新对话并手动贴回回答。',
              'New tasks keep the last setup and limits in this tab. Choose Reset setup to restore defaults. API models run automatically. For website steps, send the prompt in a new chat and paste the answer here.',
            )}
          </li>
          <li>
            {t(
              '对比会并排展示回答。讨论会把回复编入下一轮任务。接力依据回答末尾的交接标记继续，无法读取官网剩余额度。',
              'Compare shows answers side by side. Team includes replies in later prompts. Relay follows the handoff marker, with no access to remaining website quotas.',
            )}
          </li>
        </ol>
        <p>
          {t(
            '任务按你的选择发给相应服务，可能计费。OpenRouter 授权仅本页有效。可信设备可记住个人网关 30 天，断开即忘记。停止任务无法撤回已发送内容。',
            'Selected services receive the task and may charge for requests. OpenRouter lasts for this page. Trusted devices can remember gateways for 30 days. Disconnect to forget. Stopping cannot recall requests.',
          )}
        </p>
        <a className="light" href={repo + '/releases/latest'} {...external}>
          <Download />
          {t('使用本机客户端和项目工作区，请下载完整版', 'Get the full app for local clients and projects')}
        </a>
      </dialog>
    </div>
  )
}

// Let the callback return to the original tab before mounting any workbench UI.
async function mount() {
  const handled = await consumeOpenRouterLogin(navigator.language.startsWith('zh') ? 'zh' : 'en').catch(
    () => false,
  )
  if (!handled) createRoot(document.getElementById('root')!).render(<App />)
}
void mount()
