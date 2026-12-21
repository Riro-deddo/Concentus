import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Bookmark,
  Boxes,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Menu,
  Moon,
  SquarePen,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import { groupHistory } from '../shared/history-search.mjs'
import type { SavedFlow } from '../shared/saved-flows.mjs'
import { brand, pages, sources, type Provider, type Run, type View } from './data'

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
  currentId?: string
  flows: SavedFlow[]
  selectedFlow?: SavedFlow
  loadFlow: (flow: SavedFlow) => void
  manageFlow: (flow: SavedFlow) => void
  children: ReactNode
}
export function Shell(p: ShellProps) {
  const [settings, setSettings] = useState(false)
  const [hideFlows, setHideFlows] = useState(false)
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
          {p.flows.length > 0 && (
            <nav aria-label="工作流">
              <button
                className="nav-label"
                aria-expanded={!hideFlows}
                onClick={() => setHideFlows(!hideFlows)}
              >
                工作流 <ChevronDown />
              </button>
              {!hideFlows &&
                p.flows.map((flow) => (
                  <div className={'flow-row' + (flow.id === selected?.id ? ' active' : '')} key={flow.id}>
                    <button onClick={() => p.loadFlow(flow)} title={flow.name}>
                      <Bookmark />
                      <span>{flow.name}</span>
                    </button>
                    <button
                      className="flow-more"
                      aria-label={'管理工作流 ' + flow.name}
                      title="管理工作流"
                      onClick={() => p.manageFlow(flow)}
                    >
                      <Ellipsis />
                    </button>
                  </div>
                ))}
            </nav>
          )}
          {groups.length > 0 && (
            <nav aria-label="历史记录">
              <button
                className="nav-label"
                aria-expanded={!hideHistory}
                onClick={() => setHideHistory(!hideHistory)}
              >
                历史记录 <ChevronDown />
              </button>
              {!hideHistory &&
                groups.map(({ label, runs }) => (
                  <div key={label} className="recent-group">
                    <small>{label}</small>
                    {runs.map((r) => (
                      <button
                        key={r.id}
                        onClick={() => p.openRun(r)}
                        title={r.prompt.slice(0, 120)}
                        className={p.view === 'results' && !p.active && r.id === p.currentId ? 'active' : ''}
                      >
                        <span>{r.prompt.slice(0, 120)}</span>
                      </button>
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
