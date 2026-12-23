import { t, systemText, locale } from './i18n'
import { modelAccess } from '../shared/policy.mjs'
import { translateSystem } from '../shared/language.mjs'
import providerInfo from '../shared/cloud.json'
import { useState } from 'react'
import {
  ArrowUpRight,
  Boxes,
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

// Keep provider searches useful when the same query remains after changing languages.
const aliases = new Map(
  Object.entries(providerInfo).map(([id, { name }]) => [
    id,
    [id, name, translateSystem(name, 'en')].join(' '),
  ]),
)
function providerKeywords(id: Provider) {
  return aliases.get(id) ?? sources[id].name
}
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
  if (!m.router) return m.model || t('手动回填', 'Manual reply')
  return [
    m.context ? t('上下文 ', 'Context ') + units(m.context) : '',
    m.outputLimit ? t('输出 ', 'Output ') + units(m.outputLimit) : '',
    price(m.inputPrice) + ' / ' + price(m.outputPrice),
    m.open ? t('开放权重', 'Open weights') : '',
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
  const tabNames = {
    智能榜: t('智能榜', 'Rankings'),
    全部模型: t('全部模型', 'All models'),
    我的模型: t('我的模型', 'My models'),
    停用提醒: t('停用提醒', 'Retiring'),
  }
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
    const step = { provider, model: exact(provider), instruction: '' }
    const client = find(provider)
    const access = modelAccess(client, step.model)
    const usable = choices.includes(provider) && access !== 'retired'
    const unlisted = access === 'absent'
    const ready = usable && !!available(client) && !unlisted && access !== 'denied'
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
      m.provider ? providerKeywords(m.provider) : '',
      providerKeywords(m.step.provider),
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
        ? a.name.localeCompare(b.name, locale())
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
      return notify(
        t(
          '模型目录发生变化，请移除失效项或重新选择渠道。',
          'The catalog changed. Remove unavailable models or choose a different route.',
        ),
      )
    useRanked(
      selected.map((m) => m.step),
      mode,
    )
  }
  const routerClient = find('openrouter')
  const source = !catalog?.ratingsAt
    ? t('暂无评分', 'No scores yet')
    : catalog.version
      ? t('官方指数 v', 'Official index v') + catalog.version
      : t('OpenRouter 收录榜', 'OpenRouter rankings')
  return (
    <div className="leaderboard">
      <div className="catalog-intro">
        <div className="catalog-meta">
          <div className="catalog-title">
            <span className={'sync-dot' + (catalog?.issues.length ? ' caution' : '')} />
            <strong>
              {catalog?.syncing
                ? t('正在更新模型库', 'Updating library')
                : catalog?.offline
                  ? t('本地缓存', 'Local cache')
                  : catalog?.auto
                    ? t('每日自动更新', 'Daily updates')
                    : t('手动更新', 'Manual updates')}
            </strong>
            {catalog?.directoryAt && (
              <time dateTime={catalog.directoryAt}>
                {t('目录', 'Catalog')} {shortDate(catalog.directoryAt)}
                {catalog.source === 'github' ? t(' · GitHub 备用', ' · GitHub backup') : ''}
              </time>
            )}
          </div>
          <small>
            <a href={boardURL} {...linkProps}>
              Artificial Analysis <ArrowUpRight />
            </a>{' '}
            · {source}
            {catalog?.ratingsAt && (
              <>
                {' · '}
                <time dateTime={catalog.ratingsAt}>{shortDate(catalog.ratingsAt)}</time>
              </>
            )}
          </small>
        </div>
        {catalog && <CatalogControls catalog={catalog} change={change} refresh={refresh} notify={notify} />}
      </div>
      {catalog?.issues.map((text) => (
        <small key={text} className="catalog-warning">
          {systemText(text)}
        </small>
      ))}
      <div className="catalog-toolbar">
        <div className="catalog-tabs" role="group" aria-label={t('模型范围', 'Model views')}>
          {tabs.map((id) => (
            <button
              key={id}
              aria-pressed={view === id}
              disabled={id === '智能榜' && !ranked.length}
              onClick={() => {
                setTab(id)
                more(40)
                search('')
              }}
            >
              {tabNames[id]}
              <span>{counts[id]}</span>
            </button>
          ))}
        </div>
        <div className="rank-tools">
          <label className="rank-search">
            <Search />
            <input
              type="search"
              aria-label={t('搜索模型或厂商', 'Search models and providers')}
              value={query}
              onChange={(e) => {
                search(e.target.value)
                more(40)
              }}
              placeholder={t('搜索模型、厂商或 ID', 'Search models, providers or IDs')}
            />
          </label>
          {!isRank && view !== '停用提醒' && (
            <div className="sort-control">
              <select
                className="lib-sort"
                aria-label={t('排序', 'Sort')}
                value={order}
                onChange={(e) => sort(e.target.value)}
              >
                <option value="new">{t('最新上架', 'Newest')}</option>
                <option value="score">{t('评分优先', 'Highest score')}</option>
                <option value="cost">{t('输入价格最低', 'Lowest input price')}</option>
                <option value="name">{t('按名称', 'Name')}</option>
              </select>
              <ChevronDown />
            </div>
          )}
          {!mineOnly && (
            <label className="rank-unify">
              <input type="checkbox" checked={unified} onChange={(e) => routeAll(e.target.checked)} />
              <i />
              {t('统一用 OpenRouter', 'Use OpenRouter')}
            </label>
          )}
        </div>
      </div>
      {!mineOnly && unified && (
        <div className="rank-disclosure">
          <span>
            {t(
              '支持 OpenRouter 的模型将通过该平台转发。其他模型保留原渠道，执行前请核对。',
              'Supported models will use OpenRouter. Others keep their current provider. Check each route before running.',
            )}
          </span>
          {routerClient && !available(routerClient) && (
            <button className="text" onClick={() => configure(routerClient, routerClient.models[0])}>
              {t('配置密钥', 'Set up key')}
            </button>
          )}
        </div>
      )}
      <small className="catalog-caption">
        {isRank
          ? catalog?.version
            ? t(
                '按官方 API 返回的综合智能指数排序，未核实的渠道仅展示。',
                'Ranked by the official Intelligence Index. Unverified routes are shown for reference only.',
              )
            : t(
                '按 OpenRouter 提供的综合智能指数排序，仅覆盖有评分的版本。可在同步设置中连接官方榜单。',
                'Ranked by Intelligence Index scores from OpenRouter. Only scored versions appear. Connect to the official rankings in Sync settings.',
              )
          : view === '停用提醒'
            ? t(
                '仅展示已下架或未来 30 天内到期的 OpenRouter 渠道。独立的官方接口不受影响。',
                'OpenRouter routes that have retired or will retire within 30 days. Direct provider APIs are unaffected.',
              )
            : mineOnly
              ? t(
                  '只显示本机已下载、账号已授权或本次连接成功调用过的模型。可用额度以服务商为准。',
                  'Models downloaded locally, authorized by your account or used successfully during this session. Each provider sets its own usage limits.',
                )
              : t(
                  '价格为 OpenRouter 每百万输入 / 输出 token 的美元单价，缺失显示为 —。',
                  'OpenRouter prices in USD per million input / output tokens. A dash indicates unavailable pricing.',
                )}
      </small>
      <div className="rank-list" aria-label={tabNames[view]} role="region">
        <div className="rank-grid rank-header" aria-hidden="true">
          <span>{isRank ? t('排名', 'Rank') : t('厂商', 'Vendor')}</span>
          <span>{t('模型', 'Model')}</span>
          <span>{t('智能指数', 'Index')}</span>
          <span>{t('调用渠道', 'Route')}</span>
          <span>{t('连接', 'Access')}</span>
          <span>{t('选择', 'Select')}</span>
        </div>
        {filtered.slice(0, pageSize).map((m) => {
          const { uid, rank, name, client, step, manual, ready } = m
          const index = indices.get(uid) ?? -1
          const picked = index !== -1
          const routeName = manual
            ? 'Muse Code'
            : !m.provider
              ? t('待核对', 'Unverified')
              : sources[step.provider].name
          const note = manual
            ? t('订阅专享 · 手动回填', 'Subscription only · Manual reply')
            : !m.provider
              ? t('未核实精确版本', 'Version unverified')
              : step.provider === 'subq'
                ? t('需提前体验权限', 'Early access required')
                : step.provider === 'deepseek' && m.router
                  ? t('官方滚动别名', 'Rolling alias')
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
                      {m.retired
                        ? t('OpenRouter 已停用', 'Retired on OpenRouter')
                        : t(`OpenRouter 将于 ${m.expires} 停用`, `OpenRouter access ends ${m.expires}`)}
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
                      aria-label={t(name + ' 调用渠道', 'Route for ' + name)}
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
                  <small>{m.provider ? t('已停用', 'Retired') : t('待接入', 'Pending')}</small>
                ) : manual ? (
                  <a className="text" href={sources.museManual.url} {...linkProps}>
                    {t('订阅说明', 'Plans')}
                    <ArrowUpRight />
                  </a>
                ) : client?.deniedModels?.includes(step.model) ? (
                  <button
                    className="text"
                    type="button"
                    title={t(
                      '上次调用被拒。添加到任务，确认执行后再验证。',
                      'Access was denied. Add to a task and confirm the run to retry.',
                    )}
                    onClick={() => useRanked([step], 'single')}
                  >
                    {t('重新验证', 'Retry access')}
                  </button>
                ) : client?.limitedModels?.includes(step.model) ? (
                  <small>{t('暂时限流', 'Rate limited')}</small>
                ) : modelAccess(client, step.model) === 'manual' ? (
                  <small>
                    {step.provider === 'ollama' ? t('能力待确认', 'Unverified') : t('手动验证', 'Manual')}
                  </small>
                ) : m.unlisted ? (
                  <small
                    title={t(
                      '服务商的账号清单中未发现此 ID，请核实权限。',
                      'This ID is missing from the provider’s account list. Check your access.',
                    )}
                  >
                    {t('未列出', 'Unlisted')}
                  </small>
                ) : ready ? (
                  <span className="rank-ready">
                    <i />
                    {mineOnly
                      ? step.provider === 'ollama'
                        ? t('已下载', 'Downloaded')
                        : t('已确认', 'Verified')
                      : client?.status === 'configured'
                        ? t('已配置', 'Configured')
                        : client?.status === 'installed'
                          ? t('已安装', 'Installed')
                          : t('已连接', 'Connected')}
                  </span>
                ) : client && isCloud(step.provider) ? (
                  <button
                    className="text"
                    aria-label={t('配置 ', 'Set up ') + name}
                    onClick={() => configure(client, step.model)}
                  >
                    <KeyRound />
                    {t('配置', 'Set up')}
                  </button>
                ) : (
                  <span>{t('未连接', 'Not connected')}</span>
                )}
              </div>
              <button
                aria-label={t('选择 ', 'Select ') + name}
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
            {query ? <Search /> : <Boxes />}
            <span role="status">
              {query
                ? t('没有符合条件的模型。', 'No matching models.')
                : view === '我的模型'
                  ? t(
                      '暂未确认可用模型。连接账号或下载本地模型后会自动更新。',
                      'No verified models yet. Connect an account or download a local model to update this list.',
                    )
                  : view === '停用提醒'
                    ? t('暂无即将停用的模型。', 'No upcoming retirements.')
                    : t('暂无模型。', 'No models yet.')}
            </span>
            <button
              className="text"
              onClick={() => {
                setTab('全部模型')
                search('')
              }}
            >
              {t('显示全部', 'Show all')}
            </button>
          </div>
        )}
      </div>
      {filtered.length > pageSize && (
        <button className="outline lib-more" onClick={() => more((n) => n + 40)}>
          {t(`查看更多（${pageSize} / ${filtered.length}）`, `Show more (${pageSize} of ${filtered.length})`)}
        </button>
      )}
      <small className="rank-footer">
        {t(
          '可选择多款模型参与任务。评测档位仅供参考，任务沿用调用渠道的推理设置。',
          'Select multiple models to work together. Benchmark settings are for reference. Each model uses the reasoning settings of its selected route.',
        )}
      </small>
      {selection.length > 0 && (
        <div className="rank-tray">
          <div className="rank-selected">
            <strong aria-live="polite">
              {t(`已选 ${selection.length} 款`, `${selection.length} selected`)}
            </strong>
            {selected.map((m, i) => (
              <button
                key={m.uid}
                aria-label={t('移除 ', 'Remove ') + m.name}
                title={i + 1 + '. ' + m.name + ' · ' + sources[m.step.provider].name}
                onClick={() => toggle(m)}
              >
                <ModelLogo model={m} />
                <X />
              </button>
            ))}
            {pending > 0 && <small>{t(`${pending} 个待连接`, `${pending} to connect`)}</small>}
            {selection.length !== selected.length && (
              <button className="text" onClick={() => setSelection(selected.map((m) => m.uid))}>
                {t('清除失效项', 'Remove unavailable')}
              </button>
            )}
          </div>
          <div className="rank-buttons">
            {selected.length > 1 ? (
              <>
                <button className="outline" onClick={() => submit('relay')}>
                  <Workflow />
                  {t('模型接力', 'Relay')}
                </button>
                <button className="primary" onClick={() => submit('parallel')}>
                  <Split />
                  {t('并行协作', 'Team')}
                </button>
              </>
            ) : (
              <button className="primary" onClick={() => submit('single')}>
                {t('单模型任务', 'Single')}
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
