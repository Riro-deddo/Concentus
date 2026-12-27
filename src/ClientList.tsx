import { rate, setupIssue, stageName } from './setupDiagnostics'
import { t, systemText } from './i18n'
import { useEffect, useState, type ReactNode } from 'react'
import './cli-management.css'
import { ArrowUpRight, Download, LogIn, Play, Plus, RefreshCw } from 'lucide-react'
import { api, setupBusy, sources, statuses, type Client, type Provider } from './data'
import { Logo, Modal } from './ui'
import { ClientDiagnostics } from './ClientDiagnostics'
import type { LoginState } from '../shared/client-diagnostics.mjs'
import { confirmedModels } from '../shared/policy.mjs'

type Props = {
  clients: Client[]
  loading?: boolean
  canLogin: boolean
  refresh: (reason?: 'return' | 'manual', client?: Provider) => Promise<void>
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
  if (id === 'gemini' && (status === 'installed' || status === 'login'))
    return t(
      '在终端选择登录方式。若已进入对话，输入 /auth。个人 Google 账号请使用 Antigravity。',
      'Choose a sign-in method in the terminal. At the chat prompt, enter /auth. For personal Google accounts, use Antigravity.',
    )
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

function SetupProgress({ starting, client }: { starting: boolean; client: Client }) {
  const { setupPercent: percent, setupRetry, setupResuming } = client
  if (starting) return t('正在启动本机 Ollama 服务…', 'Starting the local Ollama service…')
  if (percent === undefined)
    return t('正在下载并安装官方组件…', 'Downloading and installing the official component…')
  if (percent >= 100 && client.setupInfo) return stageName(client.setupInfo.stage)
  if (percent >= 100) return t('正在校验并安装…', 'Verifying and installing…')
  const label = setupRetry
    ? t(`等待第 ${setupRetry} 次重试`, `Retry ${setupRetry} pending`)
    : setupResuming
      ? t('正在续传', 'Resuming')
      : t('正在下载', 'Downloading')
  return (
    <div className="setup-progress">
      {label} {percent}%{rate(client)}
      <progress aria-label={label} value={percent} max="100" />
    </div>
  )
}

function setupFailure({ id, setupError, setupPercent, setupCancellable, setupStatus, setupInfo }: Client) {
  if (setupStatus === 'paused')
    return t(
      '已保留 ' + setupPercent + '% 进度，可继续下载或清理。',
      setupPercent + '% saved. Resume or discard the download.',
    )
  if (setupInfo?.issue && !['cancelled', 'incomplete', 'start', 'unsupported'].includes(setupInfo.issue)) {
    const http = setupInfo.attempts?.at(-1)?.http
    const wait = setupInfo.waitSeconds
    return [
      setupIssue(setupInfo.issue),
      http && http >= 400 ? 'HTTP ' + http : '',
      wait ? t('建议等待 ' + wait + ' 秒再试。', 'Wait ' + wait + ' seconds before retrying.') : '',
      setupCancellable && setupPercent !== undefined
        ? t('已保留 ' + setupPercent + '%', 'Saved ' + setupPercent + '%')
        : '',
    ]
      .filter(Boolean)
      .join(' ')
  }
  switch (setupError) {
    case 'cancelled':
      return t('已取消安装，已清理下载进度。', 'Installation cancelled. Partial download removed.')
    case 'network':
      if (setupCancellable)
        return t(
          `下载中断，已保留 ${setupPercent}% 进度。请联网后继续。`,
          `Download interrupted at ${setupPercent}%. Reconnect to resume.`,
        )
      return t('下载失败，请检查网络。', 'Download failed. Check your connection.')
    case 'verify':
      return t('安装包校验失败。', 'Package verification failed.')
    case 'storage':
      return t('请检查磁盘空间和目录权限。', 'Check free space and folder permissions.')
    case 'incomplete':
      return t(
        `安装目录已有文件，但组件不可用。请先备份并检查 ~/.concentus/clients/${id}，移走残留目录后重试，或手动安装。`,
        `The CLI is unavailable. Back up and inspect ~/.concentus/clients/${id}. Move the leftover folder before retrying or install manually.`,
      )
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
  if (setupStatus === 'paused') return t('下载已暂停', 'Paused')
  if (client.setupError === 'cancelled') return t('已取消', 'Cancelled')
  if (needsRepair(client)) return t('组件不可用', 'CLI unavailable')
  if (retry) return setupAction === 'start' ? t('启动失败', 'Start failed') : t('安装失败', 'Install failed')
  if (setupAction === 'start' || ollamaStopped(client)) return t('未启动', 'Stopped')
  if (id === 'ollama' && status === 'installed') return t('暂无模型', 'No models')
  if (desktopOnly(client)) return t('仅桌面版', 'Desktop only')
  if (status === 'missing' && (id !== 'ollama' || setupAction)) return t('未安装', 'Not installed')
  if (status === 'login')
    return setupStatus === 'complete' ? t('已安装 · 待登录', 'Installed') : t('待登录', 'Signed out')
  return statuses[status]
}

function ollamaStopped(client: Client) {
  return (
    client.id === 'ollama' &&
    client.status === 'missing' &&
    !client.setupAction &&
    (client.cliInstalled || client.desktopInstalled)
  )
}

type BrowserAction = 'authorize' | 'open' | 'cancel'
type ManageAction = 'version' | 'system' | 'managed' | 'repair'
type ClientAction =
  | NonNullable<Client['setupAction']>
  | 'login'
  | 'cancelInstall'
  | BrowserAction
  | ManageAction

function needsRepair(client: Client) {
  return client.setupAction === 'install' && !!client.cliRepairable
}

function CliManagement({
  client,
  disabled,
  act,
  checking,
}: {
  client: Client
  disabled: boolean
  act: (action: ManageAction | 'cancelInstall') => void
  checking: boolean
}) {
  const [confirm, setConfirm] = useState<ManageAction>()
  const { cliSource, cliVersion, cliAlternative, cliRepairable, cliPinnedVersion } = client
  if (!cliSource && !cliAlternative && !cliRepairable) return null
  const source = (choice: ManageAction) =>
    choice === 'managed' ? t('和声托管', 'Managed') : t('系统安装', 'System')
  const repair = confirm === 'repair'
  const failed = client.setupRepair && (client.setupStatus === 'failed' || client.setupStatus === 'paused')
  return (
    <>
      {failed && !needsRepair(client) && (
        <div role="status" className="error">
          {setupFailure(client)}
        </div>
      )}
      {needsRepair(client) ? (
        <button className="outline" disabled={disabled} onClick={() => setConfirm('repair')}>
          <RefreshCw />
          {client.setupCancellable ? t('继续修复', 'Resume repair') : t('修复组件', 'Repair CLI')}
        </button>
      ) : (
        <details className="cli-management">
          <summary>
            CLI · {cliSource ? source(cliSource) : t('当前组件不可用', 'Component unavailable')}
            {cliVersion ? ' · v' + cliVersion : ''}
          </summary>
          {cliPinnedVersion && (
            <div>
              {t('和声提供的版本', 'Bundled installer version')} · v{cliPinnedVersion}
              {downloadSize(client.setupBytes)}
            </div>
          )}
          {client.id === 'ollama' && (
            <div>
              {t(
                '切换仅影响下次启动的 CLI，已运行的 Ollama 服务不会重启。',
                'Switching only affects future launches. It does not restart the running Ollama service.',
              )}
            </div>
          )}
          <div className="client-links">
            {client.cliInstalled && (
              <button className="text" disabled={disabled} onClick={() => act('version')}>
                {checking ? t('检查中…', 'Checking…') : t('核对版本', 'Check version')}
              </button>
            )}
            {cliAlternative && (
              <button className="text" disabled={disabled} onClick={() => setConfirm(cliAlternative)}>
                {t('切换至', 'Switch to ')}
                {source(cliAlternative)}
              </button>
            )}
            {cliRepairable && (
              <button className="text" disabled={disabled} onClick={() => setConfirm('repair')}>
                {client.setupCancellable
                  ? t('继续修复', 'Resume repair')
                  : t('修复托管组件', 'Repair managed CLI')}
              </button>
            )}
            {failed && client.setupCancellable && !client.setupAction && (
              <button className="text" disabled={disabled} onClick={() => act('cancelInstall')}>
                {t('清除下载', 'Discard download')}
              </button>
            )}
          </div>
        </details>
      )}
      {confirm && (
        <Modal
          title={
            sources[client.id].name +
            ' · ' +
            (repair ? t('修复托管组件', 'Repair managed CLI') : t('切换至', 'Switch to ') + source(confirm))
          }
          close={() => setConfirm(undefined)}
        >
          {repair && (
            <p>
              {t(
                '将下载并校验新副本，再切换到该版本。原目录保留，需要额外磁盘空间。',
                'Download and verify a new copy before switching. The original folder stays in place and additional disk space is required.',
              )}
              {downloadSize(client.setupBytes)}
            </p>
          )}
          <p>
            {t(
              '不同组件可能使用不同的账号或计费配置。切换后请核对账号和可用模型。',
              'Different installations may use different accounts or billing settings. Check your account and available models after switching.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => setConfirm(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="primary"
              disabled={disabled || (repair ? !cliRepairable : confirm !== cliAlternative)}
              onClick={() => {
                setConfirm(undefined)
                act(confirm)
              }}
            >
              {repair ? t('下载并修复', 'Download and repair') : t('确认切换', 'Confirm switch')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

function busyMessage() {
  return t(
    '本机服务正忙或操作过于频繁，请稍后再试。',
    'The service is busy or rate limited. Try again shortly.',
  )
}

function TerminalNotice({ id, state }: { id: Provider; state: LoginState }) {
  return (
    <>
      {state === 'failed' || state === 'busy' ? (
        <div className="error">
          {state === 'busy'
            ? busyMessage()
            : t(
                '未能打开登录窗口，请检查客户端和终端。',
                'Could not start sign-in. Check the client and terminal.',
              )}
        </div>
      ) : (
        <div>
          {state === 'terminal'
            ? t('请回到启动和声的终端完成登录。', 'Finish signing in where you started Concentus.')
            : t('请在弹出的终端按提示完成登录。', 'Follow the prompts in the new terminal window.')}
          {id === 'qwencli' &&
            t(
              ' 输入 /auth，选择 Qwen Account with Subscription。',
              ' Enter /auth and choose Qwen Account with Subscription.',
            )}
          {(id === 'claude' || id === 'codex' || id === 'agy') &&
            t(' 如需授权码，仅在官方终端中输入。', ' Enter any authorization code only in the official CLI.')}
        </div>
      )}
    </>
  )
}

function browserFailure(error: Client['browserError']) {
  switch (error) {
    case 'unsupported':
      return t('当前客户端不支持浏览器授权。', 'This client does not support browser sign-in.')
    case 'open':
      return t('未能打开授权页，请重试。', 'Could not open the authorization page. Please retry.')
    case 'expired':
      return t('授权已过期，请重新登录。', 'Authorization expired. Please sign in again.')
    case 'unverified':
      return t(
        '未能验证登录状态，请刷新或重新登录。',
        'Sign-in could not be verified. Refresh or sign in again.',
      )
    default:
      return t('未能完成授权，请重试。', 'Authorization failed. Please try again.')
  }
}

function BrowserLogin({
  client,
  management,
  canLogin,
  refresh,
  act,
  pending,
  failed,
  notice,
}: Pick<Props, 'canLogin' | 'refresh'> & {
  management: ReactNode
  client: Client
  act: (action: BrowserAction | 'login') => void
  pending?: ClientAction | 'blocked'
  failed?: ClientAction | 'busy'
  notice?: LoginState
}) {
  const { id, browserLogin: state, browserError } = client
  const opening = pending === 'authorize' || state === 'starting'
  const waiting = state === 'waiting'
  const verifying = state === 'verifying'
  const active = opening || waiting || verifying
  const error = !active && (state === 'failed' || failed === 'authorize')
  const source = sources[id]
  const account = id === 'codex' ? 'ChatGPT' : id === 'agy' ? t('Google 个人', 'personal Google') : 'Claude'
  return (
    <article aria-label={source.name}>
      <Logo id={id} />
      <div className="name">
        <h3>{source.name}</h3>
        {!active && (
          <span className={'status ' + (error ? 'error' : client.status)}>
            {error ? t('登录失败', 'Sign-in failed') : stateLabel(client, false)}
          </span>
        )}
      </div>
      <div className="client-hint" aria-live="polite">
        {failed === 'busy' ? (
          <div className="error">{busyMessage()}</div>
        ) : failed === 'cancel' && active ? (
          <div className="error">
            {t('未能取消授权，请刷新后重试。', 'Could not cancel. Refresh and try again.')}
          </div>
        ) : error || (waiting && (failed === 'open' || browserError === 'open')) ? (
          <div className="error">{browserFailure(waiting ? 'open' : browserError)}</div>
        ) : null}
        {waiting && client.status === 'ready' ? (
          t(
            '已检测到登录，正在核实并结束旧授权流程。',
            'Sign-in detected. Checking before closing the old sign-in flow.',
          )
        ) : notice ? (
          <TerminalNotice id={id} state={notice} />
        ) : waiting ? (
          canLogin ? (
            t(
              '重新打开会发起新授权，请使用最新页面。若需授权码，请改用「终端登录」。',
              'Reopening starts a new sign-in. Use the newest page. If asked for a code, choose Sign in via terminal.',
            )
          ) : (
            t(
              '重新打开会发起新授权，请使用最新页面。若需授权码，请在本机终端重新登录。',
              'Reopening starts a new sign-in. Use the newest page. If asked for a code, sign in again in a local terminal.',
            )
          )
        ) : verifying ? (
          t(`正在验证 ${source.name} 登录状态…`, `Verifying your ${source.name} sign-in…`)
        ) : opening ? (
          t('正在请求客户端启动授权…', 'Requesting sign-in from the client…')
        ) : !error && failed !== 'busy' ? (
          t(
            `使用 ${account} 账号在系统默认浏览器中登录。`,
            `Sign in with your ${account} account in your default browser.`,
          )
        ) : null}
        {active && (
          <div className="client-links">
            {waiting && (
              <button className="text" disabled={!!pending} onClick={() => act('open')}>
                {t('重新打开授权页', 'Reopen authorization page')} <ArrowUpRight />
              </button>
            )}
            <button className="text" disabled={!!pending} onClick={() => act('cancel')}>
              {t('取消', 'Cancel')}
            </button>
          </div>
        )}
        <ClientDiagnostics client={client} notice={notice} refresh={refresh}>
          {canLogin && !verifying && (
            <button className="text" disabled={!!pending} onClick={() => act('login')}>
              {t('终端登录', 'Sign in via terminal')}
            </button>
          )}
        </ClientDiagnostics>
        {management}
      </div>
      <div className="connect-actions">
        {active || (pending === 'login' && !notice) ? (
          <button className="outline" disabled aria-busy="true">
            <RefreshCw className="spin" />
            {opening || pending === 'login'
              ? t('打开中…', 'Opening…')
              : verifying
                ? t('验证中', 'Verifying')
                : t('等待授权', 'Waiting')}
          </button>
        ) : (
          <button className="outline" disabled={!!pending} onClick={() => act('authorize')}>
            <LogIn />
            {error ? t('重新登录', 'Retry sign-in') : t('登录', 'Sign in')}
          </button>
        )}
      </div>
    </article>
  )
}

function qwenFailure(error: Client['qwenError']) {
  switch (error) {
    case 'unsupported':
      return t('当前版本不支持浏览器授权。', 'Browser authorization is unavailable for this version.')
    case 'network':
      return t(
        '无法连接 Qwen。联网后请刷新状态，仍无法验证时再登录。',
        'Cannot reach Qwen. Refresh after reconnecting, then sign in again if needed.',
      )
    case 'expired':
      return t('授权已过期，请重新登录。', 'Authorization expired. Please sign in again.')
    case 'subscription':
      return t('未确认此账号的订阅权限。', 'Could not verify this account’s subscription.')
    case 'denied':
      return t('授权被拒绝。', 'Authorization was denied.')
    case 'busy':
      return t('已有登录操作，请稍后重试。', 'A sign-in is in progress. Try again shortly.')
    default:
      return t('未能完成授权，请重试。', 'Authorization failed. Please try again.')
  }
}

type SwitchAction = 'default' | 'terminal'
type QwenAction = 'start' | 'open' | 'cancel' | SwitchAction

function QwenLogin({
  client,
  management,
  refresh,
  use: select,
  terminal,
  notice,
  clearNotice,
  blocked,
}: Pick<Props, 'refresh' | 'use'> & {
  management: ReactNode
  client: Client
  terminal?: () => Promise<void>
  notice?: LoginState
  clearNotice: () => void
  blocked: boolean
}) {
  const [pending, setPending] = useState<QwenAction>()
  const [failed, setFailed] = useState<QwenAction>()
  const [confirm, setConfirm] = useState<SwitchAction>()
  const [restored, setRestored] = useState(false)
  const { qwenLogin: state, qwenError } = client
  const connected = client.status === 'ready'
  const offline = state === 'offline'
  const configured = !client.qwenBlocked && (client.workspaceDefault || confirmedModels(client).length > 0)
  const waiting = state === 'starting' || state === 'waiting'
  const opening = pending === 'start' || state === 'starting'
  const error = state === 'failed' || (state === 'available' && failed === 'start')
  const source = sources.qwencli

  // Select only after React has received the refreshed CLI model list.
  useEffect(() => {
    if (!restored) return
    setRestored(false)
    if ((state === 'available' || state === 'offline') && !client.qwenBlocked) select('qwencli')
    else setFailed('default')
  }, [restored, state, client.qwenBlocked, select])

  function chooseDefault() {
    if ((state === 'available' || offline) && !client.qwenBlocked && !error) select('qwencli')
    else setConfirm('default')
  }

  async function act(action: QwenAction) {
    if (pending) return
    if (action === 'start' || action === 'default') clearNotice()
    setConfirm(undefined)
    setPending(action)
    setFailed(undefined)
    try {
      // The service owns the authorization URL and credentials. Only send intent.
      if (action === 'terminal') {
        // The local service handles any in-flight authorization when changing modes.
        await terminal?.()
      } else {
        await api('qwen-login', { action })
        await refresh()
        if (action === 'default') setRestored(true)
      }
    } catch {
      setFailed(action)
      await refresh()
    } finally {
      setPending(undefined)
    }
  }

  return (
    <article aria-label={source.name}>
      <Logo id="qwencli" />
      <div className="name">
        <h3>{source.name}</h3>
        {!waiting && !opening && (
          <span className={'status ' + (error ? 'error' : client.status)}>
            {error
              ? t('登录失败', 'Sign-in failed')
              : offline && client.qwenBlocked
                ? t('待验证', 'Unverified')
                : stateLabel(client, false)}
          </span>
        )}
      </div>
      <div className="client-hint" aria-live="polite">
        {offline ? (
          client.qwenBlocked ? (
            t(
              '联网授权已关闭，已暂停订阅任务。取消 CONCENTUS_OFFLINE=1 后重启并登录，或明确改用原有配置。',
              'Online sign-in is disabled. Subscription tasks are paused. Unset CONCENTUS_OFFLINE=1 and restart to sign in, or switch to existing settings.',
            )
          ) : (
            t(
              '使用 Qwen Code 原有配置。配置了 API Key 时可能产生费用。',
              'Uses existing Qwen Code settings. API charges may apply.',
            )
          )
        ) : connected ? (
          t('已确认 Qwen 订阅和默认型号。', 'Qwen subscription and default model verified.')
        ) : notice && state === 'available' ? (
          <TerminalNotice id="qwencli" state={notice} />
        ) : configured ? (
          t('已成功使用 Qwen Code 原有配置。', 'The existing Qwen Code configuration worked in this session.')
        ) : client.qwenModelCheck && !error ? (
          t('已登录，正在核实订阅的默认型号…', 'Signed in. Checking the default subscription model…')
        ) : (
          <>
            {error && <div className="error">{qwenFailure(qwenError)}</div>}
            {waiting || opening
              ? t('请在系统浏览器中完成 Qwen 授权。', 'Complete Qwen authorization in your browser. ')
              : t('登录会在默认浏览器中打开 Qwen 授权页。', 'Sign in to Qwen in your default browser. ')}
            {t('需要 chat.qwen.ai Plus 或 Pro 订阅。', 'Requires a chat.qwen.ai Plus or Pro subscription.')}
          </>
        )}
        {failed === 'default' && (
          <div className="error">
            {t(
              '未能确认原有配置，未选用模型。请刷新后重试。',
              'Could not confirm the original settings. Refresh and try again.',
            )}
          </div>
        )}
        {waiting && (failed === 'open' || failed === 'cancel' || qwenError === 'failed') && (
          <div className="error">
            {failed !== 'cancel'
              ? t('未能打开授权页，请重试或使用终端。', 'Could not open the page. Retry or use the terminal.')
              : t('未能取消授权，请刷新后重试。', 'Could not cancel. Refresh and try again.')}
          </div>
        )}
        {notice && state !== 'available' && <TerminalNotice id="qwencli" state={notice} />}
        {waiting && (
          <div className="client-links">
            {state === 'waiting' && (
              <button className="text" disabled={!!pending} onClick={() => act('open')}>
                {t('重新打开授权页', 'Reopen authorization page')} <ArrowUpRight />
              </button>
            )}
            <button className="text" disabled={!!pending} onClick={() => act('cancel')}>
              {t('取消', 'Cancel')}
            </button>
          </div>
        )}
        <ClientDiagnostics client={client} notice={notice} refresh={refresh}>
          {terminal && !(offline && client.qwenBlocked) && (
            <button className="text" disabled={blocked || !!pending} onClick={() => setConfirm('terminal')}>
              {connected ? t('改用终端', 'Switch to terminal') : t('终端登录', 'Sign in via terminal')}
            </button>
          )}
          {configured && !connected && !offline && (
            <button className="text" disabled={blocked || !!pending} onClick={() => act('start')}>
              {t('登录订阅', 'Sign in with subscription')}
            </button>
          )}
          {!connected && !configured && !offline && (
            <span>
              {t('已配置 API Key？', 'Already set up an API key? ')}
              <button className="text" disabled={!!pending || blocked} onClick={chooseDefault}>
                {t('选用', 'Use')}
              </button>
            </span>
          )}
        </ClientDiagnostics>
        {management}
      </div>
      <div className="connect-actions">
        {offline && client.qwenBlocked ? (
          <button className="outline" disabled={blocked || !!pending} onClick={chooseDefault}>
            {t('切换配置', 'Switch settings')}
          </button>
        ) : connected || configured || offline ? (
          <button className="primary" disabled={blocked || !!pending} onClick={() => select('qwencli')}>
            <Plus />
            {t('选用', 'Use')}
          </button>
        ) : waiting || opening ? (
          <button className="outline" disabled aria-busy="true">
            <RefreshCw className="spin" />
            {client.qwenModelCheck
              ? t('验证中', 'Verifying')
              : opening
                ? t('打开中…', 'Opening…')
                : t('等待授权', 'Waiting')}
          </button>
        ) : (
          <button className="outline" disabled={blocked || !!pending} onClick={() => act('start')}>
            <LogIn />
            {error ? t('重新登录', 'Retry sign-in') : t('登录', 'Sign in')}
          </button>
        )}
      </div>
      {confirm && (
        <Modal
          title={t('改用 Qwen Code 原有配置？', 'Use your existing Qwen Code settings?')}
          close={() => setConfirm(undefined)}
        >
          <p>
            {t(
              '确认后将使用 Qwen Code 原有配置，并结束待完成的订阅授权。若已配置 API Key，之后发送任务可能产生 API 费用。本次不会发送任务。',
              'This switches to your existing Qwen Code settings and ends any pending subscription sign-in. If you use an API key, future tasks may incur API charges. No task will be sent now.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => setConfirm(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button className="primary" disabled={!!pending || blocked} onClick={() => act(confirm)}>
              {confirm === 'default'
                ? t('确认选用', 'Confirm selection')
                : t('终端登录', 'Sign in via terminal')}
            </button>
          </div>
        </Modal>
      )}
    </article>
  )
}

function RefreshClient({
  client,
  refresh,
  disabled,
}: Pick<Props, 'refresh'> & { client: Client; disabled: boolean }) {
  const [active, setActive] = useState(false)
  return (
    <button
      type="button"
      className="text refresh-client"
      disabled={disabled || active}
      title={t('仅刷新此客户端', 'Refresh only this client')}
      onClick={async () => {
        setActive(true)
        try {
          await refresh('manual', client.id)
        } finally {
          setActive(false)
        }
      }}
    >
      <RefreshCw className={active ? 'spin' : ''} />
      {active ? t('刷新中', 'Refreshing') : t('单独刷新', 'Refresh only this client')}
    </button>
  )
}

export function ClientList({ clients, canLogin, use: select, notify, refresh, loading }: Props) {
  const [pending, setPending] = useState<{ id: Provider; action: ClientAction }>()
  const [failed, setFailed] = useState<Partial<Record<Provider, ClientAction | 'busy'>>>({})
  const [notices, setNotices] = useState<Partial<Record<Provider, LoginState>>>({})
  const busy = clients.some(setupBusy)
  const installers = clients.some((c) => c.setupAction === 'install' || c.setupStatus === 'installing')

  // A later sign-out must not revive instructions from an earlier terminal launch.
  useEffect(() => {
    for (const { id, status, qwenLogin, verifiedModels, workspaceDefault } of clients) {
      const proven =
        status === 'installed' &&
        (workspaceDefault || verifiedModels?.length) &&
        (notices[id] === 'terminal' || notices[id] === 'window')
      if ((!proven && status !== 'ready') || qwenLogin === 'connected') continue
      if (notices[id]) setNotices((old) => ({ ...old, [id]: undefined }))
      if (failed[id]) setFailed((old) => ({ ...old, [id]: undefined }))
    }
  }, [clients, notices, failed])

  async function request(id: Provider, action: ClientAction) {
    const setup = ['install', 'start', 'cancelInstall', 'version', 'system', 'managed', 'repair'].includes(
      action,
    )
    if (pending || (setup && busy && action !== 'cancelInstall')) return
    setPending({ id, action })
    setNotices((old) => ({ ...old, [id]: undefined }))
    setFailed((old) => ({ ...old, [id]: undefined }))
    try {
      if (action === 'login') {
        const { terminal } = await (await api('login', { provider: id })).json()
        setNotices((old) => ({ ...old, [id]: terminal ? 'terminal' : 'window' }))
        // Keep the login button locked during the service's launch cooldown.
        await Promise.all([refresh('return'), new Promise((resolve) => window.setTimeout(resolve, 3000))])
      } else if (setup) {
        await api('clients/setup', { provider: id, action: action === 'cancelInstall' ? 'cancel' : action })
        // The service owns this job. The regular client watcher tracks it across views.
        await refresh(action === 'system' || action === 'managed' ? 'return' : undefined)
        if (action === 'system' || action === 'managed')
          notify(t('已切换 CLI，请核对账号和型号。', 'CLI switched. Check your account and models.'))
      } else {
        // The service manages the browser URL and callback. No code enters this page.
        await api('browser-login', { provider: id, action: action === 'authorize' ? 'start' : action })
        await refresh()
      }
    } catch (error) {
      const { status } = error as { status?: number }
      const limited = !setup && (status === 409 || status === 429)
      if (action === 'login') setNotices((old) => ({ ...old, [id]: limited ? 'busy' : 'failed' }))
      else setFailed((old) => ({ ...old, [id]: limited ? 'busy' : action }))
      if (setup || id === 'qwencli') notify(systemText((error as Error).message))
      // A failed terminal launch may still have cancelled browser authorization.
      if (action !== 'login' || clients.some((c) => c.id === id && c.browserLogin)) await refresh()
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
        const retryOnly = (
          <RefreshClient client={client} refresh={refresh} disabled={!!pending || busy || !!loading} />
        )
        if (client.scanIncomplete)
          return (
            <article key={id} aria-label={source.name} data-scan-incomplete="">
              <Logo id={id} />
              <div className="name">
                <h3>{source.name}</h3>
              </div>
              <div className="client-hint error" role="status">
                {t('扫描未完成，重新确认后可选用。', 'Scan incomplete. Recheck before using this client.')}
                {!!client.lastChecked && (
                  <small>
                    {t('上次成功 · ', 'Last success · ') + new Date(client.lastChecked).toLocaleTimeString()}
                  </small>
                )}
              </div>
              <div className="connect-actions">{retryOnly}</div>
            </article>
          )
        const local = id === 'ollama'
        const missing = status === 'missing' || desktopOnly(client)
        const ready = status === 'ready'
        const unknown = !local && !missing && status === 'installed' && !setupAction
        const verified = confirmedModels(client).length
        const usable = ready || (unknown && (verified > 0 || client.workspaceDefault))
        const needsModel = local && !ready && !missing
        const installing =
          setupBusy(client) ||
          (pending?.id === id && (pending.action === 'install' || pending.action === 'start'))
        const starting =
          setupStatus === 'starting' || (setupStatus !== 'installing' && setupAction === 'start')
        const cancelled = client.setupError === 'cancelled'
        const retry =
          !!setupAction &&
          !cancelled &&
          (setupStatus === 'failed' || setupStatus === 'paused' || failed[id] === setupAction)
        const notice = notices[id]
        const authorizing = ['starting', 'waiting', 'verifying'].includes(
          client.browserLogin ?? client.qwenLogin ?? '',
        )
        const management = !installing && (
          <CliManagement
            client={client}
            disabled={!!pending || busy || authorizing}
            checking={pending?.id === id && pending.action === 'version'}
            act={(action) => request(id, action)}
          />
        )
        if (client.browserLogin && (!ready || authorizing) && !missing && !installing && !setupAction)
          return (
            <BrowserLogin
              management={management}
              key={id}
              client={client}
              refresh={refresh}
              canLogin={canLogin}
              act={(action) => request(id, action)}
              notice={notice}
              pending={pending && (pending.id === id ? pending.action : 'blocked')}
              failed={failed[id]}
            />
          )
        if (id === 'qwencli' && client.qwenLogin && !missing && !installing && !setupAction)
          return (
            <QwenLogin
              management={
                <>
                  {management}
                  {ready && !authorizing && retryOnly}
                </>
              }
              key={id}
              client={client}
              refresh={refresh}
              use={select}
              terminal={canLogin ? () => request(id, 'login') : undefined}
              notice={notice}
              clearNotice={() => setNotices((old) => ({ ...old, [id]: undefined }))}
              blocked={!!pending}
            />
          )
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
                <SetupProgress starting={starting} client={client} />
              ) : (
                <>
                  {retry && (!client.setupRepair || needsRepair(client)) && (
                    <div className="error">{setupFailure(client)}</div>
                  )}
                  {cancelled && (!client.setupRepair || needsRepair(client)) && (
                    <div>{setupFailure(client)}</div>
                  )}
                  {desktopOnly(client) && t('需补装命令行组件。', 'The command-line component is required. ')}
                  {client.rechecking ? (
                    t('正在重新确认登录状态…', 'Rechecking sign-in…')
                  ) : client.modelScan ? (
                    t('已登录，正在获取模型列表…', 'Signed in. Loading models…')
                  ) : client.probeReason ? (
                    t(
                      '暂时无法确认登录状态，请在客户端核对后刷新。',
                      'Sign-in could not be verified. Check the client and refresh.',
                    )
                  ) : setupAction ? (
                    <>
                      {(id === 'gemini' || id === 'qwencli') && <div>{source.hint}</div>}
                      {starting
                        ? t('仅在本机运行，无需登录。', 'Runs locally. No sign-in needed.')
                        : setupSource(id)}
                      {!starting && downloadSize(client.setupBytes)}
                      <a className="text" href={starting ? source.url : source.installUrl} {...external}>
                        {starting ? t('启动指引', 'Start guide') : t('手动安装', 'Manual install')}
                        <ArrowUpRight />
                      </a>
                    </>
                  ) : ollamaStopped(client) ? (
                    t(
                      '打开 Ollama 应用，或在终端运行 ollama serve 并保持窗口打开。无需登录。',
                      'Open the Ollama app or run ollama serve in a terminal and keep it open. No sign-in needed.',
                    )
                  ) : usable && !local && verified ? (
                    t(
                      `已确认 ${verified} 款模型，详见「我的模型」。`,
                      `${verified} verified ${verified === 1 ? 'model' : 'models'} available in My models.`,
                    )
                  ) : unknown && client.workspaceDefault ? (
                    t('本次仅验证了默认配置。', 'Only the default configuration was verified this session.')
                  ) : ready && !local ? (
                    t('已确认登录，尚未核实具体型号。', 'Signed in. No specific model verified yet.')
                  ) : notice && !ready && !missing && id === 'qwencli' ? null : (
                    clientHint(client)
                  )}
                  {notice && !missing && !ready && !local && <TerminalNotice id={id} state={notice} />}
                  {!local &&
                    (retry || desktopOnly(client) || (!missing && !setupAction && (!ready || !verified))) && (
                      <ClientDiagnostics client={client} refresh={refresh} notice={notice}>
                        {unknown && !usable && (
                          <button className="text" disabled={!!pending} onClick={() => select(id)}>
                            {t('已登录，直接选用', 'Already signed in? Use client')}
                          </button>
                        )}
                        {unknown && usable && canLogin && (
                          <button className="text" disabled={!!pending} onClick={() => request(id, 'login')}>
                            {t('终端登录', 'Sign in via terminal')}
                          </button>
                        )}
                      </ClientDiagnostics>
                    )}
                  {!needsRepair(client) && management}
                  {(usable || local) && !authorizing && retryOnly}
                </>
              )}
            </div>
            <div className="connect-actions">
              {client.setupCancellable && (installing || !client.setupRepair || setupAction) && (
                <button
                  className="outline"
                  disabled={!!pending || (busy && !installing)}
                  onClick={() => request(id, 'cancelInstall')}
                >
                  {installing
                    ? t('取消安装', 'Cancel install')
                    : client.setupInfo?.issue === 'cleanup'
                      ? t('重试清理', 'Retry cleanup')
                      : t('清除下载', 'Discard download')}
                </button>
              )}
              {installing ? (
                client.setupCancellable ? null : (
                  <button className="outline" disabled aria-busy="true">
                    <RefreshCw className="spin" />
                    {starting ? t('启动中', 'Starting') : t('安装中', 'Installing')}
                  </button>
                )
              ) : usable ? (
                <button className="primary" onClick={() => select(id)}>
                  <Plus />
                  {t('选用', 'Use')}
                </button>
              ) : needsRepair(client) ? (
                management
              ) : setupAction ? (
                <button
                  className="outline"
                  disabled={busy || !!pending}
                  onClick={() => request(id, setupAction)}
                >
                  {retry ? <RefreshCw /> : starting ? <Play /> : <Download />}
                  {retry && client.setupCancellable
                    ? t('继续下载', 'Resume download')
                    : retry
                      ? t('重试', 'Retry')
                      : starting
                        ? t('启动', 'Start')
                        : t('安装', 'Install')}
                </button>
              ) : ollamaStopped(client) ? (
                <a className="outline" href={source.url} {...external}>
                  <ArrowUpRight />
                  {t('启动指引', 'Start guide')}
                </a>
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
                  {needsModel
                    ? t('下载模型', 'Get models')
                    : desktopOnly(client)
                      ? t('安装 CLI', 'Install CLI')
                      : t('安装', 'Install')}
                </a>
              ) : canLogin ? (
                <button className="outline" disabled={!!pending} onClick={() => request(id, 'login')}>
                  <LogIn />
                  {pending?.id === id
                    ? t('打开中…', 'Opening…')
                    : notice === 'failed'
                      ? t('重试登录', 'Retry sign-in')
                      : t('登录', 'Sign in')}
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
