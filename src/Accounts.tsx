import { useState, type FormEvent } from 'react'
import { ArrowUpRight, Check, KeyRound, LockKeyhole, Plus, ShieldCheck } from 'lucide-react'
import { api, available, cloud, isCloud, sources, statuses, type Client, type Provider } from './data'
import { Logo, Modal } from './ui'

type Props = {
  showClients: () => void
  clients: Client[]
  update: (client: Client) => void
  use: (provider: Provider) => void
  notify: (msg: string) => void
  refresh: () => void
}
const platforms = {
  deepseek: 'DeepSeek 开放平台',
  zhipu: '智谱开放平台',
  moonshot: '月之暗面',
  qwen: '阿里云百炼',
  doubao: '火山方舟',
  siliconflow: '硅基流动中国站',
  hunyuan: '腾讯云 TokenHub',
  qianfan: '百度智能云',
  minimax: 'MiniMax 中国站',
  stepfun: '阶跃星辰开放平台',
  ling: '蚂蚁集团',
  anthropic: 'Claude Console',
  openai: 'OpenAI Platform',
  google: 'Google AI Studio',
  meta: 'Meta Model API',
  bedrock: 'AWS · us-west-2',
  mistral: 'Mistral Studio',
  xai: 'xAI',
  subq: 'Subquadratic',
  openrouter: '第三方聚合平台',
}

