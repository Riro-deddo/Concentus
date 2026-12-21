import { useRef, useState } from 'react'
import { ArrowUpRight, Clock, FlaskConical, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { groupHistory, searchHistory } from '../shared/history-search.mjs'
import {
  category,
  display,
  modelName,
  runTitle,
  type Client,
  type Mode,
  type Step,
  type Provider,
  type Run,
} from './data'
import { Modal } from './ui'
import { ClientList } from './ClientList'
import { Accounts } from './Accounts'
import { Leaderboard } from './Leaderboard'
import type { Catalog } from './catalog'
import { WebAccounts } from './Web'
import { completionLabel } from './Results'
import './conversation.css'
import './history.css'

export { Results } from './Results'

const connectionLabels = [
  ['网页版', '网页版'],
  ['模型 API', 'API'],
  ['账号登录', '账号'],
  ['本机客户端', '客户端'],
] as const

type ConnectionProps = {
  mine?: boolean
  catalog?: Catalog
  change: (catalog: Catalog) => void
  clients: Client[]
  target?: Provider
  canLogin: boolean
  watching: boolean
  rescan: () => void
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
  return (
    <>
      <div className="line">
        <h1>模型连接</h1>
        <div className="model-refresh">
          {p.watching && <small title="页面在前台时自动检查本机客户端和本地模型">自动检测中</small>}
          <button
            className="outline"
            onClick={p.rescan}
            disabled={p.loading}
            title="刷新本机客户端和账号模型"
          >
            <RefreshCw className={p.loading ? 'spin' : ''} />
            {p.loading ? '刷新中' : '刷新'}
          </button>
        </div>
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
      {!p.loading && p.clients.length > 0 && (!p.catalog || !p.watching) && (
        <p className="error">本机服务仍在运行旧版本。请关闭旧服务并重新启动 Concentus，然后刷新页面。</p>
      )}
      {tab === '智能榜' ? (
        <Leaderboard {...p} />
      ) : !current ? (
        <p>{p.loading ? '正在检测连接…' : '未获取到连接信息，请刷新。'}</p>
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
        <ClientList {...p} clients={current.clients} />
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
    <div className="guide task-guide">
      <h1>使用指南</h1>
      <p>
        在侧栏点「我的模型」查看可用模型。回到「新建任务」输入要求，需要时点加号添加文本。选择模式和参与模型，再点发送箭头。确认前可以核对模型
        ID、调用渠道和次数。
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
      <p>离线演练只展示流程，不会调用模型或消耗额度。退出演练后恢复真实调用。</p>
      <h2>怎么分配任务</h2>
      <p>
        <b>单模型</b>　交给一个模型独立完成。使用官方客户端时可以留空模型 ID，沿用客户端的默认设置。
      </p>
      <p>
        <b>并行协作</b>　选择 2 至 6
        个模型并指定主模型。主模型先分工，再和其他模型同时完成各自的子任务。默认由主模型检验并汇总报告，也可以指定其他参与模型来检验。
        例如，选 2 个模型时，分工 1 次、执行 2 次、检验 1 次，合计最多 4 次调用。
      </p>
      <p>
        <b>并行对比</b>　让各模型独立回答同一个问题，便于并排比较。一个模型失败不影响其他模型。
      </p>
      <p>
        <b>模型接力</b>
        　排好顺序，设置每一棒的输出预算。模型完成任务就停止。预计输出达到预算的 85%
        左右且任务还没做完时，模型应交代进度和待办。
        下一棒会收到原始任务、已有成果和交接说明，接着往下写。若服务明确报告长度截断，工作台会保留已返回的内容并尝试续接。
      </p>
      <p>
        输出预算按 Token
        计算，无法据此判断账号余额或剩余上下文。支持输出限制的接口会设置上限，其他客户端和网页版依赖模型遵循提示。网页版需手动贴回完整回复，保留交接说明。
      </p>
      <p>
        在结果页展开「模型交流记录」或「接力记录」，可查看分工、各模型的报告或接力进度。点击「导出」保存原始任务和结果。
      </p>
      <h2>复用工作流和查找历史</h2>
      <p>
        在新建任务或结果页点「保存为工作流」，给常用的提示词和模型组合起个名字。下次从侧栏「工作流」中选择，就能恢复模式、参与模型、分工设置或接力预算。载入后可以修改，任务不会自动执行。
      </p>
      <p>
        在侧栏点「搜索任务」，输入任务描述、模型名称或回答里的关键词，即可查找历史记录。工作流和历史记录都保存在当前浏览器里，清空历史不会删除工作流。
      </p>
      <h2>模型与账号</h2>
      <p>
        <b>模型库</b>　默认每日更新。智能榜选取有评分的前 30 款，默认评分来自 OpenRouter 收录的 Artificial
        Analysis 数据，覆盖范围可能与官网不同。可在「同步设置」中连接个人评分密钥，或关闭联网更新。
      </p>
      <p>
        <b>选模策略</b>
        　在任务页的模型选择菜单里添加模型，或打开模型设置。支持固定版本、跟随最新、智能优选、性价比优先或国内优先。以确认页显示的模型
        ID 和渠道为准。
      </p>
      <p>
        <b>客户端</b>　点「安装」查看官方安装步骤，点「登录」在官方客户端授权。Ollama
        只需启动服务并下载本地模型。
      </p>
      <p>
        <b>网页版</b>
        　在常用浏览器打开官网并登录。下次使用相同的浏览器个人资料时，官网会沿用仍有效的登录状态。和声不会读取密码、Cookie
        或网页内容。
        执行时点击「复制任务并打开官网」，在官网粘贴并发送，复制回答回到和声，核对后提交。要自动收发，请用对应的
        API Key。
      </p>
      <p>
        <b>API</b>　到服务商官网获取 API Key，确认模型
        ID。密钥仅保留在本机服务内存中，首次执行成功后显示「已连接」。更换密钥前先断开连接。关闭网页不会停止服务。
      </p>
      <p>
        <b>账号</b>　华为云盘古 IAM 子用户或本机 Open WebUI
        可以用账号密码登录。密码仅用于换取会话，本机最多保留会话 15 分钟。请勿输入其他网站的密码。
      </p>
      <h2>数据与额度</h2>
      <p>
        附件正文会插入输入框。云端模型会收到任务内容，以及协作所需的分工、报告或接力成果。Open WebUI
        也可能将内容发给云端。每次调用都可能消耗额度或产生费用。
      </p>
      <p>
        本机同一时间运行一个任务。手动步骤会等待你回填，每次自动调用最长等待 5
        分钟。在执行页点停止，或关闭、刷新页面即可中止任务。已发出的内容无法撤回。 历史记录最多保留最近 20
        条，空间不足时会更早移除旧记录。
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

const recentTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'short' })
const olderTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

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
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const { matches, excerpts } = searchHistory(runs, query, (run) => [
    runTitle(run),
    run.demo ? '离线演练' : '',
    ...run.steps.map(modelName),
    ...run.steps.map(display),
  ])
  function clearQuery() {
    setQuery('')
    field.current?.focus()
  }
  return (
    <div className="task-history">
      <div className="line">
        <h1>搜索任务</h1>
        {runs.length > 0 && !query.trim() && (
          <button className="danger" onClick={() => set('*')}>
            <Trash2 />
            清空历史
          </button>
        )}
      </div>
      {runs.length ? (
        <>
          <div className="history-search" role="search">
            <Search />
            <input
              ref={field}
              type="search"
              autoFocus
              autoComplete="off"
              placeholder="搜索任务、模型或回答"
              aria-label="搜索任务、模型或回答"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="icon" aria-label="清除搜索" onClick={clearQuery}>
                <X />
              </button>
            )}
          </div>
          <small role="status">
            {query.trim() ? '找到 ' + matches.length + ' 条记录' : '仅保存在当前浏览器，最多保留最近 20 条。'}
          </small>
          {groupHistory(matches).map(({ label, runs: entries }) => (
            <section key={label}>
              <h2>{label}</h2>
              {entries.map((r) => {
                const excerpt = excerpts.get(r)
                return (
                  <div className="history-row" key={r.id}>
                    <button className="history-item" onClick={() => select(r)}>
                      <b>{r.prompt}</b>
                      {excerpt && (
                        <small className="history-excerpt">
                          {excerpt.before}
                          <mark>{excerpt.match}</mark>
                          {excerpt.after}
                        </small>
                      )}
                      <small>
                        {(label === '更早' ? olderTime : recentTime).format(r.time)} ·{' '}
                        {r.demo && '离线演练 · '}
                        {runTitle(r)} · {r.steps.map(modelName).join(' / ')}
                      </small>
                      <span>{completionLabel(r)}</span>
                    </button>
                    <button className="icon" aria-label="删除记录" onClick={() => set(r.id)}>
                      <Trash2 />
                    </button>
                  </div>
                )
              })}
            </section>
          ))}
          {!matches.length && (
            <div className="empty">
              <Search />
              <h3>没有找到相关任务</h3>
              <button className="text" onClick={clearQuery}>
                查看全部记录
              </button>
            </div>
          )}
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
    </div>
  )
}
