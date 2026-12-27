import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CircleHelp,
  Download,
  Languages,
  PanelLeft,
  SquarePen,
  Trash2,
  X,
  Cable,
  ArrowUpRight,
  BookOpen,
} from 'lucide-react'
import { Picker, useDirectory } from './Directory'
import { consumeOpenRouterLogin } from './api.mjs'
import { Library } from './Library'
import { blank, Composer } from './Composer'
import { Conversation } from './Conversation'
import { labels, apiId, useTasks, external, repo, type Job } from './model'
import type { Lang } from './engine.mjs'
import mark from '../src/mark-small.svg'
import './style.css'
import './automation.css'

function App() {
  const [lang, language] = useState<Lang>(() =>
    navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en',
  )
  const words = labels(lang)
  const { t } = words
  const desk = useTasks()
  const directory = useDirectory()
  const [picking, pick] = useState(false)
  const routes = directory.routes
  const [opening, note] = useState('')
  const [draft, set] = useState(blank)
  const [menu, show] = useState(() => !matchMedia('(max-width: 830px)').matches)
  const help = useRef<HTMLDialogElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const current = desk.current
  const protect = !!(draft.prompt || opening || desk.jobs.length)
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
          close={() => pick(false)}
          locked={(prefix) =>
            desk.jobs.some((j) => j.status === 'active' && j.plan.ids.some((id) => id.startsWith(prefix)))
          }
          apply={(ids) => {
            set({
              ...draft,
              ids,
              lead: undefined,
              reviewer: undefined,
              mode: draft.mode === 'single' ? 'single' : ids.length === 1 ? 'auto' : draft.mode,
            })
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
        <button className="connect-nav" onClick={() => pick(true)}>
          <Cable />
          {t('模型与 API', 'Models & APIs')}
          {routes.size > 0 && <small>{routes.size}</small>}
        </button>
        <Library
          words={words}
          draft={draft}
          current={current}
          jobs={desk.jobs}
          apply={(saved) => {
            if (saved.ids.some((id) => apiId(id) && !routes.has(id))) return false
            set({ ...saved, prompt: saved.prompt ?? draft.prompt })
            open()
            return true
          }}
        />
        <section className="history">
          <h2>{t('本页任务', 'This session')}</h2>
          {!desk.jobs.length && <p>{t('开始后可在这里切换任务。', 'Started tasks will appear here.')}</p>}
          {desk.jobs.map((j) => (
            <div className="entry" key={j.id} aria-current={current === j ? 'page' : undefined}>
              <button onClick={() => open(j.id)}>
                <b>{j.prompt.trim().slice(0, 65)}</b>
                <small>
                  {words.mode[j.mode]} ·{' '}
                  {j.status === 'active'
                    ? j.turns.some((turn) => turn.submit)
                      ? t('待回填', 'Needs input')
                      : t('运行中', 'Running')
                    : j.status === 'done'
                      ? t('已完成', 'Done')
                      : j.status === 'stopped'
                        ? t('已停止', 'Stopped')
                        : t('失败', 'Failed')}
                </small>
              </button>
              <button
                className="icon danger"
                title={t('删除任务', 'Delete task')}
                aria-label={t('删除任务', 'Delete task') + ' ' + j.id}
                onClick={() => remove(j)}
              >
                <Trash2 />
              </button>
            </div>
          ))}
        </section>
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
          <strong>{t('网页工作台', 'Web workspace')}</strong>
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
              remove={() => remove(current)}
            />
          ) : (
            <Composer
              draft={draft}
              lang={lang}
              routes={routes}
              connect={() => pick(true)}
              opening={opening}
              note={note}
              words={words}
              set={set}
              begin={() => {
                desk.begin({ ...draft, lang }, routes, opening)
                note('')
                set(blank())
              }}
            />
          )}
          <footer>
            {t(
              '默认仅保留在本页。可在「组合与历史」保存。',
              'This tab only by default. Save in Presets & history.',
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
              '点「连接模型」登录 OpenRouter 或接入网关，选中模型后直接发任务。也可单独选择官网。添加文本会将文件内容放进输入框，发送前请核对。',
              'Connect OpenRouter or a gateway and select models to run automatically. You can also choose websites. Attached text appears in the prompt. Review it before sharing.',
            )}
          </li>
          <li>
            {t(
              'API 模型自动执行。选择官网时，请复制任务到对应网站的新对话并手动贴回回答。',
              'API models run automatically. For website steps, send the prompt in a new chat and paste the answer here.',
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
            '任务按你的选择发给相应服务，可能计费。连接仅在当前页面有效。停止任务无法撤回已发送内容。',
            'Selected services receive the task and may charge for requests. Connections last for this page. Stopping cannot recall requests.',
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
