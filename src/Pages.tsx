import { locale, systemText, t } from './i18n'
import { useRef, useState } from 'react'
import {
  ArrowUpRight,
  Boxes,
  Cable,
  CircleUserRound,
  Clock,
  FlaskConical,
  Globe,
  Monitor,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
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
  ['网页版', '网页版', Globe],
  ['模型 API', 'API', Cable],
  ['账号登录', '账号', CircleUserRound],
  ['本机客户端', '客户端', Monitor],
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
    .map(([label, shortLabel, Icon]) => ({
      label,
      shortLabel,
      Icon,
      clients: p.clients.filter((c) => category(c.id) === label),
    }))
    .filter((s) => s.clients.length)
  const current = sections.find((s) => s.label === tab) ?? sections[0]
  return (
    <>
      <div className="line connect-heading">
        <h1>{t('模型连接', 'Connections')}</h1>
        <div className="model-refresh">
          {p.watching && (
            <small
              title={t(
                '页面在前台时自动检查本机客户端和本地模型',
                'Check for local clients and models while this page is visible',
              )}
            >
              {t('自动检测中', 'Auto-detecting')}
            </small>
          )}
          <button
            className="outline"
            onClick={p.rescan}
            disabled={p.loading}
            title={t('刷新本机客户端和账号模型', 'Refresh clients and account models')}
          >
            <RefreshCw className={p.loading ? 'spin' : ''} />
            {p.loading ? t('刷新中', 'Refreshing') : t('刷新', 'Refresh')}
          </button>
        </div>
      </div>
      <div className="connect-tabs" role="group" aria-label={t('连接方式', 'Connection types')}>
        <button aria-pressed={tab === '智能榜'} onClick={() => setTab('智能榜')}>
          <Boxes />
          {t('模型库', 'Model library')}
        </button>
        {sections.map(({ label, shortLabel, Icon }) => (
          <button
            key={label}
            title={systemText(label)}
            aria-pressed={tab === label}
            onClick={() => setTab(label)}
          >
            <Icon />
            {systemText(shortLabel)}
          </button>
        ))}
      </div>
      {!p.loading && p.clients.length > 0 && (!p.catalog || !p.watching) && (
        <p className="error">
          {t(
            '本机服务仍在运行旧版本。请关闭旧服务并重新启动 Concentus，然后刷新页面。',
            'An older local service is running. Stop it, restart Concentus and refresh this page.',
          )}
        </p>
      )}
      {tab === '智能榜' ? (
        <Leaderboard {...p} />
      ) : !current ? (
        <p>
          {p.loading
            ? t('正在检测连接…', 'Checking connections…')
            : t('未获取到连接信息，请刷新。', 'No connection details available. Try refreshing.')}
        </p>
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
        {t('离线演练', 'Offline demo')}
      </button>
    </>
  )
}

export function Guide({ connect, demo }: { connect: () => void; demo: () => void }) {
  return (
    <div className="guide task-guide">
      <h1>{t('使用指南', 'Guide')}</h1>
      <p>
        {t(
          '在侧栏点「我的模型」查看可用模型。回到「新建任务」输入要求，需要时点回形针添加文本。选择模式和参与模型，再点发送箭头。确认前可以核对模型 ID、调用渠道和次数。',
          'Open My models in the sidebar to see what is available. In New task, enter a prompt and use the paperclip to add text files. Choose a mode and models, then click the send arrow. Review the model IDs, providers and call counts before confirming.',
        )}
      </p>
      <p>
        {t(
          '点页面右上角的 English 或在「设置」中切换界面语言。不会改写已保存的任务、回答或正在执行的任务。',
          'Switch languages in Settings or use 中文 in the top right. This does not change saved prompts, replies or tasks in progress.',
        )}
      </p>
      <div className="actions">
        <button className="primary" onClick={connect}>
          {t('模型连接', 'Connections')}
        </button>
        <button className="outline" onClick={demo}>
          <FlaskConical />
          {t('离线演练', 'Offline demo')}
        </button>
      </div>
      <p>
        {t(
          '离线演练只展示流程，不会调用模型或消耗额度。退出演练后恢复真实调用。',
          'The offline demo walks through the process without calling models or using credits. Leaving demo mode enables real calls again.',
        )}
      </p>
      <h2>{t('怎么分配任务', 'Choose a mode')}</h2>
      <p>
        <b>{t('单模型', 'Single')}</b>{' '}
        {t(
          '交给一个模型独立完成。使用官方客户端时可以留空模型 ID，沿用客户端的默认设置。',
          'One model handles the task. Leave the model ID blank to use the official client’s default model.',
        )}
      </p>
      <p>
        <b>{t('并行协作', 'Team')}</b>{' '}
        {t(
          '至少选择两个模型。工作台会按本机资源和渠道响应自动调整并发数。主模型分配不同视角，每个模型先提出方案，再阅读其他人的发言、回应质疑并改进方案。最后由主模型或你指定的模型检验汇总。',
          'Choose at least two models. Concurrency adjusts to local resources and provider responses. The lead assigns a perspective to each participant. They propose and refine ideas, then the lead or your chosen reviewer checks the final answer.',
        )}
      </p>
      <p>
        <b>{t('实时讨论', 'Live discussion')}</b>{' '}
        {t(
          '每个模型先提交提案，有新观点时才回应。重复发言会被过滤。所有参与者明确同意同一版完整方案、没有新观点或达到上限时，交给检验模型收尾。跳过、失败和沉默都不算同意。',
          'Models offer a proposal, then reply only when they have something new to add. Duplicate text is filtered. Review starts when everyone explicitly agrees on the same complete record, no one has new ideas or a limit is reached. Silence, skips and errors never count as agreement.',
        )}
      </p>
      <p>
        {t(
          '在并行对比或团队任务结束后，点「查看差异」可任选两份成功的回答对照原文。点「原文」查看 Markdown 源码，复制和导出保留原文。',
          'After a Compare or Team task, choose “Show changes” to compare any two completed answers locally. Choose “Original” to read the Markdown source. Copy and export preserve the original.',
        )}
      </p>
      <p>
        <b>{t('匿名互评', 'Blind review')}</b>{' '}
        {t(
          '主模型先定标准。每个模型独立作答，再评审其他人的答案，最后由检验模型整合。两位模型最多调用 6 次，每增加一位最多增加 2 次。代号每次随机分配，原文可能暴露身份，网页端请为每一步新建对话。',
          'The lead sets criteria. Each model writes independently and reviews only the others’ answers. The final reviewer combines the findings. Two models use up to six calls. Each additional model adds up to two. Labels are randomized. Text can reveal identity, so use a fresh web chat for each step.',
        )}
      </p>
      <p>
        <b>{t('调用预算', 'Call budget')}</b>{' '}
        {t(
          '留空时按开场 1 次、每位模型 1 份提案和最多 1 至 3 次回应、检验 1 次计算。也可指定更低的总次数。例如 9 个模型至少需要 11 次，填写 14 次就有 3 次回应机会。表态、失败和手动回填也占用次数。这里统计的是调用次数，实际费用取决于各渠道用量。',
          'Leave this blank to allow one opening, a proposal per model, one to three reply slots per model, plus a final review. Nine models require at least 11 calls. A budget of 14 allows three additional replies. Votes, failed calls and manual replies count. Actual charges depend on provider usage.',
        )}
      </p>
      <p>
        {t(
          '选择逐轮讨论时，各模型等齐上一轮回复后再讨论。选择「仅分工」时，各自的报告只交给检验模型。',
          'In rounds, everyone waits for the previous round to finish. In assignment-only mode, only the reviewer receives the individual reports.',
        )}
      </p>
      <p>
        {t(
          '支持流式输出的接口会逐段显示公开答复，其他参与者只能读到已经完成的发言。Codex 命令行等渠道在回复完成后整条显示，网页版仍需手动回填。',
          'Supported APIs stream public text as it arrives. Participants see completed messages only. Some clients, including Codex CLI, show the full reply when complete. Web apps require you to paste replies manually.',
        )}
      </p>
      <p>
        <b>{t('并行对比', 'Compare')}</b>{' '}
        {t(
          '让各模型独立回答同一个问题，便于并排比较。一个模型失败不影响其他模型。',
          'Models answer independently so you can compare their responses side by side. A failure does not stop the other models.',
        )}
      </p>
      <p>
        <b>{t('模型接力', 'Relay')}</b>{' '}
        {t(
          '排好顺序，设置每一棒的输出预算。模型完成任务就停止。预计输出达到预算的 85% 左右且任务还没做完时，模型应交代进度和待办。 下一棒会收到原始任务、已有成果和交接说明，接着往下写。若服务明确报告长度截断，工作台会保留已返回的内容并尝试续接。',
          'Choose the order and output budget for each leg. The relay stops when the task is complete. If work remains near 85% of the budget, the model should leave progress notes and next steps. The next model receives the original task, draft and handoff. An explicit provider cutoff can also trigger a handoff.',
        )}
      </p>
      <p>
        {t(
          '输出预算按 Token 计算，无法据此判断账号余额或剩余上下文。支持输出限制的接口会设置上限，其他客户端和网页版依赖模型遵循提示。网页版需手动贴回完整回复，保留交接说明。',
          'The output budget counts tokens. It cannot determine your remaining account credit or context window. Supported APIs enforce the limit. Other clients and websites rely on the model following instructions. Paste the full web reply, including handoff notes.',
        )}
      </p>
      <p>
        {t(
          '实时讨论中可向上滚动查看先前的发言。结束后点「全部发言」可回看对话。逐轮讨论可在「模型交流记录」中按轮查看。接力进度可在「接力记录」中查看。点「导出」可保存原始任务、交流记录和结果。',
          'Scroll up to read earlier messages. Open Transcript to review a live discussion, Discussion log for individual rounds, or Relay log for progress between models. Export saves your task, discussion and results.',
        )}
      </p>
      <h2>{t('常用组合、最近和历史记录', 'Presets, recent setups and history')}</h2>
      <p>
        {t(
          '点「常用组合」旁的「＋」，选择执行模式和参与模型。并行协作可指定主模型、检验模型和讨论方式，接力可调整顺序和每棒预算。点组合旁的「…」可修改或删除。也可在任务页点「保存为常用组合」收藏当前配置。',
          'Use the plus button beside Presets to choose a mode and models. For Team, select the lead, reviewer and discussion style. For Relay, set the order and token budget. Use the menu beside a preset to edit or delete it. You can also save the current setup from the task page.',
        )}
      </p>
      <p>
        {t(
          '「最近」从本地历史中列出最近用过的 10 种多模型搭配，自动去重。点击即可切换模型、模式、角色、讨论方式、调用预算或接力预算，保留输入框里的内容。点书签可加入常用组合，点叉号可从最近移除，不会删除任务。载入时不会自动执行任务。',
          'Recent shows the last ten distinct multi-model setups from your local history. Choose one to restore the models, roles, mode and budget without replacing your prompt or starting a task. Use the bookmark to save a preset or the × to remove a setup without deleting a task.',
        )}
      </p>
      <p>
        {t(
          '在侧栏点「搜索任务」，输入任务描述、模型名称或回答里的关键词，即可查找历史记录。在「历史记录」里点垃圾桶可删除单条，点分组标题旁的「清空」可删除全部。清空历史也会清空「最近」，常用组合会保留。',
          'Use Search tasks to find a prompt, model or keyword in a reply. The trash icon deletes a single task. Clearing history also clears Recent but keeps your presets.',
        )}
      </p>
      <h2>{t('模型与账号', 'Models and accounts')}</h2>
      <p>
        <b>{t('模型库', 'Model library')}</b>{' '}
        {t(
          '默认每日更新。智能榜选取有评分的前 30 款，默认评分来自 OpenRouter 收录的 Artificial Analysis 数据，覆盖范围可能与官网不同。可在「同步设置」中连接个人评分密钥，或关闭联网更新。',
          'The library updates daily by default. The leaderboard lists the 30 highest-scoring models with available scores. OpenRouter supplies Artificial Analysis data by default. Coverage may differ from the official site. Add your own scoring key or turn off updates in sync settings.',
        )}
      </p>
      <p>
        <b>{t('选模策略', 'Model selection')}</b>{' '}
        {t(
          '在任务页的模型选择菜单里添加模型，或打开模型设置。支持固定版本、跟随最新、智能优选、性价比优先或国内优先。以确认页显示的模型 ID 和渠道为准。',
          'Add or edit a model from the model picker. Choose a fixed version, follow the latest version, or prioritize intelligence, value or China-based providers. Check the exact model ID and provider before running.',
        )}
      </p>
      <p>
        <b>{t('客户端', 'Clients')}</b>{' '}
        {t(
          '点「安装」查看官方安装步骤，点「登录」在官方客户端授权。Ollama 只需启动服务并下载本地模型。',
          'Choose Install for official instructions or Sign in to authorize the client. For Ollama, start the service and download a local model.',
        )}
      </p>
      <p>
        <b>{t('网页版', 'Web apps')}</b>{' '}
        {t(
          '在常用浏览器打开官网并登录。下次使用相同的浏览器个人资料时，官网会沿用仍有效的登录状态。和声不会读取密码、Cookie 或网页内容。 执行时点击「复制任务并打开官网」，在官网粘贴并发送，复制回答回到和声，核对后提交。要自动收发，请用对应的 API Key。',
          'Sign in on the official website in your usual browser profile. The site can reuse your active session. Concentus does not read passwords, cookies or web pages. Choose “Copy task and open website”, paste and send, then paste the full reply back here. Use an API key for automatic calls.',
        )}
      </p>
      <p>
        <b>API</b>{' '}
        {t(
          '到服务商官网获取 API Key，确认模型 ID。密钥仅保留在本机服务内存中，首次执行成功后显示「已连接」。更换密钥前先断开连接。关闭网页不会停止服务。',
          'Get an API key from the provider and check the model ID. The local service keeps the key in memory and marks the connection as active after the first successful call. Disconnect before changing keys. Closing the page does not stop the service.',
        )}
      </p>
      <p>
        <b>{t('账号', 'Accounts')}</b>{' '}
        {t(
          '华为云盘古 IAM 子用户或本机 Open WebUI 可以用账号密码登录。密码仅用于换取会话，本机最多保留会话 15 分钟。请勿输入其他网站的密码。',
          'Use a Huawei Cloud IAM sub-user or a local Open WebUI account. Passwords are exchanged for sessions that are kept locally for up to 15 minutes. Never enter passwords for other websites.',
        )}
      </p>
      <h2>{t('数据与额度', 'Data and usage')}</h2>
      <p>
        {t(
          '输入框只估算原始任务的 Token 数。结果页的「Token 用量」按模型列出渠道上报的输入和输出。部分渠道不提供用量，账号余额和费用请以服务商为准。',
          'The input estimate covers your prompt only. Expand Token usage in Results to see input and output by model when reported. Check your provider for remaining credit and fees.',
        )}
      </p>
      <p>
        {t(
          '接力每完成一次交接，浏览器就把已有正文和进度存入本机历史。中断后，打开这条记录，点「继续接力」，核对下一棒并确认。已完成的步骤不会重跑。正在生成且尚未交接的文字无法恢复。',
          'After each handoff, the browser saves the draft and progress in local history. Open an interrupted task, choose Resume relay and confirm the next model. Completed steps are skipped. Text still being generated at interruption cannot be restored.',
        )}
      </p>
      <p>
        {t(
          '附件正文会插入输入框。云端模型会收到任务内容，以及协作所需的提案、讨论发言、报告或接力成果。Open WebUI 也可能将内容发给云端。每次调用都可能消耗额度或产生费用。',
          'Text files are inserted into the prompt. Cloud models receive the task and any proposals, messages, reports or drafts they need. Open WebUI may forward content to cloud providers. Each call may use credits or incur charges.',
        )}
      </p>
      <p>
        {t(
          '本机同一时间运行一个任务。手动步骤会等待你回填，每次自动调用最长等待 5 分钟。在执行页点停止，或关闭、刷新页面即可中止任务。已发出的内容无法撤回。 历史记录最多保留最近 20 条，空间不足时会更早移除旧记录。',
          'The local service runs one task at a time. Manual steps wait for a reply. Each automatic call times out after five minutes. Stop the task from Results, or close or refresh the page. Content already sent cannot be recalled. History stores the last 20 tasks or fewer if space runs low.',
        )}
      </p>
      <p>
        <a className="text" href="https://github.com/Riro-deddo/Concentus" target="_blank" rel="noreferrer">
          {t('Concentus · 和声', 'Concentus')} <ArrowUpRight />
        </a>
        　Riro-deddo　·　MITNC-1.0
      </p>
    </div>
  )
}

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
  const recentTime = new Intl.DateTimeFormat(locale(), { timeStyle: 'short' })
  const olderTime = new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' })
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const { matches, excerpts } = searchHistory(runs, query, (run) => [
    runTitle(run),
    run.demo ? t('离线演练', 'Offline demo') : '',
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
        <h1>{t('搜索任务', 'Search tasks')}</h1>
        {runs.length > 0 && !query.trim() && (
          <button className="danger" onClick={() => remove()}>
            <Trash2 />
            {t('清空历史', 'Clear history')}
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
              placeholder={t('搜索任务、模型或回答', 'Search tasks, models or replies')}
              aria-label={t('搜索任务、模型或回答', 'Search tasks, models or replies')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="icon" aria-label={t('清除搜索', 'Clear search')} onClick={clearQuery}>
                <X />
              </button>
            )}
          </div>
          <small role="status">
            {query.trim()
              ? t('找到 ', 'Found ') +
                matches.length +
                t(' 条记录', matches.length === 1 ? ' task' : ' tasks')
              : t(
                  '仅保存在当前浏览器，最多保留最近 20 条。',
                  'Only the last 20 tasks are stored in this browser.',
                )}
          </small>
          {groupHistory(matches).map(({ label, runs: entries }) => (
            <section key={label}>
              <h2>{systemText(label)}</h2>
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
                        {r.demo && t('离线演练 · ', 'Offline demo · ')}
                        {runTitle(r)} · {r.steps.map(modelName).join(' / ')}
                      </small>
                      <span>{completionLabel(r)}</span>
                    </button>
                    <button
                      className="icon"
                      aria-label={t('删除记录', 'Delete task')}
                      onClick={() => remove(r)}
                    >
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
              <h3>{t('没有找到相关任务', 'No matching tasks')}</h3>
              <button className="text" onClick={clearQuery}>
                {t('查看全部记录', 'Show all tasks')}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="empty">
          <Clock />
          <h3>{t('还没有执行记录', 'No tasks yet')}</h3>
          <button className="text" onClick={create}>
            {t('新建任务', 'New task')}
          </button>
        </div>
      )}
    </div>
  )
}