export function AuthForm({
  client,
  close,
  update,
  refresh,
  notify,
}: Pick<Props, 'update' | 'refresh' | 'notify'> & { client: Client; close: () => void }) {
  const { id, models } = client
  const source = sources[id]
  const service = isCloud(id) ? cloud[id] : null
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [model, setModel] = useState(models[0] || '')
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    const form = e.currentTarget
    const fields = Object.fromEntries(new FormData(form))
    setPending(true)
    setError('')
    const request = api('connect', { provider: id, ...fields })
    const secret = form.querySelector<HTMLInputElement>('input[type="password"]')!
    secret.value = ''
    try {
      const data = await (await request).json()
      update(data.client)
      notify(
        service
          ? data.client.discoveryError ||
              (data.client.accountModels
                ? '已读取 ' +
                  data.client.accountModels.length +
                  ' 个目录条目。「我的模型」只列出已确认权限的型号。'
                : '密钥已配置，调用权限以执行结果为准。')
          : '已登录 ' + source.name,
      )
      close()
    } catch (err) {
      setError((err as Error).message)
      secret.focus()
      if (!service) refresh()
    } finally {
      setPending(false)
    }
  }
  return (
    <Modal
      close={() => {
        if (!pending) close()
      }}
      title={(service ? '配置 ' : '登录 ') + source.name}
    >
      <form autoComplete="off" onSubmit={submit}>
        {service ? (
          <>
            <p>{source.hint}</p>
            <a className="text" href={source.url} target="_blank" rel="noreferrer">
              到官网登录并获取 API Key <ArrowUpRight />
            </a>
            <label>
              API Key
              <input
                name="apiKey"
                type="password"
                placeholder="粘贴密钥，请勿输入网站密码"
                autoComplete="off"
                minLength={8}
                maxLength={4096}
                required
              />
            </label>
            <label>
              默认模型 ID
              <input
                name="model"
                list={models.length > 8 ? 'auth-presets' : undefined}
                autoComplete="off"
                spellCheck={false}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                maxLength={128}
                required
              />
            </label>
            {models.length > 8 ? (
              <datalist id="auth-presets">
                {models.map((m) => (
                  <option value={m} key={m} />
                ))}
              </datalist>
            ) : (
              <div className="presets">
                {models.map((m) => (
                  <button type="button" key={m} aria-pressed={model === m} onClick={() => setModel(m)}>
                    {model === m && <Check />}
                    {m}
                  </button>
                ))}
              </div>
            )}
            <small className="auth-note">
              密钥仅保留在本机服务内存。
              {client.canDiscover && '开启账号发现时，连接后会向服务商查询模型清单。'}任务发送至{' '}
              {new URL(service.endpoint).hostname}，调用可能计费。
            </small>
          </>
        ) : (
          <>
            {id === 'pangu' ? (
              <>
                <p>仅支持西南-贵阳一的盘古 V1 文本对话。请使用仅有推理权限的 IAM 子用户，勿填主账号密码。</p>
                <label>
                  所属账号名
                  <input name="domain" placeholder="华为云账号名" required maxLength={128} />
                </label>
                <label>
                  IAM 用户名
                  <input name="username" autoComplete="off" required maxLength={128} />
                </label>
                <label>
                  模型部署 ID
                  <input
                    name="model"
                    placeholder="部署详情页中的 deployment_id"
                    pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,127}"
                    required
                    maxLength={128}
                  />
                </label>
              </>
            ) : (
              <>
                <p>仅使用这台电脑上的 Open WebUI 账号。请确认以下地址由你信任的 Open WebUI 服务占用。</p>
                <p className="summary">{client.origin}</p>
                <label>
                  邮箱
                  <input
                    type="email"
                    name="email"
                    placeholder="你的 Open WebUI 登录邮箱"
                    autoComplete="off"
                    required
                    maxLength={320}
                  />
                </label>
              </>
            )}
            <label>
              {id === 'pangu' ? 'IAM 用户密码' : 'Open WebUI 密码'}
              <input name="password" type="password" autoComplete="off" required maxLength={4096} />
            </label>
            <small className="auth-note">
              密码只发给{id === 'pangu' ? '华为云 IAM 认证服务' : '上述本机服务'}，不保存。会话在本机最多保留
              15 分钟。暂不支持双因素认证。
            </small>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="outline" type="button" disabled={pending} onClick={close}>
            取消
          </button>
          <button className="primary" type="submit" disabled={pending}>
            <LockKeyhole />
            {pending ? '正在连接…' : service ? '使用密钥' : '登录并连接'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Accounts(p: Props) {
  const [editing, edit] = useState<Client | null>(null)
  const [busy, setBusy] = useState(false)
  async function disconnect(id: Provider) {
    setBusy(true)
    try {
      const { client } = await (await api('disconnect', { provider: id })).json()
      p.update(client)
      p.notify(sources[id].name + ' 已断开，本机凭据已清除。')
    } catch (err) {
      p.notify((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const keys = p.clients.some((c) => isCloud(c.id))
  return (
    <>
      <p className="auth-intro">
        {keys ? (
          '在服务商官网登录并获取 API Key。聊天会员与 API 额度可能分开计费。'
        ) : (
          <>
            以下服务支持账号密码登录。使用 ChatGPT 或千问国际版订阅，请前往{' '}
            <button className="text" onClick={p.showClients}>
              本机客户端
            </button>{' '}
            授权。
          </>
        )}
      </p>
      <div className={'provider-grid' + (keys ? '' : ' account-grid')}>
        {p.clients.map((client) => {
          const { id, status, models } = client
          const source = sources[id]
          const connected = available(client)
          return (
            <article key={id}>
              <div className="name">
                <Logo id={id} />
                <div className="grow">
                  <h3>{source.name}</h3>
                  <small>
                    {isCloud(id) ? platforms[id] : id === 'pangu' ? 'IAM 用户登录' : '本机邮箱登录'}
                  </small>
                </div>
                {(connected || status === 'ready') && (
                  <span className={'status ' + status}>{statuses[status]}</span>
                )}
              </div>
              {!isCloud(id) && (
                <p>
                  {status === 'ready' ? client.detail : source.hint}
                  {client.expiresAt &&
                    ' 本机会话将于 ' +
                      new Date(client.expiresAt).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      }) +
                      ' 到期。'}
                </p>
              )}
              {(keys || connected) && (
                <div className="default-model" title={models.join(' · ')}>
                  {models[0]}
                </div>
              )}
              {client.accountModels && (
                <small className="discovery-meta">
                  目录收录 {client.accountModels.length} 款 · 已确认 {client.verifiedModels?.length ?? 0} 款
                </small>
              )}
              {client.discoveryError && (
                <small className="discovery-meta error">{client.discoveryError}</small>
              )}
              <div className="line">
                {connected || status === 'ready' ? (
                  <button className="muted" disabled={busy} onClick={() => disconnect(id)}>
                    断开连接
                  </button>
                ) : (
                  <a className="text" href={source.url} target="_blank" rel="noreferrer">
                    {keys ? '获取密钥' : '官方指引'}
                    <ArrowUpRight />
                  </a>
                )}
                {connected ? (
                  <button className="outline" disabled={busy} onClick={() => p.use(id)}>
                    <Plus />
                    选用
                  </button>
                ) : (
                  <button className="outline" disabled={busy} onClick={() => edit(client)}>
                    {keys ? <KeyRound /> : <LockKeyhole />}
                    {keys ? '配置密钥' : '账号登录'}
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>
      <small className="session-note">
        <ShieldCheck />
        {keys
          ? '密钥仅保留在本机服务内存中。断开连接或停止服务即可清除。'
          : '密码只用于登录。会话到期后需重新登录。'}
      </small>
      {editing && (
        <AuthForm
          client={editing}
          close={() => edit(null)}
          update={p.update}
          notify={p.notify}
          refresh={p.refresh}
        />
      )}
    </>
  )
}
