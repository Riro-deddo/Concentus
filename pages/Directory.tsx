import { useEffect, useMemo, useState, useRef } from 'react'
import { X, Plus, Check, Cable, RefreshCw, Unplug, Search, ArrowUpRight, Globe2 } from 'lucide-react'
import {
  beginOpenRouterLogin,
  createConnection,
  validateBaseURL,
  type Connection,
  type Model,
} from './api.mjs'
import type { Lang } from './engine.mjs'
import { external, type Words } from './model'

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
  const [count, more] = useState(50)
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
      search('')
    }
  }
  const found = [...dir.routes.values()].filter(({ model, conn }) =>
    (model.name + ' ' + model.id + ' ' + conn.label).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const picked = ids.filter((id) => dir.routes.has(id))
  return (
    <dialog className="picker" ref={dialog} onCancel={cancel} aria-labelledby="picker-heading">
      <div className="job-bar">
        <h2 id="picker-heading">{t('连接模型', 'Connect models')}</h2>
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
          {dir.sources.map((source) => (
            <div key={source.prefix} className="endpoint">
              <div>
                <b>{new URL(source.conn.baseURL).host}</b>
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
                  if (dir.sources.length === 1) setForm(true)
                }}
              >
                <Unplug />
              </button>
            </div>
          ))}
          <div className="filterbar">
            <label>
              <Search />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  more(50)
                }}
                placeholder={t('搜索厂商或模型', 'Search models or providers')}
              />
            </label>
            <button
              className="light add-source"
              onClick={() => {
                setForm(true)
                choose('gateway')
              }}
              disabled={dir.busy}
            >
              <Plus />
              {t('连接', 'Add')}
            </button>
          </div>
          <div className="choices">
            {found.slice(0, count).map(({ model, id, conn }) => (
              <button
                key={id}
                data-model={model.id}
                aria-pressed={ids.includes(id)}
                onClick={() =>
                  select(ids.includes(id) ? ids.filter((x) => x !== id) : single ? [id] : [...ids, id])
                }
              >
                <span>
                  {model.name}
                  <small>
                    {new URL(conn.baseURL).host} · {model.id}
                  </small>
                </span>
                {model.inputPrice !== undefined && model.outputPrice !== undefined && (
                  <small>
                    ${model.inputPrice} / ${model.outputPrice}
                  </small>
                )}
                <b>{ids.includes(id) && <Check />}</b>
              </button>
            ))}
            {found.length > count && (
              <button onClick={() => more(count + 50)}>{t('显示更多', 'Show more')}</button>
            )}
            {!found.length && <p>{t('没有匹配的模型', 'No models found')}</p>}
          </div>
          <div className="pick-actions">
            <small>
              {t('价格为每百万输入 / 输出 token 的美元价', 'USD per million input / output tokens')}
            </small>
            <button
              className="primary apply-models"
              disabled={picked.length === 0 || picked.length > 64 || dir.busy}
              onClick={() => {
                apply(picked)
                cancel()
              }}
            >
              {t('选用', 'Use')} ({picked.length})
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}
