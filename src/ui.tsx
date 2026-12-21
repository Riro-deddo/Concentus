import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Bookmark,
  BookmarkPlus,
  Boxes,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Menu,
  Moon,
  Plus,
  SquarePen,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import { recentCombinations } from '../shared/recent-combinations.mjs'
import { groupHistory } from '../shared/history-search.mjs'
import type { SavedFlow } from '../shared/saved-flows.mjs'
import { brand, display, modelName, pages, sources, type Provider, type Run, type View } from './data'

export function Logo({ id }: { id: Provider }) {
  return <img className={'logo ' + id} src={sources[id].logo} alt="" />
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-labelledby="dialog-title"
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
          <h2 id="dialog-title">{title}</h2>
          <button aria-label="关闭" className="icon" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

type ShellProps = {
  view: View
  dark: boolean
  online: boolean | undefined
  active: boolean
  toggle: () => void
  menu: boolean
  toggleMenu: () => void
  nav: (view: View) => void
  history: Run[]
  openRun: (run: Run) => void
  removeRun: (run?: Run) => void
  removeRecent: (flow?: SavedFlow) => void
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
      ? '主模型 ' + names[flow.lead] + '，检验 ' + names[flow.reviewer]
      : ''
  const detail = flow.tokenLimit
    ? '每棒 ' + flow.tokenLimit.toLocaleString('zh-CN') + ' Token'
    : flow.lead === undefined
      ? '独立回答'
      : flow.reviewer === flow.lead
        ? names[flow.lead] + ' 主导并检验'
        : names[flow.reviewer!] + ' 检验'
  const mode = flow.rounds ? flow.name + ' · ' + flow.rounds + ' 轮' : flow.name
  const summary = flow.live
    ? '实时 · ' + steps.length + ' 个模型 · 预算 ' + (flow.callBudget ? flow.callBudget + ' 次' : '自动')
    : mode + ' · ' + detail
  const hint = [
    flow.live ? summary + ' · 每人最多回应 ' + flow.rounds + ' 次' : mode,
    roles || detail,
    steps.map(display).join(separator),
  ].join(' · ')
  return (
    <div className="combo-recent">
      <button title={hint} aria-label={'使用最近组合 ' + hint} onClick={load}>
        <span>{title}</span>
        <small className={flow.live ? 'recent-live' : undefined}>{summary}</small>
      </button>
      <button className="flow-more" title="加入常用组合" aria-label={'加入常用组合 ' + hint} onClick={save}>
        <BookmarkPlus />
      </button>
      <button
        className="flow-more side-remove"
        title="从最近移除"
        aria-label={'从最近移除 ' + hint}
        onClick={remove}
      >
        <X />
      </button>
    </div>
  )
}

export function Shell(p: ShellProps) {
  const [settings, setSettings] = useState(false)
  const [hideFlows, setHideFlows] = useState(false)
  const [hideRecent, setHideRecent] = useState(false)
  const recent = useMemo(() => recentCombinations(p.history, sources), [p.history])
  const [hideHistory, setHideHistory] = useState(false)
  const selected = p.view === 'compose' ? p.selectedFlow : undefined
  const groups = groupHistory(p.history)
  return (
    <div className={'shell' + (p.menu ? ' menu-open' : '') + (p.dark ? ' dark' : '')}>
      {p.menu && <button aria-label="收起侧栏" className="shade" onClick={p.toggleMenu} />}
      <aside>
        <div className="wordmark">
          <img src="/mark.svg" alt="" />
          {brand}
        </div>
        <nav aria-label="主导航">
          <button
            className={p.view === 'compose' && !selected ? 'active' : ''}
            onClick={() => p.nav('compose')}
          >
            <SquarePen />
            新建任务
          </button>
          <button className={p.view === 'history' ? 'active' : ''} onClick={() => p.nav('history')}>
            <Search />
            搜索任务
          </button>
          <button className={p.view === 'connect' ? 'active' : ''} onClick={() => p.nav('connect')}>
            <Boxes />
            我的模型
          </button>
          {p.active && (
            <button className="active" onClick={() => p.nav('results')}>
              <i className="spinner" />
              执行中
            </button>
          )}
        </nav>
        <div className="side-scroll">
          <nav aria-label="常用组合">
            <div className="combo-heading">
              {p.flows.length > 0 ? (
                <button
                  className="nav-label"
                  aria-expanded={!hideFlows}
                  onClick={() => setHideFlows(!hideFlows)}
                >
                  常用组合 <ChevronDown />
                </button>
              ) : (
                <span className="nav-label">常用组合</span>
              )}
              <button
                className="flow-more"
                aria-label="新建常用组合"
                title="新建常用组合"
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
                    aria-label={'管理组合 ' + flow.name}
                    title="管理组合"
                    onClick={() => p.manageFlow(flow)}
                  >
                    <Ellipsis />
                  </button>
                </div>
              ))}
          </nav>
          {recent.length > 0 && (
            <nav aria-label="最近">
              <div className="combo-heading">
                <button
                  className="nav-label"
                  aria-expanded={!hideRecent}
                  onClick={() => setHideRecent(!hideRecent)}
                >
                  最近 <ChevronDown />
                </button>
                <button
                  className="side-clear side-remove"
                  aria-label="清空最近组合"
                  title="清空最近组合"
                  onClick={() => p.removeRecent()}
                >
                  清空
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
            <nav aria-label="历史记录">
              <div className="combo-heading">
                <button
                  className="nav-label"
                  aria-expanded={!hideHistory}
                  onClick={() => setHideHistory(!hideHistory)}
                >
                  历史记录 <ChevronDown />
                </button>
                <button
                  className="side-clear side-remove"
                  aria-label="清空历史记录"
                  title="清空历史记录"
                  onClick={() => p.removeRun()}
                >
                  清空
                </button>
              </div>
              {!hideHistory &&
                groups.map(({ label, runs }) => (
                  <div key={label} className="recent-group">
                    <small>{label}</small>
                    {runs.map((r) => (
                      <div
                        key={r.id}
                        className={
                          'history-entry' +
                          (p.view === 'results' && !p.active && r.id === p.currentId ? ' active' : '')
                        }
                      >
                        <button onClick={() => p.openRun(r)} title={r.prompt.slice(0, 120)}>
                          <span>{r.prompt.slice(0, 120)}</span>
                        </button>
                        <button
                          className="flow-more side-remove"
                          title="删除记录"
                          aria-label={'删除历史记录 ' + r.prompt.slice(0, 40)}
                          onClick={() => p.removeRun(r)}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
            </nav>
          )}
        </div>
        <div className="bottom">
          <button onClick={() => setSettings(true)}>
            <Settings />
            设置
          </button>
        </div>
      </aside>
      {settings && (
        <Modal title="设置" close={() => setSettings(false)}>
          <div className="settings-list">
            <button onClick={p.toggle} role="switch" aria-checked={p.dark}>
              {p.dark ? <Moon /> : <Sun />} 深色模式 <i />
            </button>
            <button
              onClick={() => {
                setSettings(false)
                p.nav('guide')
              }}
            >
              <BookOpen />
              使用指南 <ChevronRight />
            </button>
            <a href="https://github.com/Riro-deddo/Concentus" target="_blank" rel="noreferrer">
              <img alt="" src={github} />
              Riro-deddo / Concentus <ChevronRight />
            </a>
          </div>
        </Modal>
      )}
      <div className="body">
        <header>
          <button aria-label="切换侧栏" className="icon" onClick={p.toggleMenu}>
            <Menu />
          </button>
          <b title={selected?.name}>{selected?.name ?? pages[p.view]}</b>
          <span className="service">
            <i className={p.online ? 'on' : ''} />
            {p.online === undefined ? '正在连接' : p.online ? '本地服务已连接' : '服务连接中断'}
          </span>
        </header>
        <main key={p.view} className={'page-' + p.view}>
          {p.children}
        </main>
      </div>
    </div>
  )
}
