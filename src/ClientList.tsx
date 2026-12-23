import { t, systemText } from './i18n'
import { useState } from 'react'
import { ArrowUpRight, Download, LogIn, Play, Plus, RefreshCw } from 'lucide-react'
import { api, setupBusy, sources, statuses, type Client, type Provider } from './data'
import { Logo } from './ui'

type Props = {
  clients: Client[]
  canLogin: boolean
  refresh: (reason?: 'return') => Promise<void>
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

function setupSource(id: Provider) {
  switch (id) {
    case 'agy':
      return t('Google 官方下载', 'Official Google download')
    case 'claude':
      return t('Anthropic 官方 npm 包', 'Official Anthropic npm package')
    case 'ollama':
      return t(
        'Ollama 官方 GitHub 发行版，安装后启动本机服务',
        'Official Ollama GitHub release. Starts the local service after installation',
      )
    default:
      return t('官方 npm 包', 'Official npm package')
  }
}

function downloadSize(bytes?: number) {
  if (!bytes || bytes < 0) return
  const size = bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : Math.ceil(bytes / 1e6) + ' MB'
  return <span className="setup-size">{t('约 ', 'About ') + size}</span>
}

function SetupProgress({ starting, percent }: { starting: boolean; percent?: number }) {
  if (starting) return t('正在启动本机 Ollama 服务…', 'Starting the local Ollama service…')
  if (percent === undefined)
    return t('正在下载并安装官方组件…', 'Downloading and installing the official component…')
  if (percent >= 100) return t('下载完成，正在安装…', 'Download complete. Installing…')
  const label = t('正在下载', 'Downloading')
  return (
    <div className="setup-progress">
      {label} {percent}%
      <progress aria-label={label} value={percent} max="100" />
    </div>
  )
}

function setupFailure(error: Client['setupError']) {
  switch (error) {
    case 'network':
      return t('下载失败，请检查网络。', 'Download failed. Check your connection.')
    case 'verify':
      return t('安装包校验失败。', 'Package verification failed.')
    case 'storage':
      return t('请检查磁盘空间和目录权限。', 'Check free space and folder permissions.')
    case 'unsupported':
      return t('当前系统不支持自动安装。', 'Automatic installation is unavailable on this system.')
    case 'start':
      return t('请检查 Ollama 服务或手动启动。', 'Check Ollama or start it manually.')
    default:
      return t('操作未完成，请重试或查看官方指引。', 'Try again or check the official guide.')
  }
}

function desktopOnly(client: Client) {
  return (
    client.id !== 'ollama' &&
    client.status !== 'ready' &&
    client.desktopInstalled === true &&
    client.cliInstalled === false
  )
}

function stateLabel(client: Client, retry: boolean) {
  const { id, status, setupAction, setupStatus } = client
  if (retry) return setupAction === 'start' ? t('启动失败', 'Start failed') : t('安装失败', 'Install failed')
  if (setupAction === 'start') return t('未启动', 'Stopped')
  if (id === 'ollama' && status === 'installed') return t('暂无模型', 'No models')
  if (desktopOnly(client)) return t('仅桌面版', 'Desktop only')
  if (status === 'missing' && (id !== 'ollama' || setupAction)) return t('未安装', 'Not installed')
  if (status === 'login')
    return setupStatus === 'complete' ? t('已安装 · 待登录', 'Installed') : t('待登录', 'Signed out')
  return statuses[status]
}

type ClientAction = NonNullable<Client['setupAction']> | 'login'

export function ClientList({ clients, canLogin, use: select, notify, refresh }: Props) {
  const [pending, setPending] = useState<{ id: Provider; action: ClientAction }>()
  const [failed, setFailed] = useState<Partial<Record<Provider, ClientAction>>>({})
  const busy = clients.some(setupBusy)
  const installers = clients.some((c) => c.setupAction === 'install' || c.setupStatus === 'installing')

  async function request(id: Provider, action: ClientAction) {
    if (pending || (action !== 'login' && busy)) return
    setPending({ id, action })
    setFailed((old) => ({ ...old, [id]: undefined }))
    try {
      if (action === 'login') {
        const { terminal } = await (await api('login', { provider: id })).json()
        notify(
          terminal
            ? t(
                '请回到启动和声的终端完成登录。',
                'Finish signing in from the terminal where you started Concentus.',
              )
            : t('请在 ' + sources[id].name + ' 中完成登录。', `Finish signing in to ${sources[id].name}.`),
        )
        // The login launcher has a three-second cooldown. Check again even when
        // authorization completed on another screen without a window focus event.
        await new Promise((resolve) => window.setTimeout(resolve, 3000))
        await refresh('return')
      } else {
        await api('clients/setup', { provider: id, action })
        // The service owns this job. The regular client watcher tracks it across views.
        await refresh()
      }
    } catch (error) {
      setFailed((old) => ({ ...old, [id]: action }))
      notify(systemText((error as Error).message))
      // Another window may already have installed or started this client.
      if (action !== 'login') await refresh()
    } finally {
      setPending(undefined)
    }
  }

  return (
    <div className="connection-list">
      {installers && (
        <p className="auth-intro">
          {t(
            '点击「安装」将从官方渠道下载命令行组件，仅安装到当前用户目录。',
            'Install downloads the official command-line component into your user folder only.',
          )}
        </p>
      )}
      {clients.map((client) => {
        const { id, status, setupAction, setupStatus } = client
        const source = sources[id]
        if (!('installUrl' in source)) return null
        const local = id === 'ollama'
        const missing = status === 'missing' || desktopOnly(client)
        const ready = status === 'ready'
        const unknown = !local && !missing && status === 'installed' && !setupAction
        const needsModel = local && !ready && !missing
        const installing = setupBusy(client) || (pending?.id === id && pending.action !== 'login')
        const starting = setupStatus === 'starting' || setupAction === 'start'
        const retry = !!setupAction && (setupStatus === 'failed' || failed[id] === setupAction)
        return (
          <article key={id} aria-label={source.name}>
            <Logo id={id} />
            <div className="name">
              <h3>{source.name}</h3>
              {!installing && (
                <span className={'status ' + (retry ? 'error' : status)}>{stateLabel(client, retry)}</span>
              )}
            </div>
            <div className="client-hint" aria-live="polite">
              {installing ? (
                <SetupProgress starting={starting} percent={client.setupPercent} />
              ) : (
                <>
                  {retry && <div className="error">{setupFailure(client.setupError)}</div>}
                  {desktopOnly(client) && t('需补装命令行组件。', 'The command-line component is required. ')}
                  {setupAction ? (
                    <>
                      {(id === 'gemini' || id === 'qwencli') && <div>{source.hint}</div>}
                      {starting
                        ? t('仅在本机运行，无需登录。', 'Runs locally. No sign-in needed.')
                        : setupSource(id)}
                      {!starting && downloadSize(client.setupBytes)}
                      <a className="text" href={source.installUrl} {...external}>
                        {starting ? t('Ollama 官网', 'Ollama site') : t('手动安装', 'Manual install')}
                        <ArrowUpRight />
                      </a>
                    </>
                  ) : ready && !local && client.verifiedModels?.length ? (
                    t(
                      `已确认 ${client.verifiedModels.length} 款模型，详见「我的模型」。`,
                      `${client.verifiedModels.length} verified ${client.verifiedModels.length === 1 ? 'model' : 'models'} available in My models.`,
                    )
                  ) : (
                    clientHint(client)
                  )}
                  {unknown && (
                    <div>
                      {t('登录状态待确认。已登录可直接', 'Sign-in status unknown. Already signed in? ')}
                      <button className="text" onClick={() => select(id)}>
                        {t('选用', 'Use')}
                      </button>
                    </div>
                  )}
                  {failed[id] === 'login' && !missing && !ready && (
                    <a className="text" href={source.url} {...external}>
                      {t('查看官方登录指引', 'View sign-in guide')}
                    </a>
                  )}
                </>
              )}
            </div>
            <div className="connect-actions">
              {installing ? (
                <button className="outline" disabled aria-busy="true">
                  <RefreshCw className="spin" />
                  {starting ? t('启动中', 'Starting') : t('安装中', 'Installing')}
                </button>
              ) : ready ? (
                <button className="primary" onClick={() => select(id)}>
                  <Plus />
                  {t('选用', 'Use')}
                </button>
              ) : setupAction ? (
                <button
                  className="outline"
                  disabled={busy || !!pending}
                  onClick={() => request(id, setupAction)}
                >
                  {retry ? <RefreshCw /> : starting ? <Play /> : <Download />}
                  {retry ? t('重试', 'Retry') : starting ? t('启动', 'Start') : t('安装', 'Install')}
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
                <button className="outline" disabled={!!pending} onClick={() => request(id, 'login')}>
                  <LogIn />
                  {pending?.id === id ? t('打开中…', 'Opening…') : t('登录', 'Sign in')}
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
