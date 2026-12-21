import { useState } from 'react'
import {
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Download,
  FlaskConical,
  Pencil,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react'
import {
  api,
  display,
  exportRun,
  fallback,
  labels,
  sources,
  stateNames,
  statuses,
  type Client,
  type Provider,
  type Run,
} from './data'
import { Logo, Modal } from './ui'

function CopyButton({ text }: { text: string }) {
  const [state, set] = useState('')
  return (
    <button
      className="copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('已复制')
        } catch {
          set('请手动复制')
        }
        setTimeout(() => set(''), 1600)
      }}
    >
      {state === '已复制' ? <Check /> : <Copy />}
      {state || '复制'}
    </button>
  )
}

type ConnectionProps = {
  clients: Client[]
  canLogin: boolean
  refresh: () => void
  loading: boolean
  use: (id: Provider) => void
  demo: () => void
  notify: (msg: string) => void
}
export function Connections(p: ConnectionProps) {
  async function login(provider: Provider) {
    try {
      await api('login', { provider })
      p.notify('请在官方客户端完成登录，再点击“重新检测”。')
    } catch (e) {
      p.notify((e as Error).message)
    }
  }
  return (
    <>
      <div className="line">
        <h1>模型连接</h1>
        <button className="outline" onClick={p.refresh} disabled={p.loading}>
          <RefreshCw className={p.loading ? 'spin' : ''} />
          重新检测
        </button>
      </div>
      <p>沿用本机官方客户端的登录状态。登录在客户端完成，工作台不收集账号密码。请仅使用你有权调用的模型。</p>
      <div className="connection-list">
        {p.clients.map((c) => {
          const s = sources[c.id]
          const local = c.id === 'ollama'
          const ready = c.status === 'ready' || (c.status === 'installed' && !local)
          return (
            <article key={c.id}>
              <Logo id={c.id} />
              <div className="grow">
                <div className="name">
                  <h3>{s.name}</h3>
                  <span className={'status ' + c.status}>{statuses[c.status]}</span>
                </div>
                <p>{s.hint}</p>
                <small>{c.detail}</small>
                {c.models.length > 0 && <small>{c.models.join(' · ')}</small>}
                <div className="command">
                  <code>{s.command}</code>
                  <CopyButton text={s.command} />
                </div>
              </div>
              <div className="connect-actions">
                {ready && (
                  <button className="outline" onClick={() => p.use(c.id)}>
                    <Plus />
                    选用
                  </button>
                )}
                {p.canLogin && !local && c.status !== 'ready' && c.status !== 'missing' && (
                  <button className="outline" onClick={() => login(c.id)}>
                    打开登录
                  </button>
                )}
                <a className="text" href={s.url} target="_blank" rel="noreferrer">
                  官方指引
                  <ArrowUpRight />
                </a>
              </div>
            </article>
          )
        })}
      </div>
      <button className="outline" onClick={p.demo}>
        <FlaskConical />
        离线演练
      </button>
    </>
  )
}

export function Guide({ connect, demo }: { connect: () => void; demo: () => void }) {
  return (
    <div className="guide">
      <h1>使用指南</h1>
      <h2>第一次使用</h2>
      <p>
        先打开“模型连接”，根据官方指引安装所需客户端。用已有账号登录后重新检测，点击“选用”即可添加到任务。已登录的客户端可以直接使用。只登录了一个账号时，可以选单模型，或为同一个客户端添加不同的模型
        ID。
      </p>
      <div className="actions">
        <button className="primary" onClick={connect}>
          模型连接
        </button>
        <button className="outline" onClick={demo}>
          <FlaskConical />
          离线演练
        </button>
      </div>
      <p>
        离线演练使用本地固定逻辑展示流程，不会请求任何模型。返回新建任务后，点击顶部的“退出”恢复真实调用。
      </p>
      <h2>如何分配任务</h2>
      <p>
        <b>单模型</b>　把任务交给选中的一个模型。点击卡片上的下拉箭头可以指定模型
        ID，留空沿用官方客户端默认值。
      </p>
      <p>
        <b>并行对比</b>　选 2 至 6
        个模型。每个模型独立收到相同任务，结果可以并排查看。一个失败时，其他模型继续执行。
      </p>
      <p>
        <b>模型接力</b>　按箭头调整 2 至 6
        个步骤的顺序，填写每步要求。每一棒都会收到原始任务和紧邻上一棒的文本。前一步失败会停止后续步骤。
      </p>
      <h2>数据与额度</h2>
      <p>
        添加文件会把正文插入输入框。云端客户端会将任务内容发送至对应服务商，接力时还会转交上一棒输出。一次执行会对每个选中项发起一次调用，可能消耗额度。请先检查客户端的账号、计费方式和数据保留设置。
      </p>
      <p>
        本机同一时间运行一个任务，每步最长 5
        分钟。可在执行页停止，关闭或刷新页面也会中止任务。停止无法撤回已发出的内容。最近 20
        条以内的历史仅保存在此浏览器，空间不足时会更早移除旧记录。
      </p>
      <p>
        <a className="text" href="https://github.com/Riro-deddo/Concentus" target="_blank" rel="noreferrer">
          Concentus · 和声 <ArrowUpRight />
        </a>
        　Riro-deddo　·　MITNC-1.0
      </p>
    </div>
  )
}

