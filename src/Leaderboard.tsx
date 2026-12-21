import { useState } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  KeyRound,
  Search,
  Split,
  Workflow,
  ArrowRight,
  X,
} from 'lucide-react'
import board from '../shared/leaderboard.json'
import {
  available,
  isCloud,
  sources,
  clientsByProvider,
  type Provider,
  type Client,
  type Step,
  type Mode,
} from './data'
import { Logo } from './ui'
import { AuthForm } from './Accounts'

export const rankCount = board.models.length
const ranked = board.models.map((model, index) => ({
  ...model,
  rank: index + 1,
  provider: model.provider as Provider,
}))
const linkProps = { target: '_blank', rel: 'noopener noreferrer' }
type Props = {
  clients: Client[]
  refresh: () => void
  update: (client: Client) => void
  notify: (message: string) => void
  useRanked: (steps: Step[], mode: Mode) => void
}

export function Leaderboard({ clients, refresh, update, notify, useRanked }: Props) {
  const [query, search] = useState('')
  const [connected, filter] = useState(false)
  const [unified, routeAll] = useState(false)
  const [routes, setRoutes] = useState<Record<string, Provider>>({})
  const [selection, setSelection] = useState<string[]>([])
  const [editing, edit] = useState<Client | null>(null)
  const find = (id: Provider) => clients.find((c) => c.id === id)
  const rows = ranked.map((m) => {
    const native = (clientsByProvider[m.provider] ?? []).filter((id) => available(find(id)))
    const choices = [m.provider, ...native]
    if (m.router && m.provider !== 'openrouter') choices.push('openrouter')
    const chosen = routes[m.slug]
    // A key configured for another row never changes an existing selection.
    const provider =
      unified && m.router
        ? 'openrouter'
        : (chosen ??
          (available(find(m.provider))
            ? m.provider
            : (native.find((id) => find(id)?.status === 'ready') ?? m.provider)))
    if (!choices.includes(provider)) choices.push(provider)
    const model = provider === 'openrouter' ? m.router : m.model
    const client = find(provider)
    const manual = provider === 'museManual'
    const ready = !!available(client)
    return { ...m, choices, client, ready, manual, step: { provider, model, instruction: '' } }
  })
  const filtered = rows.filter(
    (m) =>
      (!connected || (m.ready && !m.manual && m.client?.status !== 'installed')) &&
      [m.name, m.model, m.router, sources[m.provider].name, sources[m.step.provider].name, m.rank.toString()]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const selected = selection.map((slug) => rows.find((m) => m.slug === slug)!)
  const pending = selected.filter((m) => !m.ready).length
  function setRoute(slug: string, provider: Provider) {
    setRoutes((old) => ({ ...old, [slug]: provider }))
  }
  function toggle(row: (typeof rows)[number]) {
    if (selection.includes(row.slug)) return setSelection((ids) => ids.filter((id) => id !== row.slug))
    if (selection.length >= 6) return notify('一次最多选择 6 款模型。')
    if (!unified) setRoute(row.slug, row.step.provider)
    setSelection((ids) => [...ids, row.slug])
  }
  function configure(client: Client, model: string) {
    edit({ ...client, models: [...new Set([model, ...client.models])] })
  }
  function submit(mode: Mode) {
    useRanked(
      selected.map((m) => m.step),
      mode,
    )
  }
  return (
    <div className="leaderboard">
      <div className="rank-intro">
        <div>
          <a href={board.source} {...linkProps}>
            Artificial Analysis <ArrowUpRight />
          </a>
          <strong>综合智能指数</strong>
          <time dateTime={board.date}>{board.date} 快照</time>
        </div>
        <small>分数对应榜单评测档位。执行时沿用所选服务的推理设置，实际权限和费用以账号为准。</small>
      </div>
      <div className="rank-tools">
        <label className="rank-search">
          <Search />
          <input
            type="search"
            aria-label="搜索模型或厂商"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="搜索模型或厂商"
          />
        </label>
        <button
          type="button"
          className="rank-filter"
          aria-pressed={connected}
          onClick={() => filter(!connected)}
        >
          <span>{connected && <Check />}</span>仅看已配置
        </button>
        <label className="rank-unify">
          <input type="checkbox" checked={unified} onChange={(e) => routeAll(e.target.checked)} />
          <i />
          统一用 OpenRouter
        </label>
      </div>
      {unified && (
        <div className="rank-disclosure">
          <span>
            29 款模型可共用一把 OpenRouter 密钥。任务将通过该第三方平台转发。Wonder Full 仍需手动回填。
          </span>
          {find('openrouter') && !available(find('openrouter')) && (
            <button className="text" onClick={() => configure(find('openrouter')!, rows[0].router)}>
              配置密钥
            </button>
          )}
        </div>
      )}
      <div className="rank-list">
        <div className="rank-grid rank-header" aria-hidden="true">
          <span>排名</span>
          <span>模型</span>
          <span>智能指数</span>
          <span>调用渠道</span>
          <span>连接</span>
          <span>选择</span>
        </div>
        {filtered.map((m) => {
          const { slug, rank, name, client, step, manual, ready } = m
          const index = selection.indexOf(slug)
          const picked = index !== -1
          const routeName = manual ? 'Muse Code' : sources[step.provider].name
          const note = manual
            ? '订阅专享 · 手动回填'
            : step.provider === 'subq'
              ? '需提前体验权限'
              : m.provider === 'deepseek' && step.provider === 'deepseek'
                ? '官方滚动别名'
                : m.provider === 'openrouter'
                  ? '第三方 API'
                  : ''
          return (
            <article
              key={slug}
              className={'rank-grid rank-row' + (picked ? ' picked' : '')}
              aria-label={name}
            >
              <span className="rank-no">{String(rank).padStart(2, '0')}</span>
              <div className="rank-model">
                <Logo id={m.provider === 'openrouter' ? 'meta' : m.provider} />
                <div>
                  <a
                    href={'https://artificialanalysis.ai/models/' + slug}
                    {...linkProps}
                    title="查看评测详情"
                  >
                    {name}
                    <ArrowUpRight />
                  </a>
                  <small title={step.model}>
                    {[m.effort, note].filter(Boolean).join(' · ') || step.model}
                  </small>
                </div>
              </div>
              <div className="rank-score">
                <b>{m.score}</b>
                <span aria-hidden="true">
                  <i style={{ width: (100 * m.score) / ranked[0].score + '%' }} />
                </span>
              </div>
              <div className="rank-channel" title={step.model}>
                {m.choices.length > 1 && !unified ? (
                  <>
                    <select
                      aria-label={name + ' 调用渠道'}
                      value={step.provider}
                      onChange={(e) => setRoute(slug, e.target.value as Provider)}
                    >
                      {m.choices.map((id) => (
                        <option value={id} key={id}>
                          {sources[id].name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown />
                  </>
                ) : (
                  <span>{routeName}</span>
                )}
              </div>
              <div className="rank-access">
                {manual ? (
                  <a className="text" href={sources.museManual.url} {...linkProps}>
                    订阅说明
                    <ArrowUpRight />
                  </a>
                ) : ready ? (
                  <span className="rank-ready">
                    <i />
                    {client?.status === 'configured'
                      ? '已配置'
                      : client?.status === 'installed'
                        ? '已安装'
                        : '已连接'}
                  </span>
                ) : client && isCloud(step.provider) ? (
                  <button
                    className="text"
                    aria-label={'配置 ' + name}
                    onClick={() => configure(client, step.model)}
                  >
                    <KeyRound />
                    配置
                  </button>
                ) : (
                  <span>未连接</span>
                )}
              </div>
              <button
                aria-label={'选择 ' + name}
                aria-pressed={picked}
                className="rank-pick"
                onClick={() => toggle(m)}
              >
                {picked && index + 1}
              </button>
            </article>
          )
        })}
        {!filtered.length && (
          <div className="rank-empty">
            没有符合条件的模型。
            <button
              className="text"
              onClick={() => {
                filter(false)
                search('')
              }}
            >
              显示全部
            </button>
          </div>
        )}
      </div>
      <small className="rank-footer">同分时保留官网顺序。可选择 1 至 6 款模型，点击模型名查看评测。</small>
      {selected.length > 0 && (
        <div className="rank-tray">
          <div className="rank-selected">
            <strong>已选 {selected.length} / 6</strong>
            {selected.map((m, i) => (
              <button
                key={m.slug}
                aria-label={'移除 ' + m.name}
                title={i + 1 + '. ' + m.name + ' · ' + sources[m.step.provider].name}
                onClick={() => toggle(m)}
              >
                <Logo id={m.provider === 'openrouter' ? 'meta' : m.provider} />
                <X />
              </button>
            ))}
            {pending > 0 && <small>{pending} 个待连接</small>}
          </div>
          <div className="rank-buttons">
            {selected.length > 1 ? (
              <>
                <button className="outline" onClick={() => submit('relay')}>
                  <Workflow />
                  模型接力
                </button>
                <button className="primary" onClick={() => submit('parallel')}>
                  <Split />
                  并行对比
                </button>
              </>
            ) : (
              <button className="primary" onClick={() => submit('single')}>
                单模型任务
                <ArrowRight />
              </button>
            )}
          </div>
        </div>
      )}
      {editing && (
        <AuthForm
          client={editing}
          close={() => edit(null)}
          update={update}
          notify={notify}
          refresh={refresh}
        />
      )}
    </div>
  )
}
