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
  CalendarClock,
} from 'lucide-react'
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
import { builtins, withAccounts, shortDate, inactive, type Catalog, type Item } from './catalog'
import { ModelLogo } from './ModelLogo'
import { AuthForm } from './Accounts'
import { CatalogControls } from './CatalogControls'

const linkProps = { target: '_blank', rel: 'noopener noreferrer' }
const boardURL = 'https://artificialanalysis.ai/leaderboards/models'
const tabs = ['智能榜', '全部模型', '我的模型', '停用提醒'] as const
type Props = {
  mine?: boolean
  clients: Client[]
  refresh: () => void
  update: (client: Client) => void
  notify: (message: string) => void
  useRanked: (steps: Step[], mode: Mode) => void
  catalog?: Catalog
  change: (c: Catalog) => void
}
const price = (value: number | null) => (value == null ? '—' : '$' + Number(value.toPrecision(4)))
const units = (n: number | null) =>
  n == null ? '' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'K' : String(n)
function metadata(m: Item) {
  if (!m.router) return m.model || '手动回填'
  return [
    m.context ? '上下文 ' + units(m.context) : '',
    m.outputLimit ? '输出 ' + units(m.outputLimit) : '',
    price(m.inputPrice) + ' / ' + price(m.outputPrice),
    m.open ? '开放权重' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function Leaderboard(p: Props) {
  const { clients, refresh, update, notify, useRanked, catalog, change } = p
  const [query, search] = useState('')
  const [tab, setTab] = useState<(typeof tabs)[number]>(p.mine ? '我的模型' : '智能榜')
  const [unified, routeAll] = useState(false)
  const [order, sort] = useState('new')
  const [pageSize, more] = useState(40)
  const [routes, setRoutes] = useState<Record<string, Provider>>({})
  const [selection, setSelection] = useState<string[]>([])
  const [editing, edit] = useState<Client | null>(null)
  const find = (id: Provider) => clients.find((c) => c.id === id)
  const today = new Date().toISOString().slice(0, 10)
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  const items = withAccounts(catalog?.items ?? builtins, clients)
  const ranked = items.filter((m) => m.rank && m.rank <= 30)
  const view = tab === '智能榜' && !ranked.length ? '全部模型' : tab
  const mineOnly = view === '我的模型'
  const confirmed = new Map(
    clients
      .filter((c) => c.status === 'ready' || c.status === 'configured')
      .map((c) => [c.id, new Set(c.verifiedModels)]),
  )
  const seen = new Set<string>()
  const rows = items.map((m) => {
    const retired = inactive(m, today)
    const manual = m.provider === 'museManual'
    const routesForModel: Provider[] = []
    if (m.provider && m.provider !== 'openrouter') {
      routesForModel.push(m.provider)
      routesForModel.push(...(clientsByProvider[m.provider] ?? []).filter((id) => available(find(id))))
    }
    if (m.router && !retired) routesForModel.push('openrouter')
    const exact = (id: Provider) => (id === 'openrouter' ? m.router : m.model)
    const verified = routesForModel.filter((id) => confirmed.get(id)?.has(exact(id)))
    const mine = verified.some((id) => !seen.has(id + '|' + exact(id)))
    for (const id of verified) seen.add(id + '|' + exact(id))
    const choices = mineOnly ? verified : routesForModel
    const chosen = !mineOnly || choices.includes(routes[m.uid]) ? routes[m.uid] : undefined
    const provider =
      !mineOnly && unified && m.router
        ? 'openrouter'
        : (chosen ??
          verified[0] ??
          choices.find((id) => available(find(id))) ??
          choices[0] ??
          m.provider ??
          'openrouter')
    const usable = choices.includes(provider)
    const step = { provider, model: exact(provider), instruction: '' }
    const client = find(provider)
    const ready = usable && !!available(client)
    const unlisted =
      !verified.includes(provider) && client?.accountModels && !client.accountModels.includes(step.model)
    const due = retired || !!(m.expires && m.expires <= soon)
    return { ...m, choices, client, ready, manual, step, mine, usable, retired, due, unlisted }
  })
  const counts = {
    智能榜: ranked.length,
    全部模型: rows.length,
    我的模型: rows.filter((m) => m.mine).length,
    停用提醒: rows.filter((m) => m.due).length,
  }
  const category = rows.filter((m) =>
    view === '智能榜'
      ? m.rank && m.rank <= 30
      : view === '我的模型'
        ? m.mine
        : view === '停用提醒'
          ? m.due
          : true,
  )
  const filtered = category.filter((m) =>
    [
      m.name,
      m.model,
      m.router,
      m.provider ? sources[m.provider].name : '',
      sources[m.step.provider].name,
      m.slug,
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  if (view === '停用提醒') filtered.sort((a, b) => (a.expires || '').localeCompare(b.expires || ''))
  else if (view !== '智能榜')
    filtered.sort((a, b) =>
      order === 'name'
        ? a.name.localeCompare(b.name)
        : order === 'cost'
          ? (a.inputPrice ?? Infinity) - (b.inputPrice ?? Infinity)
          : order === 'score'
            ? (b.score ?? -1) - (a.score ?? -1)
            : b.created - a.created,
    )
  const byId = new Map(rows.map((m) => [m.uid, m]))
  const indices = new Map(selection.map((uid, i) => [uid, i]))
  const selected = selection.flatMap((uid) => {
    const model = byId.get(uid)
    return model && (!mineOnly || (model.mine && model.choices.includes(routes[uid]))) ? [model] : []
  })
  const pending = selected.filter((m) => !m.ready).length
  const isRank = view === '智能榜'
  const currentTop = ranked[0]?.score || 100
  function setRoute(uid: string, provider: Provider) {
    setRoutes((old) => ({ ...old, [uid]: provider }))
  }
  function toggle(row: (typeof rows)[number]) {
    if (selection.includes(row.uid)) return setSelection((ids) => ids.filter((id) => id !== row.uid))
    if (!row.usable) return
    setRoute(row.uid, row.step.provider)
    setSelection((ids) => [...ids, row.uid])
  }
  function configure(client: Client, model: string) {
    edit({ ...client, models: [...new Set([model, ...client.models])] })
  }
  function submit(mode: Mode) {
    if (selected.length !== selection.length || selected.some((m) => !m.usable))
      return notify('模型目录发生变化，请移除失效项或重新选择渠道。')
    useRanked(
      selected.map((m) => m.step),
      mode,
    )
  }
  const routerClient = find('openrouter')
  const source = !catalog?.ratingsAt
    ? '暂无评分'
    : catalog.version
      ? '官方指数 v' + catalog.version
      : 'OpenRouter 收录榜'
  return (
    <div className="leaderboard">
      <div className="catalog-intro">
        <div>
          <div className="catalog-title">
            <span className={'sync-dot' + (catalog?.issues.length ? ' caution' : '')} />
            <strong>
              {catalog?.syncing
                ? '正在更新模型库'
                : catalog?.offline
                  ? '本地缓存'
                  : catalog?.auto
                    ? '每日自动更新'
                    : '手动更新'}
            </strong>
            {catalog?.directoryAt && (
              <time dateTime={catalog.directoryAt}>
                目录 {shortDate(catalog.directoryAt)}
                {catalog.source === 'github' ? ' · GitHub 备用' : ''}
              </time>
            )}
          </div>
          <small>
            <a href={boardURL} {...linkProps}>
              Artificial Analysis <ArrowUpRight />
            </a>{' '}
            · {source}
            {catalog?.ratingsAt && ' · ' + shortDate(catalog.ratingsAt)}
          </small>
        </div>
        {catalog && <CatalogControls catalog={catalog} change={change} refresh={refresh} notify={notify} />}
      </div>
      {catalog?.issues.map((text) => (
        <small key={text} className="catalog-warning">
          {text}
        </small>
      ))}
      <div className="catalog-tabs" role="group" aria-label="模型范围">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={view === t}
            disabled={t === '智能榜' && !ranked.length}
            onClick={() => {
              setTab(t)
              more(40)
              search('')
            }}
          >
            {t}
            <span>{counts[t]}</span>
          </button>
        ))}
      </div>
      <div className="rank-tools">
        <label className="rank-search">
          <Search />
          <input
            type="search"
            aria-label="搜索模型或厂商"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              more(40)
            }}
            placeholder="搜索模型、厂商或 ID"
          />
        </label>
        {!isRank && view !== '停用提醒' && (
          <select className="lib-sort" aria-label="排序" value={order} onChange={(e) => sort(e.target.value)}>
            <option value="new">最新上架</option>
            <option value="score">评分优先</option>
            <option value="cost">输入价格最低</option>
            <option value="name">按名称</option>
          </select>
        )}
        {!mineOnly && (
          <label className="rank-unify">
            <input type="checkbox" checked={unified} onChange={(e) => routeAll(e.target.checked)} />
            <i />
            统一用 OpenRouter
          </label>
        )}
      </div>
      {!mineOnly && unified && (
        <div className="rank-disclosure">
          <span>支持 OpenRouter 的模型将通过该平台转发。其他模型保留原渠道，执行前请核对。</span>
          {routerClient && !available(routerClient) && (
            <button className="text" onClick={() => configure(routerClient, routerClient.models[0])}>
              配置密钥
            </button>
          )}
        </div>
      )}
      <small className="catalog-caption">
        {isRank
          ? catalog?.version
            ? '按官方 API 返回的综合智能指数排序，未核实的渠道仅展示。'
            : '按 OpenRouter 提供的综合智能指数排序，仅覆盖有评分的版本。可在同步设置中连接官方榜单。'
          : view === '停用提醒'
            ? '仅展示已下架或未来 30 天内到期的 OpenRouter 渠道。独立的官方接口不受影响。'
            : mineOnly
              ? '只显示本机已下载、账号已授权或本次连接成功调用过的模型。可用额度以服务商为准。'
              : '价格为 OpenRouter 每百万输入 / 输出 token 的美元单价，缺失显示为 —。'}
      </small>
      <div className="rank-list">
        <div className="rank-grid rank-header" aria-hidden="true">
          <span>{isRank ? '排名' : '厂商'}</span>
          <span>模型</span>
          <span>智能指数</span>
          <span>调用渠道</span>
          <span>连接</span>
          <span>选择</span>
        </div>
        {filtered.slice(0, pageSize).map((m) => {
          const { uid, rank, name, client, step, manual, ready } = m
          const index = indices.get(uid) ?? -1
          const picked = index !== -1
          const routeName = manual ? 'Muse Code' : !m.provider ? '待核对' : sources[step.provider].name
          const note = manual
            ? '订阅专享 · 手动回填'
            : !m.provider
              ? '未核实精确版本'
              : step.provider === 'subq'
                ? '需提前体验权限'
                : step.provider === 'deepseek' && m.router
                  ? '官方滚动别名'
                  : ''
          const url = m.slug
            ? 'https://artificialanalysis.ai/models/' + m.slug
            : m.router
              ? 'https://openrouter.ai/' + m.router
              : m.provider
                ? sources[m.provider].url
                : boardURL
          return (
            <article key={uid} className={'rank-grid rank-row' + (picked ? ' picked' : '')} aria-label={name}>
              {isRank ? (
                <span className="rank-no">{String(rank).padStart(2, '0')}</span>
              ) : (
                <div className="lib-logo">
                  <ModelLogo model={m} />
                </div>
              )}
              <div className="rank-model">
                {isRank && <ModelLogo model={m} />}
                <div>
                  <a href={url} {...linkProps} title={step.model || name}>
                    {name}
                    <ArrowUpRight />
                  </a>
                  {(!mineOnly || step.model !== name) && (
                    <small title={step.model}>
                      {mineOnly
                        ? step.model
                        : isRank
                          ? [m.effort, note].filter(Boolean).join(' · ') || step.model
                          : m.router
                            ? [note, metadata(m)].filter(Boolean).join(' · ')
                            : note || metadata(m)}
                    </small>
                  )}
                  {m.due && (!mineOnly || step.provider === 'openrouter') && (
                    <small className="expiry">
                      <CalendarClock />
                      {m.retired ? 'OpenRouter 已停用' : 'OpenRouter 将于 ' + m.expires + ' 停用'}
                    </small>
                  )}
                </div>
              </div>
              <div className="rank-score">
                <b>{m.score ?? '—'}</b>
                {m.score != null && (
                  <span aria-hidden="true">
                    <i style={{ width: Math.min(100, (100 * m.score) / currentTop) + '%' }} />
                  </span>
                )}
              </div>
              <div className="rank-channel" title={step.model}>
                {m.choices.length > 1 && (!unified || mineOnly) ? (
                  <>
                    <select
                      aria-label={name + ' 调用渠道'}
                      value={step.provider}
                      onChange={(e) => setRoute(uid, e.target.value as Provider)}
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
                {!m.usable ? (
                  <small>{m.provider ? '已停用' : '待接入'}</small>
                ) : manual ? (
                  <a className="text" href={sources.museManual.url} {...linkProps}>
                    订阅说明
                    <ArrowUpRight />
                  </a>
                ) : m.unlisted ? (
                  <small title="服务商的账号清单中未发现此 ID，请核实权限。">未列出</small>
                ) : ready ? (
                  <span className="rank-ready">
                    <i />
                    {mineOnly
                      ? step.provider === 'ollama'
                        ? '已下载'
                        : '已确认'
                      : client?.status === 'configured'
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
                disabled={!picked && !m.usable}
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
            {query
              ? '没有符合条件的模型。'
              : view === '我的模型'
                ? '暂未确认可用模型。连接账号或下载本地模型后会自动更新。'
                : view === '停用提醒'
                  ? '暂无即将停用的模型。'
                  : '暂无模型。'}
            <button
              className="text"
              onClick={() => {
                setTab('全部模型')
                search('')
              }}
            >
              显示全部
            </button>
          </div>
        )}
      </div>
      {filtered.length > pageSize && (
        <button className="outline lib-more" onClick={() => more((n) => n + 40)}>
          查看更多（{pageSize} / {filtered.length}）
        </button>
      )}
      <small className="rank-footer">
        可选择多款模型参与任务。评测档位仅供参考，任务沿用调用渠道的推理设置。
      </small>
      {selection.length > 0 && (
        <div className="rank-tray">
          <div className="rank-selected">
            <strong>已选 {selection.length} 款</strong>
            {selected.map((m, i) => (
              <button
                key={m.uid}
                aria-label={'移除 ' + m.name}
                title={i + 1 + '. ' + m.name + ' · ' + sources[m.step.provider].name}
                onClick={() => toggle(m)}
              >
                <ModelLogo model={m} />
                <X />
              </button>
            ))}
            {pending > 0 && <small>{pending} 个待连接</small>}
            {selection.length !== selected.length && (
              <button className="text" onClick={() => setSelection(selected.map((m) => m.uid))}>
                清除失效项
              </button>
            )}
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
                  并行协作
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