export function History({
  runs,
  select,
  save,
  create,
}: {
  runs: Run[]
  select: (r: Run) => void
  save: (runs: Run[]) => void
  create: () => void
}) {
  const [removing, set] = useState<string | null>(null)
  return (
    <>
      <div className="line">
        <h1>任务历史</h1>
        {runs.length > 0 && (
          <button className="danger" onClick={() => set('*')}>
            <Trash2 />
            清空历史
          </button>
        )}
      </div>
      {runs.length ? (
        <>
          <p>仅保存在当前浏览器，最多保留最近 20 条。</p>
          {runs.map((r) => (
            <div className="history-row" key={r.id}>
              <button className="history-item" onClick={() => select(r)}>
                <b>{r.prompt}</b>
                <small>
                  {new Date(r.time).toLocaleString('zh-CN')} · {labels[r.mode]} ·{' '}
                  {r.steps.map((s) => sources[s.provider].name).join(' / ')}
                  {r.demo && ' · 离线演练'}
                </small>
                <span>
                  {r.results.filter((s) => s.status === 'done').length} / {r.steps.length} 完成
                </span>
              </button>
              <button className="icon" aria-label="删除记录" onClick={() => set(r.id)}>
                <Trash2 />
              </button>
            </div>
          ))}
        </>
      ) : (
        <div className="empty">
          <Clock />
          <h3>还没有执行记录</h3>
          <button className="text" onClick={create}>
            新建任务
          </button>
        </div>
      )}
      {removing && (
        <Modal title={removing === '*' ? '清空所有任务历史？' : '删除这条记录？'} close={() => set(null)}>
          <p>删除后无法恢复。已导出的文件不受影响。</p>
          <div className="actions">
            <button className="outline" onClick={() => set(null)}>
              取消
            </button>
            <button
              className="danger"
              onClick={() => {
                save(removing === '*' ? [] : runs.filter((r) => r.id !== removing))
                set(null)
              }}
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

export function Results({
  run,
  active,
  stop,
  edit,
}: {
  run: Run
  active: boolean
  stop: () => void
  edit: () => void
}) {
  const count = run.results.filter((r) => r.status === 'done').length
  return (
    <>
      <div className="line">
        <h1>{active ? '正在执行' : '执行结果'}</h1>
        {active ? (
          <button className="outline danger" onClick={stop}>
            <Square />
            停止执行
          </button>
        ) : (
          <div className="tools">
            <button className="outline" onClick={edit}>
              <Pencil />
              重新编辑
            </button>
            <button className="primary" onClick={() => exportRun(run)}>
              <Download />
              导出
            </button>
          </div>
        )}
      </div>
      <p>
        {labels[run.mode]}　·　已完成 {count} / {run.steps.length}
        {run.demo && '　·　离线演练（未调用模型）'}
      </p>
      <details>
        <summary>原始任务</summary>
        <pre>{run.prompt}</pre>
      </details>
      <div className={'outputs ' + run.mode} aria-live="polite">
        {run.results.map((item, i) => {
          const s = run.steps[i]
          return (
            <article key={i}>
              <div className="line">
                <div className="name">
                  <Logo id={s.provider} />
                  <h3>
                    {run.mode === 'relay' && i + 1 + '. '}
                    {display(s)}
                  </h3>
                </div>
                <span className={'status ' + item.status}>{stateNames[item.status]}</span>
              </div>
              {run.mode === 'relay' && (
                <p className="role">{s.instruction || fallback(i, run.steps.length)}</p>
              )}
              {item.status === 'running' && (
                <p className="waiting">
                  <i className="spinner" />
                  等待结果…
                </p>
              )}
              {item.error && <p className="error">{item.error}</p>}
              {item.output && (
                <>
                  <pre>{item.output}</pre>
                  <CopyButton text={item.output} />
                </>
              )}
            </article>
          )
        })}
      </div>
    </>
  )
}
