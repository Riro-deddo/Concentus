import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CirclePause, CirclePlay, RefreshCw, ShieldCheck } from 'lucide-react'
import { api, available, isCloud, cloud, type Client } from './data'
import { t } from './i18n'
import {
  apiAction,
  apiError,
  setApiPaused,
  type ApiAction,
  type ApiIssue,
  type ApiSettings as Saved,
} from './apiNetwork'
import './api-settings.css'
import { ExitLocation } from './ExitLocation'

type Props = { client: Client; onUpdate: (client: Client) => void }

function pauseLabel(paused: boolean) {
  return paused ? (
    <>
      <CirclePlay /> {t('恢复连接', 'Resume')}
    </>
  ) : (
    <>
      <CirclePause /> {t('暂停连接', 'Pause')}
    </>
  )
}

export function ApiRunPause({ client, onUpdate }: Props) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const status = client.apiStatus
  if (!isCloud(client.id) || !status) return null
  const { revision, paused } = status
  async function change() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      onUpdate((await setApiPaused(client.id, revision, !paused)).client)
    } catch (err) {
      const issue = err as ApiIssue
      if (issue.client) onUpdate(issue.client)
      setError(issue.message)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="api-run-pause">
      <small>
        {cloud[client.id].name} ·{' '}
        {paused
          ? t('已暂停，恢复不会自动重发', 'Paused. Resuming will not resend requests.')
          : t('已发出的请求可能计费', 'Requests already sent may incur charges.')}
      </small>
      <button
        type="button"
        className="text"
        disabled={pending || status.reason === 'external' || (paused && status.reason === 'reviewing')}
        onClick={change}
      >
        {pauseLabel(paused)}
      </button>
      {error && (
        <small className="error" role="alert">
          {error}
        </small>
      )}
    </div>
  )
}

function Toggle({
  label,
  checked,
  change,
}: {
  label: string
  checked: boolean
  change: (value: boolean) => void
}) {
  return (
    <div className="settings-list api-switch">
      <button type="button" role="switch" aria-checked={checked} onClick={() => change(!checked)}>
        {label}
        <i />
      </button>
    </div>
  )
}

function useWaitSeconds(retryAt = 0) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    if (retryAt <= Date.now()) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (retryAt <= Date.now()) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [retryAt])
  return Math.max(0, Math.ceil((retryAt - now) / 1000))
}

function editable(s: Saved) {
  return {
    enabled: s.enabled,
    type: s.type,
    host: s.host,
    port: String(s.port),
    auth: s.auth,
    autoRefresh: s.autoRefresh,
    maxCalls: s.maxCalls === undefined ? null : String(s.maxCalls),
    maxOutput: s.maxOutput === undefined ? null : String(s.maxOutput),
  }
}

function numberWithin(value: string, max: number) {
  return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max
}

type Draft = ReturnType<typeof editable>
type Action = ApiAction['action']

