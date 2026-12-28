import { useEffect, useMemo, useState, useRef } from 'react'
import {
  X,
  Plus,
  ArrowUp,
  ArrowDown,
  Cable,
  RefreshCw,
  Unplug,
  Search,
  ArrowUpRight,
  Globe2,
} from 'lucide-react'
import {
  beginOpenRouterLogin,
  createConnection,
  validateBaseURL,
  type Connection,
  type Model,
} from './api.mjs'
import type { Lang } from './engine.mjs'
import { external, type Words } from './model'
import './directory.css'

export type Route = { id: string; conn: Connection; model: Model }
type Source = { conn: Connection; prefix: string; manual: boolean; time: number }
export function useDirectory() {
  const [sources, set] = useState<Source[]>([])
  const [busy, busySet] = useState(false)
  const [error, showError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  const alive = useRef(new Set<Connection>())
  const routes = useMemo(() => {
    const routes = new Map<string, Route>()
    for (const { prefix, conn } of sources)
      for (const model of conn.models) {
        const id = prefix + model.id
        routes.set(id, { id, conn, model })
      }
    return routes
  }, [sources])
  function cancel() {
    request.current?.abort()
    request.current = undefined
    busySet(false)
  }
  async function load(
    factory: (signal: AbortSignal) => Promise<Connection> | Connection,
    manual = false,
    replace?: Source,
  ) {
    if (request.current) return
    const run = new AbortController()
    request.current = run
    busySet(true)
    showError('')
    let conn: Connection | undefined
    try {
      conn = await factory(run.signal)
      if (!replace && sources.some((s) => s.conn.baseURL === conn!.baseURL)) throw Error('duplicate')
      run.signal.throwIfAborted()
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(conn.baseURL))
      const prefix =
        'api:' +
        Array.from(new Uint8Array(digest, 0, 8), (n) => n.toString(16).padStart(2, '0')).join('') +
        ':'
      await conn.refresh(run.signal)
      run.signal.throwIfAborted()
      const source = { conn, prefix, manual, time: Date.now() }
      alive.current.add(conn)
      set((prev) =>
        replace ? prev.map((old) => (old.conn === replace.conn ? source : old)) : [...prev, source],
      )
      return true
    } catch (e) {
      if (!replace) conn?.dispose()
      // Delay failed background refreshes too, keeping the last successful directory.
      else if (!run.signal.aborted)
        set((prev) => prev.map((old) => (old.conn === replace.conn ? { ...old, time: Date.now() } : old)))
      if (!run.signal.aborted) showError(e instanceof Error ? e.message : 'failed')
      return false
    } finally {
      if (request.current === run) cancel()
    }
  }
  function remove(source: Source) {
    source.conn.dispose()
    alive.current.delete(source.conn)
    set((prev) => prev.filter((s) => s !== source))
    showError('')
  }
  function sync(source: Source) {
    return load(() => source.conn, false, source)
  }
  useEffect(() => {
    const stale = () => {
      if (document.hidden || request.current) return
      const oldest = sources
        .filter((s) => !s.manual && Date.now() - s.time >= 30 * 60 * 1000)
        .sort((a, b) => a.time - b.time)[0]
      if (oldest) void sync(oldest)
    }
    const interval = setInterval(stale, 60 * 1000)
    document.addEventListener('visibilitychange', stale)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', stale)
    }
  }, [sources])
  useEffect(
    () => () => {
      request.current?.abort()
      for (const c of alive.current) c.dispose()
    },
    [],
  )
  return { sources, routes, busy, error, showError, load, cancel, remove, sync }
}
export type Directory = ReturnType<typeof useDirectory>

const pageSize = 50
export const selectionLimit = 64
// Keep labels local. In particular, the same host can expose more than one gateway.
function indexDirectory(routes: Directory['routes'], sources: Source[]) {
  const endpoints = new Map<Connection, string>()
  const urls = sources.map(({ conn }) => new URL(conn.baseURL))
  sources.forEach(({ conn }, index) => {
    const { host, pathname } = urls[index]
    endpoints.set(conn, urls.some((url, i) => index !== i && url.host === host) ? host + pathname : host)
  })
  const rows = new Map<string, Route & { provider: string; keywords: string }>()
  const providers = new Map<string, string>()
  for (const route of routes.values()) {
    const { model, conn } = route
    // OpenRouter and many custom gateways use 'provider/model'. Bare IDs have no known provider.
    const namespace = model.id.split('/', 2)
    const provider = (namespace.length === 2 && namespace[0]) || '/'
    const key = provider.toLowerCase()
    const label = model.name.split(':', 1)[0]
    if (!providers.has(key) || label.toLowerCase() === key)
      providers.set(key, label.toLowerCase() === key ? label : provider)
    const keywords = [model.name, model.id, conn.label, endpoints.get(conn)].join(' ').toLowerCase()
    rows.set(route.id, { ...route, provider: key, keywords })
  }
  return { endpoints, rows, providers: [...providers].sort(([a], [b]) => a.localeCompare(b)) }
}

