import { question } from '../shared/conversation.mjs'
import type { Catalog } from './catalog'
import { language, locale, setLanguage, systemText, t } from './i18n'
import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Download,
  Bookmark,
  Inbox,
  BookmarkPlus,
  FolderOpen,
  LayoutGrid,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  PanelLeft,
  Languages,
  PanelRight,
  Plus,
  SquarePen,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react'
import { recentCombinations } from '../shared/recent-combinations.mjs'
import { conversationRows, groupHistory } from '../shared/history-search.mjs'
import type { SavedFlow } from '../shared/saved-flows.mjs'
import {
  brand,
  display,
  modelName,
  pages,
  sideBrowser,
  sources,
  type Provider,
  type Client,
  type Run,
  type View,
} from './data'
import { useDesktopUpdates } from './desktopUpdates'
import { onDemand } from './onDemand'
import { Chorus } from './Chorus'

const UpdatePanel = onDemand(() => import('./UpdatePanel').then((m) => m.default))
const SettingsPanel = onDemand(() => import('./SettingsPanel').then((m) => m.default))
const HealthPanel = onDemand(() => import('./HealthPanel').then((m) => m.default))

export function Logo({ id }: { id: Provider }) {
  return <img className={'logo ' + id} src={sources[id].logo} alt="" />
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const heading = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  // Close before React detaches the node so the browser can restore focus.
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="dialog-inner">
        <div className="line">
          <h2 id={heading}>{title}</h2>
          <button aria-label={t('关闭', 'Close')} className="icon" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

type ShellProps = {
  clients: Client[]
  catalog?: Catalog
  changeCatalog: (snapshot: Catalog) => void
  watching: boolean
  checkHealth: () => Promise<boolean>
  view: View
  desktop: boolean
  desktopUpdates: boolean
  workspacePending: boolean
  dark: boolean
  online: boolean | undefined
  failedScan?: import('./clientRefresh').LastScan
  active: boolean
  unsaved: boolean
  temporaryResult?: Run
  temporaryDraft: boolean
  openDraft: boolean
  pendingCount: number
  workItems: import('./pendingWork').NumberedItem[]
  openPending: () => void
  loginPending: boolean
  manageStorage: () => void
  workspaceBusy: boolean
  toggle: () => void
  menu: boolean
  mobile: boolean
  toggleMenu: () => void
  nav: (view: View) => void
  history: Run[]
  openRun: (run: Run) => void
  removeRun: (run?: Run) => void
  removeRecent: (flow?: SavedFlow) => void
  conversationTitle?: string
  currentId?: string
  flows: SavedFlow[]
  selectedFlow?: SavedFlow
  loadFlow: (flow: SavedFlow) => void
  manageFlow: (flow: SavedFlow) => void
  addFlow: (recent?: SavedFlow) => void
  children: ReactNode
}
function RecentRow({
  flow,
  load,
  save,
  remove,
}: {
  flow: SavedFlow
  load: () => void
  save: () => void
  remove: () => void
}) {
  const steps = flow.steps.map((step) => ({ ...step, instruction: '' }))
  const names = steps.map(modelName)
  const separator = flow.mode === 'relay' ? ' → ' : ' + '
  const title = names.map((m) => m.replaceAll(' ', '\u00a0')).join(separator)
  const roles =
    flow.lead !== undefined && flow.reviewer !== undefined
      ? t('主模型 ', 'Lead ') + names[flow.lead] + t('，检验 ', ', reviewer ') + names[flow.reviewer]
      : ''
  const detail = flow.tokenLimit
    ? t('每棒 ', 'Per step · ') + flow.tokenLimit.toLocaleString(locale()) + t(' Token', ' tokens')
    : flow.lead === undefined
      ? t('独立回答', 'Independent answers')
      : flow.reviewer === flow.lead
        ? names[flow.lead] + t(' 主导并检验', ' leads and reviews')
        : names[flow.reviewer!] + t(' 检验', ' reviews')
  const name = systemText(flow.name)
  const mode = flow.blind
    ? t('匿名互评', 'Blind review')
    : flow.rounds
      ? name + ' · ' + flow.rounds + t(' 轮', flow.rounds === 1 ? ' round' : ' rounds')
      : name
  const summary = flow.auto
    ? t('自动 · 按任务选用候选模型', 'Auto · Selected by task')
    : flow.live
      ? t('实时 · ', 'Live · ') +
        steps.length +
        t(' 个模型 · 预算 ', ' models · ') +
        (flow.callBudget ? flow.callBudget + t(' 次', ' calls') : t('自动', 'Auto'))
      : mode + ' · ' + detail
  const hint = [
    flow.live
      ? summary + t(' · 每人最多回应 ', ' · Reply limit per model · ') + flow.rounds + t(' 次', '')
      : mode,
    roles || detail,
    steps.map(display).join(separator),
  ].join(' · ')
  return (
    <div className="combo-recent">
      <button title={hint} aria-label={t('使用最近组合 ', 'Load recent setup ') + hint} onClick={load}>
        <span>{title}</span>
        <small className={flow.live ? 'recent-live' : undefined}>{summary}</small>
      </button>
      <button
        className="flow-more"
        title={t('加入常用组合', 'Save as preset')}
        aria-label={t('加入常用组合 ', 'Save as preset ') + hint}
        onClick={save}
      >
        <BookmarkPlus />
      </button>
      <button
        className="flow-more side-remove"
        title={t('从最近移除', 'Remove from recent')}
        aria-label={t('从最近移除 ', 'Remove from recent ') + hint}
        onClick={remove}
      >
        <X />
      </button>
    </div>
  )
}

function HistoryShortcut({ turns, p }: { turns: Run[]; p: ShellProps }) {
  const [open, setOpen] = useState(false)
  const row = (r: Run) => (
    <div
      key={r.id}
      className={'history-entry' + (p.view === 'results' && r.id === p.currentId ? ' active' : '')}
    >
      <button onClick={() => p.openRun(r)} title={question(r).slice(0, 120)}>
        {r.interrupted && !r.resumedBy && (
          <span className="interrupted-mark" aria-label={t('未完成', 'Interrupted')} />
        )}
        <span>{question(r).slice(0, 120)}</span>
      </button>
      <button
        className="flow-more side-remove"
        title={t('删除记录', 'Delete task')}
        aria-label={t('删除历史记录 ', 'Delete task ') + question(r).slice(0, 40)}
        onClick={() => p.removeRun(r)}
      >
        <Trash2 />
      </button>
    </div>
  )
  if (turns.length === 1) return row(turns[0])
  const title = question(turns[0]).slice(0, 120)
  const label = t(
    '查看对话记录，共 ' + turns.length + ' 轮',
    'Conversation history, ' + turns.length + ' turns',
  )
  const current = p.view === 'results' && turns.some((r) => r.id === p.currentId)
  return (
    <div className="history-thread">
      <div className={'history-entry' + (current && !open ? ' active' : '')}>
        <button onClick={() => p.openRun(turns[turns.length - 1])} title={title}>
          <span>{title}</span>
        </button>
        <button
          type="button"
          className="expand-turns"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={label}
          title={label}
        >
          {turns.length}
          <ChevronDown />
        </button>
      </div>
      {open && <div className="history-turns">{turns.map(row)}</div>}
    </div>
  )
}

export function Shell(p: ShellProps) {
  const drawer = p.mobile && p.menu
  const closeDrawer = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!drawer) return
    closeDrawer.current?.focus({ preventScroll: true })
    const button = opener.current
    return () => button?.focus({ preventScroll: true })
  }, [drawer])
  const [settings, setSettings] = useState(false)
  const [health, setHealth] = useState(false)
  const updates = useDesktopUpdates(
    p.desktopUpdates,
    p.active || p.workspaceBusy,
    p.workspacePending,
    p.loginPending,
    p.unsaved,
    p.temporaryDraft || !!p.temporaryResult,
    p.openDraft,
  )
  const [hideFlows, setHideFlows] = useState(false)
  const [hideRecent, setHideRecent] = useState(false)
  const recent = useMemo(() => recentCombinations(p.history, sources), [p.history])
  const [hideHistory, setHideHistory] = useState(false)
  const selected = p.view === 'compose' ? p.selectedFlow : undefined
  const threads = useMemo(() => conversationRows(p.history), [p.history])
  const groups = groupHistory(Array.from(threads.keys()))
  const browserLabel = t('打开或收起浏览器', 'Show or hide browser')
  const serviceStatus =
    p.online === undefined
      ? t('正在连接', 'Connecting')
      : p.online
        ? p.failedScan
          ? t('已连接 · 扫描待重试', 'Connected · Retry scan')
          : t('本地服务已连接', 'Connected locally')
        : t('服务连接中断', 'Disconnected')
  return (
    <div
      className={'shell' + (p.menu ? ' menu-open' : '') + (p.dark ? ' dark' : '')}
      data-task-active={p.active || p.workspaceBusy ? 'true' : undefined}
      data-review-pending={p.workspacePending ? 'true' : undefined}
      data-result-unsaved={p.unsaved ? 'true' : undefined}
    >
      {drawer && <div className="shade" aria-hidden onClick={p.toggleMenu} />}
      <aside
        id="sidebar"
        aria-label={t('侧栏', 'Sidebar')}
        onKeyDown={(e) => {
          if (drawer && e.key === 'Escape') {
            e.preventDefault()
            p.toggleMenu()
          }
        }}
      >
        <div className="wordmark">
          <Chorus />
          {brand}
          {drawer && (
            <button
              className="close-drawer"
              ref={closeDrawer}
              aria-label={t('收起侧栏', 'Close sidebar')}
              onClick={p.toggleMenu}
            >
              <X />
            </button>
          )}
        </div>
        <nav aria-label={t('主导航', 'Main navigation')}>
          <button
            aria-current={p.view === 'compose' && !selected ? 'page' : undefined}
            className={p.view === 'compose' && !selected ? 'active' : ''}
            onClick={() => p.nav('compose')}
          >
            <SquarePen />
            {t('新建任务', 'New task')}
          </button>
          <button
            aria-current={p.view === 'workspace' ? 'page' : undefined}
            className={p.view === 'workspace' ? 'active' : ''}
            onClick={() => p.nav('workspace')}
          >
            {p.workspaceBusy ? <i className="spinner" /> : <FolderOpen />}
            {pages.workspace}
          </button>
          <button
            aria-current={p.view === 'history' ? 'page' : undefined}
            className={p.view === 'history' ? 'active' : ''}
            onClick={() => p.nav('history')}
          >
            <Search />
            {t('搜索任务', 'Search tasks')}
          </button>
          <button
            aria-current={p.view === 'connect' ? 'page' : undefined}
            className={p.view === 'connect' ? 'active' : ''}
            onClick={() => p.nav('connect')}
          >
            <LayoutGrid />
            {t('我的模型', 'My models')}
          </button>
          {p.active && p.view !== 'results' && (
            <button className="active" onClick={() => p.nav('results')}>
              <i className="spinner" />
              {t('执行中', 'Running')}
            </button>
          )}
        </nav>
        <div className="side-scroll">
          <nav aria-label={t('常用组合', 'Presets')}>
            <div className="combo-heading">
              {p.flows.length > 0 ? (
                <button
                  className="nav-label"
                  aria-expanded={!hideFlows}
                  onClick={() => setHideFlows(!hideFlows)}
                >
                  {t('常用组合', 'Presets')} <ChevronDown />
                </button>
              ) : (
                <span className="nav-label">{t('常用组合', 'Presets')}</span>
              )}
              <button
                className="flow-more"
                aria-label={t('新建常用组合', 'New preset')}
                title={t('新建常用组合', 'New preset')}
                onClick={() => {
                  setHideFlows(false)
                  p.addFlow()
                }}
              >
                <Plus />
              </button>
            </div>
            {!hideFlows &&
              p.flows.map((flow) => (
                <div className={'flow-row' + (flow.id === selected?.id ? ' active' : '')} key={flow.id}>
                  <button onClick={() => p.loadFlow(flow)} title={flow.name}>
                    <Bookmark />
                    <span>{flow.name}</span>
                  </button>
                  <button
                    className="flow-more"
                    aria-label={t('管理组合 ', 'Manage preset ') + flow.name}
                    title={t('管理组合', 'Manage preset')}
                    onClick={() => p.manageFlow(flow)}
                  >
                    <Ellipsis />
                  </button>
                </div>
              ))}
          </nav>
          {recent.length > 0 && (
            <nav aria-label={t('最近', 'Recent')}>
              <div className="combo-heading">
                <button
                  className="nav-label"
                  aria-expanded={!hideRecent}
                  onClick={() => setHideRecent(!hideRecent)}
                >
                  {t('最近', 'Recent')} <ChevronDown />
                </button>
                <button
                  className="side-clear side-remove"
                  aria-label={t('清空最近组合', 'Clear recent setups')}
                  title={t('清空最近组合', 'Clear recent setups')}
                  onClick={() => p.removeRecent()}
                >
                  {t('清空', 'Clear')}
                </button>
              </div>
              {!hideRecent &&
                recent.map((flow) => (
                  <RecentRow
                    key={flow.id}
                    flow={flow}
                    load={() => p.loadFlow(flow)}
                    remove={() => p.removeRecent(flow)}
                    save={() => {
                      setHideFlows(false)
                      p.addFlow(flow)
                    }}
                  />
                ))}
            </nav>
          )}
          {groups.length > 0 && (
            <nav aria-label={t('历史记录', 'History')}>
              <div className="combo-heading">
                <button
                  className="nav-label"
                  aria-expanded={!hideHistory}
                  onClick={() => setHideHistory(!hideHistory)}
                >
                  {t('历史记录', 'History')} <ChevronDown />
                </button>
                <button
                  className="side-clear side-remove"
                  aria-label={t('清空历史记录', 'Clear history')}
                  title={t('清空历史记录', 'Clear history')}
                  onClick={() => p.removeRun()}
                >
                  {t('清空', 'Clear')}
                </button>
              </div>
              {!hideHistory &&
                groups.map(({ label, runs }) => (
                  <div key={label} className="recent-group">
                    <small>{systemText(label)}</small>
                    {runs.map((r) => {
                      const turns = threads.get(r)!
                      return <HistoryShortcut key={turns[0].id} turns={turns} p={p} />
                    })}
                  </div>
                ))}
            </nav>
          )}
        </div>
        {p.pendingCount > 0 && (
          <button type="button" className="pending-work-link" onClick={p.openPending} aria-haspopup="dialog">
            <Inbox />
            <span>{t('待处理内容', 'Pending work')}</span>
            <b>{p.pendingCount}</b>
          </button>
        )}
        {updates.notice && (
          <button className="update-notice" onClick={() => updates.show()} aria-haspopup="dialog">
            <Download /> <span>{updates.notice}</span> <ChevronRight />
          </button>
        )}
        <div className="bottom">
          <button onClick={() => setSettings(true)}>
            <Settings />
            {t('设置', 'Settings')}
          </button>
        </div>
      </aside>
      {settings && (
        <Modal title={t('设置', 'Settings')} close={() => setSettings(false)}>
          <SettingsPanel
            clients={p.clients}
            catalog={p.catalog}
            changeCatalog={p.changeCatalog}
            dark={p.dark}
            desktop={p.desktop}
            toggle={p.toggle}
            manageStorage={() => {
              setSettings(false)
              p.manageStorage()
            }}
            health={() => {
              setSettings(false)
              setHealth(true)
            }}
            guide={() => {
              setSettings(false)
              p.nav('guide')
            }}
            update={
              p.desktopUpdates && updates.status
                ? () => {
                    setSettings(false)
                    updates.show(true)
                  }
                : undefined
            }
            version={updates.status?.current}
          />
        </Modal>
      )}
      {health && (
        <Modal title={t('健康检查与诊断', 'Health & diagnostics')} close={() => setHealth(false)}>
          <HealthPanel
            clients={p.clients}
            watching={p.watching}
            desktop={p.desktop}
            online={p.online}
            failedScan={p.failedScan}
            status={updates.status}
            onRefresh={p.checkHealth}
          />
        </Modal>
      )}
      {p.desktopUpdates && updates.open && updates.status && (
        <Modal title={t('软件更新', 'Software update')} close={updates.close}>
          <UpdatePanel
            {...updates}
            temporaryResult={p.temporaryResult}
            workItems={p.workItems}
            count={p.pendingCount}
            openPending={() => {
              updates.close()
              p.openPending()
            }}
          />
        </Modal>
      )}
      <div className="body" inert={drawer}>
        <header>
          <button
            aria-label={t('切换侧栏', 'Toggle sidebar')}
            className={updates.notice && !p.menu ? 'icon update-indicator' : 'icon'}
            title={updates.notice || undefined}
            ref={opener}
            aria-expanded={p.menu}
            aria-controls="sidebar"
            onClick={p.toggleMenu}
          >
            <PanelLeft />
          </button>
          <b title={p.conversationTitle ?? selected?.name}>
            {p.conversationTitle || selected?.name || pages[p.view]}
          </b>
          <span
            className="service"
            data-workbench-mounted="true"
            title={serviceStatus}
            data-desktop-ready={p.desktop && p.online ? 'true' : undefined}
          >
            <i className={p.online ? 'on' : ''} />
            <span>{serviceStatus}</span>
          </span>
          <button
            className="language-switch"
            lang={t('en', 'zh-CN')}
            title={t('切换至英文', 'Switch to Chinese')}
            onClick={() => setLanguage(language() === 'zh' ? 'en' : 'zh')}
          >
            <Languages />
            {t('English', '中文')}
          </button>
          {p.desktop && (
            <a
              className="icon browser-toggle"
              href={sideBrowser}
              target="_blank"
              rel="noreferrer"
              aria-label={browserLabel}
              title={browserLabel}
            >
              <PanelRight />
            </a>
          )}
        </header>
        <main className={'page-' + p.view}>{p.children}</main>
      </div>
    </div>
  )
}
