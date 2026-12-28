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
import { beginOpenRouterLogin, createConnection, validateBaseURL, type Connection } from './api.mjs'
import type { Lang } from './engine.mjs'
import { external, type Words } from './model'
import './directory.css'

import type { Directory, Route, Source } from './connections'
export type { Route } from './connections'
import { ProviderGuide } from './ProviderGuide'
import { canRemember } from './remember.mjs'

function Notice({ dir, words }: { dir: Directory; words: Words }) {
  const { t } = words
  if (!dir.notice) return null
  const message = {
    offline: t('部分网关暂时连不上，已保留设置。', 'Some gateways are offline. Your settings are safe.'),
    expired: t('授权已失效，请重新连接。', 'Authorization expired. Please reconnect.'),
    storage: t(
      '已连接，但此浏览器无法记住网关。',
      'Connected for this page. This browser could not save the gateway.',
    ),
    setup: t(
      '无法读写上次的模型组合，请手动选择。',
      'Could not save or restore the model selection. Choose models manually.',
    ),
    unreadable: t(
      '无法读取已记住的网关，可重新连接或清除记录。',
      'Could not read remembered gateways. Reconnect or forget them.',
    ),
    erase: t(
      '未能清除记录，请清除此网站的浏览器数据。',
      'Could not forget the gateway. Clear site data in your browser.',
    ),
  }
  const retry = dir.notice === 'offline' || dir.notice === 'unreadable'
  return (
    <div className="conn-notice" role="status">
      {message[dir.notice]}
      {retry && (
        <>
          <button className="retry-saved" disabled={dir.busy} onClick={() => void dir.reconnect()}>
            {t('重新连接', 'Retry')}
          </button>
          <button
            disabled={dir.busy}
            onClick={() => {
              if (confirm(t('清除此设备上记住的所有网关？', 'Forget all gateways on this device?')))
                void dir.reset()
            }}
          >
            {t('清除记录', 'Forget all')}
          </button>
        </>
      )}
      {!retry && <button onClick={() => dir.warn(undefined)}>{t('知道了', 'Dismiss')}</button>}
    </div>
  )
}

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
  entry,
  detached,
  words,
  lang,
  dir,
  chosen,
  single,
  close,
  apply,
  locked,
}: {
  entry: 'popup' | 'domestic' | 'default'
  detached: (prefix: string) => void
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
  const [kind, choose] = useState<'openrouter' | 'domestic' | 'gateway'>(
    entry === 'domestic' ? 'domestic' : 'openrouter',
  )
  const [query, search] = useState('')
  const [connection, filterConnection] = useState('')
  const [provider, filterProvider] = useState('')
  const [selectedOnly, showSelected] = useState(false)
  const [count, more] = useState(pageSize)
  const [ids, select] = useState(() => chosen.filter((id) => id.startsWith('api:')))
  useEffect(() => {
    select(chosen.filter((id) => id.startsWith('api:')))
  }, [chosen])
  const dialog = useRef<HTMLDialogElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
    return () => dialog.current?.close()
  }, [])
  const wasEmpty = useRef(!dir.sources.length)
  useEffect(() => {
    if (dir.sources.length && wasEmpty.current) setForm(false)
    if (!dir.sources.length) setForm(true)
    wasEmpty.current = !dir.sources.length
  }, [dir.sources.length])
  const cancel = () => {
    dir.cancel()
    dir.showError('')
    close()
  }
  async function connect(login = false) {
    const fields = new FormData(formRef.current!)
    const persist = !login && kind !== 'openrouter' && fields.has('remember')
    const key = String(fields.get('key') || '').trim()
    const url = String(fields.get('url') ?? '').trim()
    if (persist && (String(fields.get('manual') ?? '').trim() || !canRemember(url, key))) {
      dir.showError(
        t(
          '记住网关需要 HTTPS 地址、32–256 位专用访问码（字母、数字、_ 或 -）和自动读取目录。也可取消勾选，仅在本页使用。',
          'Use HTTPS, a dedicated 32–256 character token (letters, digits, _ or -) and automatic model discovery. Or uncheck Remember for this session.',
        ),
      )
      return
    }
    const secret = formRef.current!.querySelector<HTMLInputElement>('[name=key]')
    if (secret) secret.value = ''
    const models = String(fields.get('manual') ?? '')
      .split(/[,，\n]/)
      .map((x) => x.trim())
      .filter(Boolean)
    const ok = await dir.load(
      (signal) =>
        login
          ? beginOpenRouterLogin(lang, signal)
          : createConnection({
              kind: kind === 'openrouter' ? 'openrouter' : 'gateway',
              lang,
              key,
              ...(kind !== 'openrouter' && {
                baseURL: validateBaseURL(url, lang),
                models: models.length ? models : undefined,
              }),
            }),
      persist,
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
  const suggested = useMemo(() => {
    const seen = new Set<string>()
    return matches
      .filter((row) => {
        const key = row.provider === '/' ? row.conn.id : row.provider
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .slice(0, 3)
  }, [matches])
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
      <Notice dir={dir} words={words} />
      {entry === 'popup' && dir.busy && (
        <p role="status">
          {t('请在 OpenRouter 窗口完成授权…', 'Finish authorization in the OpenRouter window…')}
        </p>
      )}
      {dir.error && (
        <p role="alert" className="warning">
          {dir.error === 'duplicate'
            ? t('此地址已连接，请先断开。', 'This address is connected. Disconnect it first.')
            : dir.error}
        </p>
      )}
      {form ? (
        <form
          key={kind}
          ref={formRef}
          autoComplete="off"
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
              data-domestic
              type="button"
              disabled={dir.busy}
              aria-pressed={kind === 'domestic'}
              onClick={() => {
                choose('domestic')
                dir.showError('')
              }}
            >
              {t('国内模型', 'China APIs')}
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
              {t('兼容网关', 'Gateway')}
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
              {kind === 'domestic' && <ProviderGuide words={words} lang={lang} />}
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
              {kind === 'gateway' && (
                <p>
                  {t(
                    '仅连接你信任且允许浏览器访问的 OpenAI 兼容网关。使用网关访问码，厂商长期密钥留在服务端。',
                    'Only use trusted OpenAI-compatible gateways with browser access. Enter a gateway token. Keep permanent provider keys on the server.',
                  )}
                </p>
              )}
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
          {kind === 'openrouter' ? (
            <p>
              {t(
                '授权仅在本页有效，刷新后需重新登录。',
                'Authorization lasts until this page reloads or closes.',
              )}
            </p>
          ) : (
            <label className="remember-line">
              <input type="checkbox" name="remember" disabled={dir.busy} />
              <span>
                {t('记住此网关 30 天', 'Remember this gateway for 30 days')}
                <small>
                  {t(
                    '仅限可信设备。加密保存专用访问码，重连后恢复模型组合和预算。断开即忘记。',
                    'Trusted devices only. Encrypt the gateway token and restore models and limits on reconnect. Disconnect to forget.',
                  )}
                </small>
              </span>
            </label>
          )}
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
            {dir.recovering ? (
              <span role="status">{t('正在重连…', 'Reconnecting…')}</span>
            ) : dir.busy ? (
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
                    {source.saved && <span className="saved-label">{t('已记住 · ', 'Remembered · ')}</span>}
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
                      : source.saved
                        ? t('断开并忘记', 'Disconnect and forget')
                        : t('断开', 'Disconnect')
                  }
                  onClick={() => {
                    dir.remove(source)
                    detached(source.prefix)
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
          {!single &&
            !ids.length &&
            !selectedOnly &&
            suggested.length >= 2 &&
            capacity >= suggested.length && (
              <button
                type="button"
                className="suggest-models"
                onClick={() => select(suggested.map((row) => row.id))}
              >
                <Plus />
                {t('跨厂商组合', 'Pick across providers')}
                <span>{suggested.map((row) => row.model.name).join(' + ')}</span>
              </button>
            )}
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