export function Picker({
  words,
  lang,
  dir,
  chosen,
  single,
  close,
  apply,
  locked,
}: {
  words: Words
  lang: Lang
  dir: Directory
  chosen: string[]
  single: boolean
  close: () => void
  apply: (ids: string[]) => void
  locked: (prefix: string) => boolean
}) {
  const { t } = words
  const [form, setForm] = useState(!dir.sources.length)
  const [kind, choose] = useState<'openrouter' | 'gateway'>('openrouter')
  const [query, search] = useState('')
  const [connection, filterConnection] = useState('')
  const [provider, filterProvider] = useState('')
  const [selectedOnly, showSelected] = useState(false)
  const [count, more] = useState(pageSize)
  const [ids, select] = useState(() => chosen.filter((id) => id.startsWith('api:')))
  const dialog = useRef<HTMLDialogElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
    return () => dialog.current?.close()
  }, [])
  const cancel = () => {
    dir.cancel()
    dir.showError('')
    close()
  }
  async function connect(login = false) {
    const fields = new FormData(formRef.current!)
    formRef.current!.reset()
    const models = String(fields.get('manual') ?? '')
      .split(/[,，\n]/)
      .map((x) => x.trim())
      .filter(Boolean)
    const ok = await dir.load(
      (signal) =>
        login
          ? beginOpenRouterLogin(lang, signal)
          : createConnection({
              kind,
              lang,
              key: String(fields.get('key') || '').trim(),
              ...(kind === 'gateway' && {
                baseURL: validateBaseURL(String(fields.get('url') ?? '').trim(), lang),
                models: models.length ? models : undefined,
              }),
            }),
      !login && kind === 'gateway' && models.length > 0,
    )
    if (ok) {
      setForm(false)
      resetFilters()
    }
  }
  function resetFilters() {
    search('')
    filterConnection('')
    filterProvider('')
    showSelected(false)
    more(pageSize)
  }
  function move(index: number, offset: number) {
    const next = ids.slice()
    const target = index + offset
    if (target < 0 || target >= next.length) return
    next.splice(target, 0, ...next.splice(index, 1))
    select(next)
  }
  const { rows, providers, endpoints } = useMemo(
    () => indexDirectory(dir.routes, dir.sources),
    [dir.routes, dir.sources],
  )
  const allowedProvider = providers.some(([key]) => provider === key) ? provider : ''
  const matches = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/)
    return [...rows.values()].filter(
      (row) =>
        (!connection || row.conn.id === connection) &&
        (!allowedProvider || row.provider === allowedProvider) &&
        terms.every((word) => row.keywords.includes(word)),
    )
  }, [rows, connection, allowedProvider, query])
  const unavailable = ids.filter((id) => !rows.has(id))
  const found = selectedOnly ? ids.flatMap((id) => rows.get(id) ?? []) : matches.slice(0, count)
  const manualSlots = chosen.some((id) => id.startsWith('api:'))
    ? chosen.filter((id) => !id.startsWith('api:')).length
    : 0
  const capacity = selectionLimit - manualSlots
  const full = !single && ids.length >= capacity
  const searchLabel = t('搜索厂商或模型', 'Search models or providers')
  return (
    <dialog
      className={form ? 'picker' : 'picker directory-picker'}
      data-compact={!form && rows.size <= 4 ? '' : undefined}
      ref={dialog}
      onCancel={cancel}
      aria-labelledby="picker-heading"
    >
      <div className="job-bar">
        <h2 id="picker-heading">{form ? t('连接模型', 'Connect models') : t('选择模型', 'Choose models')}</h2>
        {!form && (
          <button
            className="add-source"
            aria-label={t('添加连接', 'Add connection')}
            onClick={() => {
              setForm(true)
              choose('gateway')
            }}
            disabled={dir.busy}
          >
            <Plus />
            {t('连接', 'Add')}
          </button>
        )}
        <button aria-label={t('关闭', 'Close')} className="icon" onClick={cancel}>
          <X />
        </button>
      </div>
      {dir.error && (
        <p role="alert" className="warning">
          {dir.error === 'duplicate'
            ? t('此地址已连接，请先断开。', 'This address is connected. Disconnect it first.')
            : dir.error}
        </p>
      )}
      {form ? (
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault()
            void connect()
          }}
        >
          <div className="switches">
            <button
              type="button"
              disabled={dir.busy}
              onClick={() => {
                choose('openrouter')
                dir.showError('')
              }}
              aria-pressed={kind === 'openrouter'}
            >
              OpenRouter
            </button>
            <button
              data-gateway
              type="button"
              disabled={dir.busy}
              onClick={() => {
                choose('gateway')
                dir.showError('')
              }}
              aria-pressed={kind === 'gateway'}
            >
              {t('兼容接口', 'Custom gateway')}
            </button>
          </div>
          {kind === 'openrouter' ? (
            <>
              <button
                type="button"
                disabled={dir.busy}
                className="primary oauth"
                onClick={() => void connect(true)}
              >
                <Globe2 />
                {t('在 OpenRouter 登录并授权', 'Connect with OpenRouter')}
                <ArrowUpRight />
              </button>
              <p>
                {t(
                  '使用你自己的额度，授权后选择不同厂商的模型。也可以输入专用的限额密钥。',
                  'Use your own credits across providers. You can also enter a dedicated spending-limited key.',
                )}
              </p>
            </>
          ) : (
            <>
              <label>
                {t('接口地址（含 /v1）', 'Base URL including /v1')}
                <input
                  name="url"
                  type="url"
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="https://gateway.example/v1"
                  required
                  disabled={dir.busy}
                />
              </label>
              <p>
                {t(
                  '仅连接你信任且允许浏览器访问的 OpenAI 兼容网关。使用网关访问码，厂商长期密钥留在服务端。',
                  'Only use trusted OpenAI-compatible gateways with browser access. Enter a gateway token. Keep permanent provider keys on the server.',
                )}
              </p>
            </>
          )}
          <label>
            {kind === 'openrouter' ? 'OpenRouter API Key' : t('网关访问码', 'Gateway token')}
            <input
              key={kind}
              name="key"
              type="password"
              autoComplete="off"
              required
              disabled={dir.busy}
              placeholder={kind === 'openrouter' ? 'sk-or-…' : '••••••••'}
            />
          </label>
          {kind === 'gateway' && (
            <label>
              {t('指定模型 ID（可选）', 'Model IDs (optional)')}
              <input
                name="manual"
                spellCheck={false}
                disabled={dir.busy}
                autoComplete="off"
                placeholder={t(
                  '逗号分隔，留空自动读取目录',
                  'Separate with commas or leave blank to discover',
                )}
              />
            </label>
          )}
          <p>
            {t('连接仅在本页有效，刷新后需重新连接。', 'Connections last until this tab reloads or closes.')}
          </p>
          <div className="pick-actions">
            {dir.sources.length > 0 && (
              <button
                type="button"
                className="light"
                onClick={() => {
                  dir.cancel()
                  dir.showError('')
                  setForm(false)
                }}
              >
                {t('返回', 'Back')}
              </button>
            )}
            {dir.busy ? (
              <button type="button" className="light" onClick={dir.cancel}>
                {t('取消连接', 'Cancel connection')}
              </button>
            ) : (
              <button type="submit" className="primary">
                <Cable />
                {t('连接', 'Connect')}
              </button>
            )}
          </div>
        </form>
      ) : (
        <>
          <div className="endpoints">
            {dir.sources.map((source) => (
              <div key={source.prefix} className="endpoint">
                <div>
                  <b>{endpoints.get(source.conn)}</b>
                  <small>
                    {source.conn.models.length} {t('个模型', 'models')} ·{' '}
                    {source.manual
                      ? t('手动指定', 'Entered manually')
                      : new Date(source.time).toLocaleTimeString(lang)}
                  </small>
                </div>
                {!source.manual && (
                  <button
                    className="icon sync"
                    disabled={dir.busy}
                    onClick={() => void dir.sync(source)}
                    title={t('刷新模型', 'Refresh models')}
                  >
                    <RefreshCw />
                  </button>
                )}
                <button
                  className="icon disconnect"
                  disabled={dir.busy || locked(source.prefix)}
                  title={
                    locked(source.prefix)
                      ? t('请先停止使用此连接的任务', 'Stop tasks using this connection first')
                      : t('断开', 'Disconnect')
                  }
                  onClick={() => {
                    dir.remove(source)
                    select(ids.filter((id) => !id.startsWith(source.prefix)))
                    if (connection === source.conn.id) filterConnection('')
                    if (dir.sources.length === 1) setForm(true)
                  }}
                >
                  <Unplug />
                </button>
              </div>
            ))}
          </div>
          <div className="filterbar">
            {selectedOnly ? (
              <button className="all-models" onClick={() => showSelected(false)}>
                {t('返回模型列表', 'Back to models')}
              </button>
            ) : (
              <label>
                <Search />
                <input
                  type="search"
                  value={query}
                  aria-label={searchLabel}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    search(e.target.value)
                    more(pageSize)
                  }}
                  placeholder={t('搜索模型', 'Search models')}
                />
              </label>
            )}
            <button
              className="selected-only"
              aria-pressed={selectedOnly}
              aria-label={t('只看已选模型', 'Show selected models only') + ' (' + ids.length + ')'}
              onClick={() => showSelected(!selectedOnly)}
            >
              {t('已选', 'Selected')} {ids.length}
            </button>
          </div>
          <div className="catalog-filters">
            {!selectedOnly && dir.sources.length > 1 && (
              <select
                className="source-filter"
                aria-label={t('连接', 'Connection')}
                value={connection}
                onChange={(e) => {
                  filterConnection(e.target.value)
                  more(pageSize)
                }}
              >
                <option value="">{t('全部连接', 'All connections')}</option>
                {dir.sources.map(({ conn }) => (
                  <option key={conn.id} value={conn.id}>
                    {endpoints.get(conn)}
                  </option>
                ))}
              </select>
            )}
            {!selectedOnly && providers.length > 1 && (
              <select
                className="provider-filter"
                aria-label={t('厂商', 'Provider')}
                value={allowedProvider}
                onChange={(e) => {
                  filterProvider(e.target.value)
                  more(pageSize)
                }}
              >
                <option value="">{t('全部厂商', 'All providers')}</option>
                {providers.map(([key, label]) => (
                  <option key={key} value={key}>
                    {key === '/' ? t('未标注厂商', 'Unspecified') : label}
                  </option>
                ))}
              </select>
            )}
            <span aria-live="polite">
              {selectedOnly
                ? ids.length > 1 && t('调整参与顺序', 'Change order')
                : t(matches.length + ' 个', matches.length + (matches.length === 1 ? ' result' : ' results'))}
            </span>
          </div>
          {unavailable.length > 0 && (
            <p className="missing-models warning" role="alert">
              {t('部分模型已不可用', 'Unavailable models')} · {unavailable.map(words.name).join(', ')}
              <button onClick={() => select(ids.filter((id) => rows.has(id)))}>
                {t('移除不可用项', 'Remove unavailable')}
              </button>
            </p>
          )}
          <div
            className="choices"
            key={selectedOnly ? 'selected' : JSON.stringify([connection, allowedProvider, query])}
          >
            {found.map(({ model, id, conn }) => {
              const index = ids.indexOf(id)
              const up = t('上移 ', 'Move up ') + model.name
              const down = t('下移 ', 'Move down ') + model.name
              return (
                <div className="model-choice" key={id}>
                  <button
                    data-model={model.id}
                    aria-pressed={index >= 0}
                    disabled={full && index < 0}
                    onClick={() =>
                      select(index >= 0 ? ids.filter((x) => x !== id) : single ? [id] : [...ids, id])
                    }
                  >
                    <b>{index >= 0 && index + 1}</b>
                    <span>
                      {model.name}
                      <small>
                        {endpoints.get(conn)}
                        {model.name !== model.id && ' · ' + model.id}
                      </small>
                    </span>
                    {!selectedOnly && model.inputPrice !== undefined && model.outputPrice !== undefined && (
                      <small>
                        ${model.inputPrice} / ${model.outputPrice}
                      </small>
                    )}
                  </button>
                  {selectedOnly && ids.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="icon move-up"
                        disabled={index === 0}
                        title={up}
                        aria-label={up}
                        onClick={() => move(index, -1)}
                      >
                        <ArrowUp />
                      </button>
                      <button
                        type="button"
                        className="icon move-down"
                        disabled={index === ids.length - 1}
                        title={down}
                        aria-label={down}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDown />
                      </button>
                    </>
                  )}
                </div>
              )
            })}
            {!selectedOnly && matches.length > count && (
              <button className="more-models" onClick={() => more(count + pageSize)}>
                {t('显示更多', 'Show more')}
              </button>
            )}
            {!found.length && (
              <div className="empty-models">
                <p>
                  {selectedOnly
                    ? t('还没有选中可用模型', 'No available models selected')
                    : t('没有匹配的模型', 'No models found')}
                </p>
                <button onClick={() => (selectedOnly ? showSelected(false) : resetFilters())}>
                  {selectedOnly ? t('选择模型', 'Choose models') : t('清空筛选', 'Clear filters')}
                </button>
              </div>
            )}
          </div>
          <div className="pick-actions">
            <small>
              {full
                ? t('最多选择 ' + capacity + ' 个 API 模型', 'Up to ' + capacity + ' API models')
                : selectedOnly
                  ? t('点击模型可移除', 'Click a model to remove it')
                  : t('价格为每百万输入 / 输出 token 的美元价', 'USD per million input / output tokens')}
            </small>
            <button
              className="primary apply-models"
              disabled={ids.length === 0 || ids.length > capacity || unavailable.length > 0 || dir.busy}
              onClick={() => {
                apply(ids)
                cancel()
              }}
            >
              {t('选用', 'Use')} ({ids.length})
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}
