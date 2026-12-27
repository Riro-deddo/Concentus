import { t } from './i18n'
import { useState } from 'react'
import {
  ArrowUpRight,
  KeyRound,
  ChevronLeft,
  Plus,
  ShieldCheck,
  Split,
  Terminal,
  Workflow,
} from 'lucide-react'
import { AuthForm } from './Accounts'
import { Logo } from './ui'
import './webGroup.css'
import { available, cloud, sideBrowser, web, webIds, type Client, type Provider } from './data'

type Props = {
  desktop: boolean
  clients: Client[]
  use: (id: Provider) => void
  webGroup: (mode: 'parallel' | 'relay', providers: typeof webIds) => void
  update: (client: Client) => void
  refresh: () => void
  notify: (msg: string) => void
}
const linkProps = { target: '_blank', rel: 'noopener noreferrer' }
// The order shown on screen is the order supplied to the relay.
function WebGroup({ webGroup }: Pick<Props, 'webGroup'>) {
  const [chosen, set] = useState(webIds)
  const disabled = chosen.length < 2
  function earlier(index: number) {
    const next = [...chosen]
    const [id] = next.splice(index, 1)
    next.splice(index - 1, 0, id)
    set(next)
  }
  return (
    <section className="web-builder" aria-label={t('网页组合', 'Web group')}>
      <div className="web-builder-title">
        <h3>{t('网页组合', 'Web group')}</h3>
        <small role="status">
          {disabled
            ? t('至少选两家', 'Choose at least two')
            : t('接力按编号顺序进行', 'Relay follows the numbered order')}
        </small>
      </div>
      <div className="web-builder-line">
        <div className="web-group-order">
          {[...chosen, ...webIds.filter((id) => !chosen.includes(id))].map((id) => {
            const index = chosen.indexOf(id)
            const name = cloud[web[id].api].name
            const label = t('将' + name + '前移一位', 'Move ' + name + ' earlier')
            return (
              <div className="web-choice" key={id}>
                <button
                  type="button"
                  aria-pressed={index >= 0}
                  aria-label={name}
                  onClick={() => set(index < 0 ? [...chosen, id] : chosen.filter((item) => item !== id))}
                >
                  {index < 0 ? <Plus aria-hidden /> : <b aria-hidden>{index + 1}</b>}
                  {name}
                </button>
                {index > 0 && (
                  <button
                    type="button"
                    className="web-earlier"
                    title={label}
                    aria-label={label}
                    onClick={() => earlier(index)}
                  >
                    <ChevronLeft aria-hidden />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <div className="web-build-actions">
          <button
            type="button"
            className="outline"
            disabled={disabled}
            onClick={() => webGroup('parallel', chosen)}
          >
            <Split />
            {t('并行对比', 'Compare')}
          </button>
          <button
            type="button"
            className="outline"
            disabled={disabled}
            onClick={() => webGroup('relay', chosen)}
          >
            <Workflow />
            {t('按序接力', 'Relay')}
          </button>
        </div>
      </div>
    </section>
  )
}

export function WebAccounts(p: Props) {
  const [editing, edit] = useState<Client | null>(null)
  return (
    <>
      <p className="auth-intro">
        {p.desktop
          ? t(
              '在右侧浏览器登录官网，任务会沿用这里的登录状态。它与系统浏览器的登录状态相互独立，无需 API Key。',
              'Sign in on the website in the side browser. Web tasks use that session, separate from your default browser. No API key needed.',
            )
          : t(
              '在当前浏览器打开官网并登录。只要登录仍有效，再次打开就能继续使用，无需 API Key。',
              'Sign in on the official website in this browser. You can reuse that session until it expires. No API key needed.',
            )}
      </p>
      <WebGroup webGroup={p.webGroup} />
      <div className="provider-grid web-grid">
        {webIds.map((id) => {
          const { api, url } = web[id]
          const site = p.desktop ? sideBrowser + '?open=' + encodeURIComponent(url) : url
          const client = p.clients.find((c) => c.id === api)
          const connected = available(client)
          return (
            <article key={id}>
              <div className="name">
                <Logo id={id} />
                <div className="grow">
                  <h3>{cloud[api].name}</h3>
                  <small>{new URL(url).hostname}</small>
                </div>
              </div>
              <div className="web-choices">
                <a className="outline" href={site} {...linkProps}>
                  {t('打开官网', 'Open website')} <ArrowUpRight />
                </a>
                <button className="primary" onClick={() => p.use(id)}>
                  {t('选用网页版', 'Use web app')}
                </button>
              </div>
              {client && (
                <div className="key-row">
                  <a href={cloud[api].url} {...linkProps}>
                    <KeyRound />
                    {t('申请 API Key', 'Get API key')}
                    <ArrowUpRight />
                  </a>
                  {connected ? (
                    <button className="text" onClick={() => p.use(api)}>
                      {t('选用 API', 'Use API')}
                    </button>
                  ) : (
                    <button className="text" onClick={() => edit(client)}>
                      {t('配置密钥', 'Set up key')}
                    </button>
                  )}
                </div>
              )}
            </article>
          )
        })}
      </div>
      <div className="web-help">
        <h3>{t('网页版如何参与任务', 'How to use web models')}</h3>
        <ol>
          <li>
            {t(
              '选用网页版，在任务页填写要求，确认执行。',
              'Choose a web app, enter a task and confirm the run.',
            )}
          </li>
          <li>
            {t(
              '点击「复制任务并打开官网」，在官网粘贴并发送。',
              'Click “Copy task and open website”, then paste and send it there.',
            )}
          </li>
          <li>
            {t(
              '将完整回答贴回和声，核对后提交。接力时请保留模型给出的交接说明，任务完成后会自动停止。',
              'Paste the full reply back into Concentus, check it and submit. In a relay, keep the handoff notes. The relay stops when the task is complete.',
            )}
          </li>
        </ol>
        <small className="session-note">
          <ShieldCheck />
          {t(
            '登录由官网管理，和声不读取 Cookie 或自动收发。要全自动执行，请配置对应的 API Key。',
            'The website manages sign-in. Concentus does not read cookies or send or fetch messages automatically. To automate the process, use an API key.',
          )}
        </small>
      </div>
      <div className="web-group">
        <span>
          <Terminal /> {t('Muse Wonder Full · 手动回填', 'Muse Wonder Full · Manual')}
        </span>
        <a className="outline" href={web.museManual.url} {...linkProps}>
          {t('订阅说明', 'Subscription details')} <ArrowUpRight />
        </a>
        <button className="outline" onClick={() => p.use('museManual')}>
          {t('选用 Wonder Full', 'Use Wonder Full')}
        </button>
      </div>
      <small className="session-note">
        {t(
          '需订阅 Muse Code 的 Power Usage 或 Maximum Usage 套餐。复制任务后，在客户端选择 Wonder Full 并发送，再将回答贴回和声。和声不会读取你的账号。',
          'Requires a Power Usage or Maximum Usage plan. Copy the task into Muse Code, select Wonder Full and send. Paste the reply back into Concentus. Concentus does not access your account.',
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
