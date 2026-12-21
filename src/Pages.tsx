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
        <b>并行协作</b>
        　至少选择两个模型。工作台会按本机资源和渠道响应自动调整并发数。主模型分配不同视角，每个模型先提出方案，再阅读其他人的发言、回应质疑并改进方案。最后由主模型或你指定的模型检验汇总。
      </p>
      <p>
        <b>实时讨论</b>
        　每个模型先提交提案，有新观点时才回应。重复发言会被过滤。所有参与者明确同意同一版完整方案、没有新观点或达到上限时，交给检验模型收尾。跳过、失败和沉默都不算同意。
      </p>
      <p>
        <b>调用预算</b>　留空时按开场 1 次、每位模型 1 份提案和最多 1 至 3 次回应、检验 1
        次计算。也可指定更低的总次数。例如 9 个模型至少需要 11 次，填写 14 次就有 3
        次回应机会。表态、失败和手动回填也占用次数。这里统计的是调用次数，实际费用取决于各渠道用量。
      </p>
      <p>选择逐轮讨论时，各模型等齐上一轮回复后再讨论。选择「仅分工」时，各自的报告只交给检验模型。</p>
      <p>
        支持流式输出的接口会逐段显示公开答复，其他参与者只能读到已经完成的发言。Codex
        命令行等渠道在回复完成后整条显示，网页版仍需手动回填。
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
        实时讨论中可向上滚动查看先前的发言。结束后点「全部发言」可回看对话。逐轮讨论可在「模型交流记录」中按轮查看。接力进度可在「接力记录」中查看。点「导出」可保存原始任务、交流记录和结果。
      </p>
      <h2>常用组合、最近和历史记录</h2>
      <p>
        点「常用组合」旁的「＋」，选择执行模式和参与模型。并行协作可指定主模型、检验模型和讨论方式，接力可调整顺序和每棒预算。点组合旁的「…」可修改或删除。也可在任务页点「保存为常用组合」收藏当前配置。
      </p>
      <p>
        「最近」从本地历史中列出最近用过的 10
        种多模型搭配，自动去重。点击即可切换模型、模式、角色、讨论方式、调用预算或接力预算，保留输入框里的内容。点书签可加入常用组合，点叉号可从最近移除，不会删除任务。载入时不会自动执行任务。
      </p>
      <p>
        在侧栏点「搜索任务」，输入任务描述、模型名称或回答里的关键词，即可查找历史记录。在「历史记录」里点垃圾桶可删除单条，点分组标题旁的「清空」可删除全部。清空历史也会清空「最近」，常用组合会保留。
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
        附件正文会插入输入框。云端模型会收到任务内容，以及协作所需的提案、讨论发言、报告或接力成果。Open WebUI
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
  remove,
  create,
}: {
  runs: Run[]
  select: (r: Run) => void
  remove: (run?: Run) => void
  create: () => void
}) {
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
          <button className="danger" onClick={() => remove()}>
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
                    <button className="icon" aria-label="删除记录" onClick={() => remove(r)}>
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
    </div>
  )
}