export default function ApiSettings({
  client,
  onUpdate,
  close,
  onWriting,
}: Props & { close: () => void; onWriting: (writing: boolean) => void }) {
  const [saved, setSaved] = useState<Saved>()
  const [draft, setDraft] = useState<Draft>()
  const [pending, setPending] = useState<Action>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [credentialsEdited, setCredentialsEdited] = useState(false)
  const username = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  const seconds = useWaitSeconds(saved?.retryAt)

  useEffect(() => {
    const load = new AbortController()
    api('network/' + client.id, undefined, load.signal)
      .then((response) => response.json())
      .then(({ settings }: { settings: Saved }) => {
        if (load.signal.aborted) return
        setDraft(editable(settings))
        setSaved(settings)
      })
      .catch((err: ApiIssue) => {
        if (!load.signal.aborted) setError(apiError(err.code))
      })
    return () => {
      load.abort()
      active.current?.abort()
    }
  }, [client.id])

  if (!isCloud(client.id)) return null
  if (!saved || !draft)
    return error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <p role="status">{t('正在读取本机设置…', 'Loading local settings…')}</p>
    )

  const sameAddress =
    draft.type === saved.type && draft.host.trim() === saved.host && Number(draft.port) === saved.port
  const reuse = saved.auth && saved.hasCredentials && sameAddress
  const networkEdited =
    draft.enabled !== saved.enabled ||
    (draft.enabled && (!sameAddress || draft.auth !== saved.auth || credentialsEdited))
  const savedBlocked = saved.corrupt || (saved.auth && !saved.hasCredentials) || saved.reason === 'reviewing'
  const canQuery =
    client.canDiscover &&
    saved.reason !== 'offline' &&
    available(client) &&
    !saved.paused &&
    !savedBlocked &&
    !networkEdited &&
    !seconds
  const canPause = !pending || pending === 'test' || pending === 'query'
  const needsRepair = saved.corrupt && !draft.enabled
  const disabling = saved.enabled && !draft.enabled
  const current = saved.corrupt
    ? t('配置需修复', 'Repair required')
    : saved.enabled
      ? saved.type.toUpperCase() + t(' 代理', ' proxy')
      : t('沿用当前网络', 'Current network')
  const warning = saved.corrupt
    ? apiError('corrupt')
    : saved.reason === 'reviewing'
      ? apiError('reviewing')
      : savedBlocked
        ? t('请重新输入代理凭据并保存。', 'Enter and save proxy credentials for this session.')
        : saved.reason && !['paused', 'cooldown', 'api429'].includes(saved.reason)
          ? apiError(saved.reason)
          : ''

  function change(delta: Partial<Draft>) {
    setDraft((prev) => prev && { ...prev, ...delta })
    setError('')
    setMessage('')
    setConfirmClear(false)
    if ('host' in delta || 'port' in delta || 'type' in delta || 'auth' in delta || 'enabled' in delta)
      setCredentialsEdited(false)
  }

  // A pause supersedes a pending list query. Its late response cannot restore an older route.
  async function run(request: ApiAction) {
    if (!saved || (active.current && !(canPause && request.action === 'pause'))) return
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { action } = request
    setPending(action)
    onWriting(action !== 'test' && action !== 'query')
    setError('')
    setMessage('')
    setConfirmClear(false)
    try {
      const reply = await apiAction(client.id, saved.revision, request, controller.signal)
      if (controller.signal.aborted) return
      if (action === 'test') {
        setMessage(
          t(
            '已建立安全连接。未验证账号，未修改设置。',
            'Secure connection established. No account check or settings change.',
          ),
        )
        return
      }
      const { settings, client: updated } = reply
      setSaved(settings)
      onUpdate(updated)
      if (action === 'reload') {
        setDraft(editable(settings))
        setCredentialsEdited(false)
      } else if (action === 'save' || action === 'clear') {
        setDraft((prev) =>
          action === 'clear' && prev
            ? {
                ...editable(settings),
                autoRefresh: prev.autoRefresh,
                maxCalls: prev.maxCalls,
                maxOutput: prev.maxOutput,
              }
            : editable(settings),
        )
        if (username.current) username.current.value = ''
        if (password.current) password.current.value = ''
        setCredentialsEdited(false)
        setMessage(
          action === 'save'
            ? t('设置已保存在本机。', 'Settings saved locally.')
            : t('已清除代理，保留密钥和任务。', 'Proxy cleared. The API key and tasks are unchanged.'),
        )
      } else if (action === 'query') {
        const count = updated.accountModels?.length ?? 0
        setMessage(t('已读取模型清单，共 ' + count + ' 款。', 'Model list refreshed · ' + count))
      } else {
        setMessage(
          settings.paused
            ? t('已暂停。已发出的请求可能计费。', 'Paused. Requests already sent may incur charges.')
            : t('连接已恢复，未自动重发任务。', 'Connection resumed. No tasks were resent.'),
        )
      }
    } catch (err) {
      if (controller.signal.aborted) return
      const issue = err as ApiIssue
      if (issue.client) onUpdate(issue.client)
      // Never grant the old draft access to a new route, even if another window edited it.
      if (issue.code === 'stale') {
        setSaved(undefined)
        setDraft(undefined)
      } else if (issue.settings) setSaved(issue.settings)
      setError(issue.message)
    } finally {
      if (!controller.signal.aborted) {
        active.current = null
        setPending(undefined)
        onWriting(false)
      }
    }
  }

  if (saved.reason === 'external')
    return (
      <div className="api-settings">
        <p role="alert">{error || apiError('external')}</p>
        <button className="outline" disabled={!!pending} onClick={() => void run({ action: 'reload' })}>
          {t('重新读取设置', 'Reload settings')}
        </button>
      </div>
    )

  function submit(action: 'save' | 'test', e?: FormEvent) {
    e?.preventDefault()
    if (!saved || !draft || active.current || needsRepair || confirmClear) return
    if (action === 'test' && disabling) return setError(apiError('directTest'))
    const { enabled, type, host, port, auth, autoRefresh, maxCalls, maxOutput } = draft
    const user = username.current?.value || ''
    const pass = password.current?.value || ''
    setMessage('')
    if (enabled) {
      if (!host.trim() || /[\s@/?#\\]/.test(host.trim())) return setError(apiError('host'))
      if (!numberWithin(port, 65535)) return setError(apiError('port'))
      if (auth && (!reuse || user || pass) && !(user && pass)) return setError(apiError('credentials'))
    }
    if (action === 'save') {
      if (maxCalls !== null && !numberWithin(maxCalls, 10000))
        return setError(t('调用次数须为 1 至 10000 的整数。', 'Enter a call limit from 1 to 10,000.'))
      if (maxOutput !== null && !numberWithin(maxOutput, 65536))
        return setError(
          t('输出上限须为 1 至 65536 的整数。', 'Enter an output limit from 1 to 65,536 tokens.'),
        )
    }
    void run({
      action,
      settings: {
        enabled,
        type: enabled ? type : saved.type,
        host: enabled ? host.trim() : saved.host,
        port: enabled ? Number(port) : saved.port,
        auth: enabled && auth,
        ...(enabled && auth && user && pass ? { username: user, password: pass } : {}),
        autoRefresh: !disabling && autoRefresh,
        ...(action === 'save' && maxCalls ? { maxCalls: Number(maxCalls) } : {}),
        ...(action === 'save' && maxOutput ? { maxOutput: Number(maxOutput) } : {}),
      },
    })
  }

  return (
    <form className="api-settings" autoComplete="off" noValidate onSubmit={(e) => submit('save', e)}>
      <div className="api-current">
        <div>
          <strong>
            {saved.paused ? t('已暂停 · ', 'Paused · ') : t('已保存 · ', 'Saved · ')}
            {current}
          </strong>
          <small>
            {t('仅用于此 API 连接 · ', 'Only for this API connection · ') +
              new URL(cloud[client.id].endpoint).hostname}
          </small>
        </div>
        <button
          type="button"
          className="outline"
          disabled={!canPause || ((!!pending || saved.reason === 'reviewing') && saved.paused)}
          onClick={() => run({ action: saved.paused ? 'resume' : 'pause' })}
        >
          {pauseLabel(saved.paused)}
        </button>
      </div>
      {!!seconds && (
        <small className="error" role="timer">
          {t(
            '服务商限流，' + seconds + ' 秒后可手动重试。',
            'Rate limited. Retry manually in ' + seconds + 's.',
          )}
        </small>
      )}
      {warning && warning !== error && <small className="error">{warning}</small>}
      <fieldset disabled={!!pending}>
        <Toggle
          label={t('使用自定义代理', 'Use custom proxy')}
          checked={draft.enabled}
          change={(enabled) => change({ enabled, auth: enabled && sameAddress && saved.auth })}
        />
        {draft.enabled ? (
          <>
            <div className="api-host">
              <label>
                {t('类型', 'Type')}
                <select
                  aria-label={t('类型', 'Type')}
                  value={draft.type}
                  onChange={(e) =>
                    change({ type: e.target.value === 'https' ? 'https' : 'http', auth: false })
                  }
                >
                  <option value="http">HTTP</option>
                  <option value="https">HTTPS</option>
                </select>
              </label>
              <label>
                {t('主机名或 IP 地址', 'Hostname or IP')}
                <input
                  dir="ltr"
                  value={draft.host}
                  onChange={(e) => change({ host: e.target.value })}
                  spellCheck={false}
                  placeholder="proxy.example.com"
                  maxLength={256}
                />
              </label>
              <label>
                {t('端口', 'Port')}
                <input
                  dir="ltr"
                  inputMode="numeric"
                  value={draft.port}
                  onChange={(e) => change({ port: e.target.value })}
                  maxLength={6}
                />
              </label>
            </div>
            {draft.type === 'https' ? (
              <Toggle
                label={t('代理身份验证', 'Proxy authentication')}
                checked={draft.auth}
                change={(auth) => change({ auth })}
              />
            ) : (
              <small>
                {t(
                  '仅 HTTPS 代理支持用户名和密码。',
                  'Username and password authentication requires an HTTPS proxy.',
                )}
              </small>
            )}
            {draft.auth && (
              <div className="api-login" key={JSON.stringify([draft.host, draft.port])}>
                <label>
                  {t('代理用户名', 'Proxy username')}
                  <input
                    ref={username}
                    maxLength={1025}
                    autoComplete="off"
                    spellCheck={false}
                    onInput={() => {
                      change({})
                      setCredentialsEdited(true)
                    }}
                  />
                </label>
                <label>
                  {t('代理密码', 'Proxy password')}
                  <input
                    ref={password}
                    maxLength={1025}
                    type="password"
                    autoComplete="new-password"
                    onInput={() => {
                      change({})
                      setCredentialsEdited(true)
                    }}
                  />
                </label>
                <small>
                  {reuse && t('两项留空可沿用当前凭据。', 'Leave both blank to keep current credentials. ')}
                  {t(
                    '凭据仅用于本次服务会话，重启后须重新输入。',
                    'Credentials expire when the local service restarts.',
                  )}
                </small>
              </div>
            )}
            <small>
              {t(
                '服务商通常看到代理的出口 IP。代理可见连接信息，若设备信任其解密证书，还可能读取内容。连接失败不会切换到直连。',
                'Providers usually see the proxy exit IP. The proxy sees connection metadata and may read content if your device trusts its inspection certificate. No direct fallback.',
              )}
              {client.id === 'openrouter' &&
                t('公开目录也使用此代理。', ' The public catalog also uses this proxy.')}
            </small>
            {networkEdited || pending || confirmClear ? (
              networkEdited && (
                <small>
                  {t('请先保存代理，再检测出口 IP。', 'Save the proxy before checking its exit IP.')}
                </small>
              )
            ) : (
              <ExitLocation key={saved.revision} provider={client.id} status={saved} />
            )}
          </>
        ) : (
          <small>
            {disabling
              ? t(
                  '保存后将使用当前网络，清除代理凭据并关闭自动查询。',
                  'Saving switches to the current network, clears proxy credentials and turns off automatic model queries.',
                )
              : saved.host
                ? t(
                    '保存后保留地址和端口，清除代理凭据。',
                    'Saving keeps the address and port but clears proxy credentials.',
                  )
                : t('无需填写地址，沿用当前网络。', 'No address needed. Keep using the current network.')}
          </small>
        )}
        <div className="api-test">
          <button
            className="text"
            type="button"
            disabled={needsRepair || disabling || saved.reason === 'offline' || saved.reason === 'reviewing'}
            onClick={() => submit('test')}
          >
            <ShieldCheck />{' '}
            {pending === 'test' ? t('正在测试…', 'Testing…') : t('测试连接', 'Test connection')}
          </button>
          <small>
            {disabling
              ? apiError('directTest')
              : t(
                  '按表单测试加密连接，不发送 API Key 或任务。',
                  'Tests TLS with this form. No API key or task is sent.',
                )}
          </small>
        </div>
      </fieldset>
      {client.canDiscover && (
        <fieldset disabled={!!pending || disabling}>
          <Toggle
            label={t('自动刷新模型列表', 'Auto-refresh model list')}
            checked={!disabling && draft.autoRefresh}
            change={(autoRefresh) => change({ autoRefresh })}
          />
          <small>
            {t(
              '定期刷新还需在模型库开启「自动查询账号模型」。手动查询只读取模型列表。',
              'Scheduled refresh also requires “Discover account models” in the model library. Manual queries only fetch the model list.',
            )}
          </small>
          <div className="api-test">
            <button
              className="text"
              disabled={!canQuery}
              type="button"
              onClick={() => run({ action: 'query' })}
            >
              <RefreshCw className={pending === 'query' ? 'spin' : ''} />
              {pending === 'query' ? t('查询中…', 'Loading…') : t('查询模型', 'List models')}
            </button>
            <small>
              {!available(client)
                ? t('请先保存 API Key。', 'Save your API key first.')
                : networkEdited
                  ? t('先保存网络设置再查询。', 'Save your network settings first.')
                  : t('使用已保存的连接。', 'Uses the saved connection.')}
            </small>
          </div>
        </fieldset>
      )}
      <fieldset disabled={!!pending}>
        <Toggle
          label={t('额外调用次数限制', 'Limit calls per task')}
          checked={draft.maxCalls !== null}
          change={(on) => change({ maxCalls: on ? '2' : null })}
        />
        {draft.maxCalls !== null && (
          <label className="api-cap">
            {t('每个任务最多调用次数', 'Calls per task')}
            <input
              inputMode="numeric"
              maxLength={6}
              value={draft.maxCalls}
              onChange={(e) => change({ maxCalls: e.target.value })}
            />
          </label>
        )}
        <Toggle
          label={t('限制单次输出', 'Limit output per call')}
          checked={draft.maxOutput !== null}
          change={(on) => change({ maxOutput: on ? '4096' : null })}
        />
        {draft.maxOutput !== null && (
          <label className="api-cap">
            {t('每次最多输出 Token', 'Output tokens per call')}
            <input
              inputMode="numeric"
              maxLength={6}
              value={draft.maxOutput}
              onChange={(e) => change({ maxOutput: e.target.value })}
            />
          </label>
        )}
        <small>
          {client.id !== 'openrouter' && t('费用未知。', 'Cost unknown. ')}
          {t(
            '仅限此连接，包含复核和接力，不计模型查询。',
            'Only for this connection, including reviews and relays. List queries do not count.',
          )}
        </small>
      </fieldset>
      <div className="api-footer">
        {error && (
          <small className="error" role="alert">
            {error}
          </small>
        )}
        {message && (
          <small className="api-success" role="status">
            {message}
          </small>
        )}
        {networkEdited && !message && !error && !confirmClear && (
          <small>{t('保存后才会切换网络。', 'Save to switch networks.')}</small>
        )}
        {confirmClear && (
          <small role="alert">
            {t(
              '清除后将使用当前网络，删除代理地址和凭据并关闭自动查询，保留 API Key、任务及调用限制。',
              'Use the current network, remove the proxy address and credentials, and disable automatic model queries? Your API key, tasks and limits remain.',
            )}
          </small>
        )}
        <div className="actions">
          {(saved.host || saved.corrupt) && (
            <button
              type="button"
              className="text danger left"
              disabled={!!pending}
              onClick={() => (confirmClear ? run({ action: 'clear' }) : setConfirmClear(true))}
            >
              {confirmClear ? t('确认清除', 'Confirm clear') : t('清除代理', 'Clear proxy')}
            </button>
          )}
          <button
            className="outline"
            type="button"
            disabled={!!pending && !canPause}
            onClick={() => (confirmClear ? setConfirmClear(false) : close())}
          >
            {confirmClear ? t('取消', 'Cancel') : t('关闭', 'Close')}
          </button>
          {!confirmClear && (
            <button className="primary" type="submit" disabled={!!pending || needsRepair}>
              {pending === 'save' ? t('保存中…', 'Saving…') : t('保存', 'Save')}
            </button>
          )}
        </div>
      </div>
    </form>
  )
}
