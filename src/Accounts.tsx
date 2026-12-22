import { locale, t, systemText } from './i18n'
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
function platformLabels() {
  return {
    deepseek: t('DeepSeek 开放平台', 'DeepSeek Platform'),
    zhipu: t('智谱开放平台', 'Zhipu AI Platform'),
    moonshot: t('月之暗面', 'Moonshot AI'),
    qwen: t('阿里云百炼', 'Alibaba Cloud Model Studio'),
    doubao: t('火山方舟', 'Volcengine Ark'),
    siliconflow: t('硅基流动中国站', 'SiliconFlow China'),
    hunyuan: t('腾讯云 TokenHub', 'Tencent Cloud TokenHub'),
    qianfan: t('百度智能云', 'Baidu AI Cloud'),
    minimax: t('MiniMax 中国站', 'MiniMax China'),
    stepfun: t('阶跃星辰开放平台', 'StepFun Platform'),
    ling: t('蚂蚁集团', 'Ant Group'),
    anthropic: 'Claude Console',
    openai: 'OpenAI Platform',
    google: 'Google AI Studio',
    meta: 'Meta Model API',
    bedrock: 'AWS · us-west-2',
    mistral: 'Mistral Studio',
    xai: 'xAI',
    subq: 'Subquadratic',
    openrouter: t('第三方聚合平台', 'Third-party platform'),
  }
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
          ? (data.client.discoveryError && systemText(data.client.discoveryError)) ||
              (data.client.accountModels
                ? t(
                    `已读取 ${data.client.accountModels.length} 个目录条目。「我的模型」只列出已确认权限的型号。`,
                    `Loaded ${data.client.accountModels.length} catalog ${data.client.accountModels.length === 1 ? 'entry' : 'entries'}. Only verified models appear in My models.`,
                  )
                : t(
                    '密钥已配置，调用权限以执行结果为准。',
                    'API key added. Access will be checked when you run a task.',
                  ))
          : t('已登录 ', 'Signed in to ') + source.name,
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
      title={(service ? t('配置 ', 'Set up ') : t('登录 ', 'Sign in to ')) + source.name}
    >
      <form autoComplete="off" onSubmit={submit}>
        {service ? (
          <>
            <p>{source.hint}</p>
            <a className="text" href={source.url} target="_blank" rel="noreferrer">
              {t('到官网登录并获取 API Key', 'Get an API key')} <ArrowUpRight />
            </a>
            <label>
              API Key
              <input
                name="apiKey"
                type="password"
                placeholder={t('粘贴密钥，请勿输入网站密码', 'Paste only your API key')}
                autoComplete="off"
                minLength={8}
                maxLength={4096}
                required
              />
            </label>
            <label>
              {t('默认模型 ID', 'Default model ID')}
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
              {t(
                '密钥仅保留在本机服务内存。',
                'Never enter your website password. The key stays in local server memory. ',
              )}
              {client.canDiscover &&
                t(
                  '开启账号发现时，连接后会向服务商查询模型清单。',
                  'When discovery is enabled, Concentus requests a model list from the provider after connecting. ',
                )}
              {t('任务发送至 ', 'Tasks go to ')}
              {new URL(service.endpoint).hostname}
              {t('，调用可能计费。', '. Charges may apply.')}
            </small>
          </>
        ) : (
          <>
            {id === 'pangu' ? (
              <>
                <p>
                  {t(
                    '仅支持西南-贵阳一的盘古 V1 文本对话。请使用仅有推理权限的 IAM 子用户，勿填主账号密码。',
                    'Only Pangu V1 text chat in Southwest China (Guiyang 1) is supported. Use an IAM user with inference permissions only. Never enter your main account password.',
                  )}
                </p>
                <label>
                  {t('所属账号名', 'Account name')}
                  <input
                    name="domain"
                    placeholder={t('华为云账号名', 'Huawei Cloud account name')}
                    required
                    maxLength={128}
                  />
                </label>
                <label>
                  {t('IAM 用户名', 'IAM username')}
                  <input name="username" autoComplete="off" required maxLength={128} />
                </label>
                <label>
                  {t('模型部署 ID', 'Model deployment ID')}
                  <input
                    name="model"
                    placeholder={t('部署详情页中的 deployment_id', 'deployment_id')}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,127}"
                    required
                    maxLength={128}
                  />
                </label>
              </>
            ) : (
              <>
                <p>
                  {t(
                    '仅使用这台电脑上的 Open WebUI 账号。请确认以下地址由你信任的 Open WebUI 服务占用。',
                    'Use a local Open WebUI account. Make sure the address below belongs to a trusted Open WebUI service on this computer.',
                  )}
                </p>
                <p className="summary">{client.origin}</p>
                <label>
                  {t('邮箱', 'Email')}
                  <input
                    type="email"
                    name="email"
                    placeholder={t('你的 Open WebUI 登录邮箱', 'Your Open WebUI sign-in email')}
                    autoComplete="off"
                    required
                    maxLength={320}
                  />
                </label>
              </>
            )}
            <label>
              {id === 'pangu'
                ? t('IAM 用户密码', 'IAM user password')
                : t('Open WebUI 密码', 'Open WebUI password')}
              <input name="password" type="password" autoComplete="off" required maxLength={4096} />
            </label>
            <small className="auth-note">
              {t('密码只发给', 'Your password goes only to ')}
              {id === 'pangu'
                ? t('华为云 IAM 认证服务', 'Huawei Cloud IAM')
                : t('上述本机服务', 'the local service above')}
              {t(
                '，不保存。会话在本机最多保留 15 分钟。暂不支持双因素认证。',
                '. Concentus never saves it. Local sessions last up to 15 minutes. Two-factor authentication is unavailable.',
              )}
            </small>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {systemText(error)}
          </p>
        )}
        <div className="actions">
          <button className="outline" type="button" disabled={pending} onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button className="primary" type="submit" disabled={pending}>
            <LockKeyhole />
            {pending
              ? t('正在连接…', 'Connecting…')
              : service
                ? t('使用密钥', 'Use key')
                : t('登录并连接', 'Sign in')}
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
      p.notify(sources[id].name + t(' 已断开，本机凭据已清除。', ' disconnected. Local credentials cleared.'))
    } catch (err) {
      p.notify(systemText((err as Error).message))
    } finally {
      setBusy(false)
    }
  }
  const platforms = platformLabels()
  const keys = p.clients.some((c) => isCloud(c.id))
  return (
    <>
      <p className="auth-intro">
        {keys ? (
          t(
            '在服务商官网登录并获取 API Key。聊天会员与 API 额度可能分开计费。',
            'Sign in on the provider’s website to get an API key. API usage may be billed separately from a chat subscription.',
          )
        ) : (
          <>
            {t(
              '以下服务支持账号密码登录。使用 ChatGPT 或千问国际版订阅，请前往 ',
              'These services support password sign-in. To connect your ChatGPT or Qwen International subscription, go to ',
            )}
            <button className="text" onClick={p.showClients}>
              {t('本机客户端', 'Clients')}
            </button>
            {t(' 授权。', '.')}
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
                    {isCloud(id)
                      ? platforms[id]
                      : id === 'pangu'
                        ? t('IAM 用户登录', 'IAM sign-in')
                        : t('本机邮箱登录', 'Local email sign-in')}
                  </small>
                </div>
                {(connected || status === 'ready') && (
                  <span className={'status ' + status}>{statuses[status]}</span>
                )}
              </div>
              <div className="provider-detail">
                {!isCloud(id) && (
                  <p>
                    {status === 'ready' ? systemText(client.detail) : source.hint}
                    {client.expiresAt &&
                      t(' 本机会话将于 ', ' This session expires at ') +
                        new Date(client.expiresAt).toLocaleTimeString(locale(), {
                          hour: '2-digit',
                          minute: '2-digit',
                        }) +
                        t(' 到期。', '.')}
                  </p>
                )}
                {(keys || connected) && (
                  <div className="default-model" title={models.join(' · ')}>
                    {models[0]}
                  </div>
                )}
                {client.accountModels && (
                  <small className="discovery-meta">
                    {t(
                      `目录收录 ${client.accountModels.length} 款 · 已确认 ${client.verifiedModels?.length ?? 0} 款`,
                      `${client.accountModels.length} listed · ${client.verifiedModels?.length ?? 0} verified`,
                    )}
                  </small>
                )}
                {client.discoveryError && (
                  <small className="discovery-meta error">{systemText(client.discoveryError)}</small>
                )}
              </div>
              <div className="line">
                {connected || status === 'ready' ? (
                  <button className="muted" disabled={busy} onClick={() => disconnect(id)}>
                    {t('断开连接', 'Disconnect')}
                  </button>
                ) : (
                  <a className="text" href={source.url} target="_blank" rel="noreferrer">
                    {keys ? t('获取密钥', 'Get key') : t('官方指引', 'Setup guide')}
                    <ArrowUpRight />
                  </a>
                )}
                {connected ? (
                  <button className="outline" disabled={busy} onClick={() => p.use(id)}>
                    <Plus />
                    {t('选用', 'Use')}
                  </button>
                ) : (
                  <button className="outline" disabled={busy} onClick={() => edit(client)}>
                    {keys ? <KeyRound /> : <LockKeyhole />}
                    {keys ? t('配置密钥', 'Set up key') : t('账号登录', 'Sign in')}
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
          ? t(
              '密钥仅保留在本机服务内存中。断开连接或停止服务即可清除。',
              'Keys stay in local server memory. Disconnect or stop the server to clear them.',
            )
          : t(
              '密码只用于登录。会话到期后需重新登录。',
              'Passwords are only used for sign-in. Sign in again when your session expires.',
            )}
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
