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
  category,
  display,
  exportRun,
  fallback,
  isWeb,
  labels,
  rankedModel,
  sources,
  stateNames,
  statuses,
  type Client,
  type Mode,
  type Step,
  type Provider,
  type Run,
} from './data'
import { Logo, Modal } from './ui'
import { ModelLogo } from './ModelLogo'
import { Accounts } from './Accounts'
import { Leaderboard } from './Leaderboard'
import type { Catalog } from './catalog'
import { WebAccounts, WebReply, type Replies } from './Web'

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

const connectionLabels = [
  ['网页版', '网页版'],
  ['模型 API', 'API'],
  ['账号登录', '账号'],
  ['本机客户端', '客户端'],
] as const

type ConnectionProps = {
  catalog?: Catalog
  change: (catalog: Catalog) => void
  clients: Client[]
  target?: Provider
  canLogin: boolean
  refresh: () => void
  loading: boolean
  use: (id: Provider) => void
  webGroup: (mode: 'parallel' | 'relay') => void
  useRanked: (steps: Step[], mode: Mode) => void
  update: (client: Client) => void
  demo: () => void
  notify: (msg: string) => void
}
export function Connections(p: ConnectionProps) {
  const [tab, setTab] = useState<ReturnType<typeof category> | '智能榜'>(
    p.target ? category(p.target) : '智能榜',
  )
  const sections = connectionLabels
    .map(([label, shortLabel]) => ({
      label,
      shortLabel,
      clients: p.clients.filter((c) => category(c.id) === label),
    }))
    .filter((s) => s.clients.length)
  const current = sections.find((s) => s.label === tab) ?? sections[0]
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
      <div className="connect-tabs" role="group" aria-label="连接方式">
        <button aria-pressed={tab === '智能榜'} onClick={() => setTab('智能榜')}>
          模型库
        </button>
        {sections.map(({ label, shortLabel }) => (
          <button key={label} title={label} aria-pressed={tab === label} onClick={() => setTab(label)}>
            {shortLabel}
          </button>
        ))}
      </div>
      {!p.loading && p.clients.length > 0 && !p.catalog && (
        <p className="error">本机服务仍在运行旧版本。请关闭旧服务并重新启动 Concentus，然后刷新页面。</p>
      )}
      {tab === '智能榜' ? (
        <Leaderboard {...p} />
      ) : !current ? (
        <p>{p.loading ? '正在检测连接…' : '未获取到连接信息，请重新检测。'}</p>
      ) : current.label === '网页版' ? (
        <WebAccounts {...p} />
      ) : current.label !== '本机客户端' ? (
        <Accounts
          key={current.label}
          {...p}
          clients={current.clients}
          showClients={() => setTab('本机客户端')}
        />
      ) : (
        <>
          <p>使用本机官方客户端已有的登录状态。登录完成后点击「重新检测」。</p>
          <div className="connection-list">
            {current.clients.map((c) => {
              const s = sources[c.id]
              if (!('command' in s)) return null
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
        </>
      )}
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
        <b>网页版</b>
        　请在常用浏览器中打开和声，点击「打开官网」并登录。下次使用同一浏览器个人资料时，官网会沿用仍有效的登录状态。和声不会获取密码、Cookie
        或网页内容。
      </p>
      <p>
        选用网页版后，执行时点击「复制任务并打开官网」，在官网粘贴并发送，复制回答回到和声，核对后提交。接力时会自动整理下一棒任务。要自动收发，请用对应的
        API Key。
      </p>
      <p>
        打开「模型连接」，选一种方式接入，再点「选用」。也可在任务页点「添加模型」，给同一账号配置不同的模型
        ID。
      </p>
      <p>
        <b>模型库</b>　每日更新模型目录，智能榜选取有评分的前 30 款。默认评分来自 OpenRouter 收录的 Artificial
        Analysis 数据，覆盖范围可能与官网不同。可在「同步设置」中连接个人评分密钥，或关闭联网更新。选择 1 至 6
        款模型，按勾选顺序接力或并行对比。
      </p>
      <p>
        <b>选模策略</b>
        　点任务页模型卡的下拉箭头，可切换固定版本、跟随最新、智能优选、性价比优先或国内优先。以确认页显示的模型
        ID 和渠道为准。任务沿用所选服务的推理设置。
      </p>
      <p>
        <b>API</b>　到服务商官网获取 API Key，确认模型
        ID。密钥仅保留在本机服务内存中，首次执行成功后显示「已连接」。需要换密钥时先断开连接。关闭网页不会停止服务。
      </p>
      <p>
        <b>账号</b>　使用华为云盘古 IAM 子用户或本机 Open WebUI
        的账号密码。密码仅用于换取会话，本机最多保留会话 15 分钟。请勿输入其他网站的密码。
      </p>
      <p>
        <b>客户端</b>　使用本机的 Codex 等官方客户端登录，重新检测后即可选用。Ollama 可调用本机已下载的模型。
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
        添加文件会把正文插入输入框。云端模型会收到任务内容，接力时还会收到上一棒输出。Open WebUI
        也可能将内容发给云端。每个选中项会单独调用一次，可能消耗额度或产生费用。
      </p>
      <p>
        本机同一时间运行一个任务，手动步骤可等待你回填，自动步骤最长 5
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
                  {r.steps.map((s) => rankedModel(s)?.name || sources[s.provider].name).join(' / ')}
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
  ...replies
}: {
  run: Run
  active: boolean
  stop: () => void
  edit: () => void
} & Replies) {
  const count = run.results.filter((r) => r.status === 'done').length
  const waiting = run.results.some((r) => r.status === 'handoff')
  return (
    <>
      <div className="line">
        <h1>
          {active
            ? waiting
              ? run.steps.some((s) => s.provider === 'museManual')
                ? '等待回填回复'
                : '等待网页回复'
              : '正在执行'
            : '执行结果'}
        </h1>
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
      <div
        className={
          'outputs ' +
          run.mode +
          (run.steps.length === 3 && run.steps.every((s) => isWeb(s.provider) && s.provider !== 'museManual')
            ? ' web-trio'
            : '')
        }
        aria-live="polite"
      >
        {run.results.map((item, i) => {
          const s = run.steps[i]
          return (
            <article key={i}>
              <div className="line">
                <div className="name">
                  <ModelLogo model={s} />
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
              {active && item.status === 'handoff' && item.webPrompt && isWeb(s.provider) && (
                <WebReply
                  {...replies}
                  index={i}
                  provider={s.provider}
                  prompt={item.webPrompt}
                  next={run.mode === 'relay' ? run.steps[i + 1] : undefined}
                />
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
