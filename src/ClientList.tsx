import { t, systemText } from './i18n'
import { useState } from 'react'
import { ArrowUpRight, Download, LogIn, Plus } from 'lucide-react'
import { api, sources, statuses, type Client, type Provider } from './data'
import { Logo } from './ui'

type Props = {
  clients: Client[]
  canLogin: boolean
  use: (id: Provider) => void
  notify: (message: string) => void
}

const external = { target: '_blank', rel: 'noreferrer' }

function clientHint({ id, status, models, verifiedModels = [], nonChatModels = [] }: Client) {
  if (id === 'ollama') {
    if (status === 'missing')
      return t('如已安装，请启动本机 Ollama 服务。', 'If Ollama is installed, start it on this computer.')
    if (verifiedModels.length < models.length)
      return t(
        `可对话 ${verifiedModels.length} 款，待确认 ${models.length - verifiedModels.length} 款，已排除 ${nonChatModels.length} 款非对话模型。待确认型号可手动选用。`,
        `${verifiedModels.length} chat models, ${models.length - verifiedModels.length} unverified, ${nonChatModels.length} non-chat models excluded. Unverified models can be selected manually.`,
      )
    if (nonChatModels.length)
      return t(
        `可对话 ${verifiedModels.length} 款，已排除 ${nonChatModels.length} 款非对话模型。`,
        `${verifiedModels.length} chat models, ${nonChatModels.length} non-chat models excluded.`,
      )
    if (status === 'installed')
      return t('在 Ollama 中下载模型后即可选用。', 'Download a model in Ollama to use it here.')
    return models.join(' · ')
  }
  if (id === 'qwencli' && (status === 'installed' || status === 'login'))
    return t(
      '在客户端输入 /auth，选择 Qwen Account with Subscription。',
      'Enter /auth in the client and choose Qwen Account with Subscription.',
    )
  return sources[id].hint
}

export function ClientList({ clients, canLogin, use: select, notify }: Props) {
  const [opening, setOpening] = useState<Provider>()
  const [failed, setFailed] = useState<Provider>()
  async function login(id: Provider) {
    if (opening) return
    setOpening(id)
    setFailed(undefined)
    try {
      const { terminal } = await (await api('login', { provider: id })).json()
      notify(
        terminal
          ? t(
              '请回到启动和声的终端完成登录。',
              'Finish signing in from the terminal where you started Concentus.',
            )
          : t('请在 ' + sources[id].name + ' 中完成登录。', `Finish signing in to ${sources[id].name}.`),
      )
    } catch (e) {
      setFailed(id)
      notify(systemText((e as Error).message))
    } finally {
      setOpening(undefined)
    }
  }

  return (
    <div className="connection-list">
      {clients.map((client) => {
        const { id, status } = client
        const source = sources[id]
        if (!('installUrl' in source)) return null
        const local = id === 'ollama'
        const missing = status === 'missing'
        const ready = status === 'ready'
        const unknown = !local && status === 'installed'
        const needsModel = local && status === 'installed'
        const label =
          missing && !local
            ? t('未安装', 'Not installed')
            : needsModel
              ? t('暂无模型', 'No models')
              : statuses[status]
        return (
          <article key={id} aria-label={source.name}>
            <Logo id={id} />
            <div className="name">
              <h3>{source.name}</h3>
              <span className={'status ' + status}>{label}</span>
            </div>
            <div className="client-hint">
              {ready && !local && client.verifiedModels?.length
                ? t(
                    `已确认 ${client.verifiedModels.length} 款模型，详见「我的模型」。`,
                    `${client.verifiedModels.length} verified ${client.verifiedModels.length === 1 ? 'model' : 'models'} available in My models.`,
                  )
                : clientHint(client)}
              {unknown && (
                <div>
                  {t(
                    '无法确认登录状态。已登录可直接',
                    'Sign-in status unknown. If you’re signed in, choose ',
                  )}
                  <button className="text" onClick={() => select(id)}>
                    {t('选用', 'Use')}
                  </button>
                  {t('。', '.')}
                </div>
              )}
              {failed === id && !missing && !ready && (
                <a className="text" href={source.url} {...external}>
                  {t('查看官方登录指引', 'View sign-in guide')}
                </a>
              )}
            </div>
            <div className="connect-actions">
              {ready ? (
                <button className="primary" onClick={() => select(id)}>
                  <Plus />
                  {t('选用', 'Use')}
                </button>
              ) : missing || needsModel ? (
                <a
                  className="outline"
                  href={needsModel ? 'https://ollama.com/library' : source.installUrl}
                  title={
                    needsModel
                      ? t('打开 Ollama 模型库', 'Open the Ollama model library')
                      : t('打开 ' + source.name + ' 官方安装页', `Open the ${source.name} installation page`)
                  }
                  {...external}
                >
                  <Download />
                  {needsModel ? t('下载模型', 'Get models') : t('安装', 'Install')}
                </a>
              ) : canLogin ? (
                <button className="outline" disabled={!!opening} onClick={() => login(id)}>
                  <LogIn />
                  {opening === id ? t('打开中…', 'Opening…') : t('登录', 'Sign in')}
                </button>
              ) : (
                <a
                  className="outline"
                  href={source.url}
                  title={t('查看官方登录指引', 'View sign-in guide')}
                  {...external}
                >
                  <ArrowUpRight />
                  {t('登录指引', 'Sign-in guide')}
                </a>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}
