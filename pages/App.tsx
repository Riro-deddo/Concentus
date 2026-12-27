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
  ShieldCheck,
  ArrowUpRight,
  BookOpen,
} from 'lucide-react'
import { blank, Composer } from './Composer'
import { Conversation } from './Conversation'
import { labels, useTasks, external, repo, type Job } from './model'
import type { Lang } from './engine.mjs'
import mark from '../src/mark-small.svg'
import './style.css'

function App() {
  const [lang, language] = useState<Lang>(() =>
    navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en',
  )
  const words = labels(lang)
  const { t } = words
  const desk = useTasks()
  const [draft, set] = useState(blank)
  const [menu, show] = useState(() => !matchMedia('(max-width: 830px)').matches)
  const help = useRef<HTMLDialogElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const current = desk.current
  const protect = !!(draft.prompt || desk.jobs.length)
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
      if (e.key === 'Escape' && !help.current?.open) {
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
                    ? t('待回填', 'Needs input')
                    : j.status === 'done'
                      ? t('已完成', 'Done')
                      : t('已停止', 'Stopped')}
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
            <Conversation job={current} words={words} edit={desk.edit} remove={() => remove(current)} />
          ) : (
            <Composer
              draft={draft}
              words={words}
              set={set}
              begin={() => {
                desk.begin({ ...draft, lang })
                set(blank())
              }}
            />
          )}
          <footer>
            <ShieldCheck />
            {t('任务仅在本页保留，刷新前请导出。', 'Tasks stay in this tab. Export before refreshing.')}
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
              '选模式和网站，写下任务。添加文本会将文件内容放进输入框，发送前请核对。',
              'Pick a mode and sites. Attached text appears in the prompt. Review it before sharing.',
            )}
          </li>
          <li>
            {t(
              '复制每步任务，在对应官网登录，新建对话并发送。回到本页粘贴完整回答。和声不会代发消息或读取网页登录状态。',
              'Copy each prompt, sign in on the official site and send it in a fresh chat. Paste the full answer here. Concentus cannot read your login or send messages for you.',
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
            '任务不上传至 GitHub。请勿输入密码或密钥。导出文件、剪贴板和官网对话需自行管理。',
            'Task text stays out of GitHub. Do not enter passwords or API keys. Manage exports, clipboard and site histories separately.',
          )}
        </p>
        <a className="light" href={repo + '/releases/latest'} {...external}>
          <Download />
          {t(
            '使用本机客户端、API 和工作区，请下载完整版',
            'Get the full app for local clients, APIs and projects',
          )}
        </a>
      </dialog>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
