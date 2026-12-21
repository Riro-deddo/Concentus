import { useEffect, useRef, type ReactNode } from 'react'
import {
  ArrowUpRight,
  CircleHelp,
  Clock,
  Layers,
  Lightbulb,
  List,
  Moon,
  Pencil,
  Plug,
  Plus,
  Sun,
  X,
} from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import { brand, pages, sources, templates, type Provider, type View } from './data'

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

const templateIcons = [Lightbulb, Layers, Pencil]
type ShellProps = {
  view: View
  dark: boolean
  online: boolean | undefined
  active: boolean
  toggle: () => void
  menu: boolean
  toggleMenu: () => void
  nav: (view: View) => void
  template: (index: number) => void
  children: ReactNode
}
export function Shell(p: ShellProps) {
  return (
    <div className={'shell' + (p.menu ? ' menu-open' : '') + (p.dark ? ' dark' : '')}>
      {p.menu && <button aria-label="收起侧栏" className="shade" onClick={p.toggleMenu} />}
      <aside>
        <div className="wordmark">
          <img src="/mark.svg" alt="" />
          {brand}
        </div>
        <nav>
          {(
            [
              ['compose', Plus],
              ['history', Clock],
              ['connect', Plug],
            ] as const
          ).map(([key, Icon]) => (
            <button key={key} className={key === p.view ? 'active' : ''} onClick={() => p.nav(key)}>
              <Icon />
              {pages[key]}
            </button>
          ))}
          {p.active && (
            <button className="active" onClick={() => p.nav('results')}>
              <i className="spinner" />
              执行中
            </button>
          )}
        </nav>
        <div className="nav-label">任务模板</div>
        <nav>
          {templates.map((t, i) => {
            const Icon = templateIcons[i]
            return (
              <button key={i} onClick={() => p.template(i)}>
                <Icon />
                {t.label}
              </button>
            )
          })}
        </nav>
        <div className="bottom">
          <button onClick={() => p.nav('guide')}>
            <CircleHelp />
            使用指南
          </button>
          <a href="https://github.com/Riro-deddo" target="_blank" rel="noreferrer">
            <img alt="" src={github} />
            Riro-deddo
            <ArrowUpRight size={17} />
          </a>
        </div>
      </aside>
      <div className="body">
        <header>
          <button aria-label="切换侧栏" className="icon" onClick={p.toggleMenu}>
            <List />
          </button>
          <span className="divider" />
          <span className="crumb">工作台</span>
          <span className="slash">/</span>
          <b>{pages[p.view]}</b>
          <span className="service">
            <i className={p.online ? 'on' : ''} />
            {p.online === undefined ? '正在连接' : p.online ? '本地服务已连接' : '服务连接中断'}
          </span>
          <span className="divider" />
          <button className="icon" aria-label={p.dark ? '浅色模式' : '深色模式'} onClick={p.toggle}>
            {p.dark ? <Sun /> : <Moon />}
          </button>
        </header>
        <main key={p.view}>{p.children}</main>
      </div>
    </div>
  )
}
