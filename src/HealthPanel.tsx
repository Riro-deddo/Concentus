import { updateReceipt } from './updateReceipt'
import { useEffect, useState } from 'react'
import { Database, Download, Monitor, RefreshCw, Server, Package } from 'lucide-react'
import { version } from '../package.json'
import { confirmedModels } from '../shared/policy.mjs'
import { diagnostic, diagnosticLabel } from './setupDiagnostics'
import { scanTrace, type LastScan } from './clientRefresh'
import { sources, type Client } from './data'
import { t } from './i18n'
import { storageHealth, type StorageHealth } from './storageHealth'
import './health.css'

type Props = {
  clients: Client[]
  onRefresh: () => Promise<boolean>
  status?: {
    current: string
    phase: string
    lastUpdate?: import('./updateReceipt').UpdateReceipt
    error?: string
    checkedAt?: number
    offline?: boolean
    canInstall: boolean
  }
  online?: boolean
  failedScan?: LastScan
  watching: boolean
  desktop: boolean
}

const ids = ['codex', 'agy', 'claude', 'qwencli', 'gemini', 'ollama'] as const
function clientStatus(c: Client) {
  if (c.rechecking || c.modelScan || c.qwenModelCheck) return 'checking'
  if (c.probeReason === 'timeout') return 'timeout'
  if (c.probeReason || c.discoveryError) return 'unknown'
  if (c.status === 'missing')
    return c.id === 'ollama' && (c.desktopInstalled || c.cliInstalled) ? 'stopped' : 'missing'
  if (c.id === 'ollama') return c.status === 'ready' ? 'ready' : 'empty'
  if (c.qwenLogin === 'offline') return 'offline'
  if (
    c.qwenLogin === 'starting' ||
    c.qwenLogin === 'waiting' ||
    c.browserLogin === 'starting' ||
    c.browserLogin === 'waiting' ||
    c.browserLogin === 'verifying'
  )
    return 'authorizing'
  if (c.qwenBlocked || c.browserLogin === 'failed' || c.qwenLogin === 'failed') return 'failed'
  if (c.status === 'login' || c.status === 'ready') return c.status
  return 'installed'
}
function summarize(clients: Client[]) {
  return ids.flatMap((id) => {
    const c = clients.find((item) => item.id === id)
    if (!c) return []
    const source =
      c.cliSource === 'system' || c.cliSource === 'managed'
        ? c.cliSource
        : c.desktopInstalled && c.cliInstalled === false
          ? 'desktop'
          : 'unknown'
    const status = clientStatus(c)
    const models = new Set(confirmedModels(c)).size
    return [{ id, source, status, models, setup: diagnostic(c) }]
  })
}
type LocalClient = ReturnType<typeof summarize>[number]

function clientState({ id, status, source }: LocalClient) {
  if (status === 'offline') return t('离线，未复查', 'Offline')
  if (status === 'stopped') return t('待启动', 'Start service')
  if (status === 'empty') return t('待下载模型', 'Add models')
  if (status === 'authorizing') return t('授权中', 'Signing in')
  if (status === 'checking') return t('正在复查', 'Rechecking')
  if (status === 'timeout') return t('检测超时', 'Timed out')
  if (status === 'unknown') return t('待确认', 'Unconfirmed')
  if (status === 'failed') return t('授权异常', 'Check sign-in')
  if (source === 'desktop' && id !== 'ollama') return t('需安装 CLI', 'Needs CLI')
  if (status === 'missing') return t('未检测到', 'Not detected')
  if (status === 'ready') return id === 'ollama' ? t('已连接', 'Connected') : t('已登录', 'Signed in')
  if (status === 'login') return t('待登录', 'Sign in')
  return t('登录待确认', 'Unconfirmed')
}

function platform() {
  const value = navigator.platform
  if (/^Win/i.test(value)) return 'Windows'
  if (/^Mac/i.test(value)) return 'macOS'
  if (/^Linux/i.test(value)) return 'Linux'
  return 'Other'
}
function updateInfo(desktop: boolean, status: Props['status']) {
  if (!desktop) return { phase: 'browser', label: t('网页版', 'Browser') }
  if (!status) return { phase: 'unknown', label: t('状态未知', 'Unknown') }
  if (status.offline || status.error === 'offline') return { phase: 'offline', label: t('已离线', 'Offline') }
  const labels = {
    idle: status.checkedAt ? t('已检查', 'Checked') : t('尚未检查', 'Not checked'),
    checking: t('检查中', 'Checking'),
    available: t('有新版本', 'Update available'),
    downloading: t('下载中', 'Downloading'),
    ready: t('可安装', 'Ready to install'),
    verifying: t('核实安装状态', 'Verifying installation'),
    installing: t('安装中', 'Installing'),
    error: t('更新异常', 'Update issue'),
    unknown: t('状态未知', 'Unknown'),
  }
  const phase = Object.hasOwn(labels, status.phase) ? (status.phase as keyof typeof labels) : 'unknown'
  return { phase, label: labels[phase] }
}

function download(report: unknown) {
  const link = document.createElement('a')
  link.download = 'Concentus-diagnostics.json'
  link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
export default function HealthPanel({
  clients,
  onRefresh,
  status,
  online,
  watching,
  desktop,
  failedScan,
}: Props) {
  const [storage, setStorage] = useState<StorageHealth>()
  const [checking, setChecking] = useState(false)
  const [limited, setLimited] = useState(false)
  const [error, setError] = useState('')
  const local = failedScan && !failedScan.partial ? [] : summarize(clients.filter((c) => !c.scanIncomplete))
  const ready = local.filter((c) => c.status === 'ready').length
  const needsCheck = local.some(
    (c) =>
      ['unknown', 'timeout', 'failed', 'login', 'installed'].includes(c.status) || c.source === 'desktop',
  )
  const service = online === undefined ? 'checking' : online ? 'online' : 'offline'
  const updates = updateInfo(desktop, status)
  const appVersion = status?.current && /^\d+\.\d+\.\d+$/.test(status.current) ? status.current : version
  const device = platform()
  function inspect() {
    return storageHealth().catch(
      (): StorageHealth => ({ status: 'unavailable', records: 0, pending: 0, isolated: 0 }),
    )
  }
  useEffect(() => {
    let active = true
    void inspect().then((result) => {
      if (active) setStorage(result)
    })
    return () => {
      active = false
    }
  }, [])
  async function refresh() {
    setError('')
    setChecking(true)
    setStorage(undefined)
    try {
      const [, supported] = await Promise.all([inspect().then(setStorage), onRefresh()])
      setLimited(!supported)
    } catch {
      setError(
        t('复查失败，请确认本地服务正在运行。', 'Recheck failed. Make sure the local service is running.'),
      )
    } finally {
      setChecking(false)
    }
  }
  function save() {
    if (!storage) return
    setError('')
    try {
      const { status: state, records, pending, isolated, usage, quota } = storage
      // Only explicitly selected local fields. scanTrace is already restricted to
      // built-in IDs, counts, enum outcomes, retry causes and elapsed times.
      download({
        schema: 1,
        version: appVersion,
        platform: device,
        desktop: !!desktop,
        service,
        ...(failedScan && { clientScan: failedScan.partial ? 'partial' : 'failed' }),
        watching: !!watching,
        clients: local,
        ready,
        storage: {
          status: state,
          records,
          pending,
          isolated,
          usage,
          quota,
          ...(storage.pendingLegacy && { pendingLegacy: true }),
        },
        updates: updates.phase,
        ...(status?.lastUpdate && {
          lastUpdate: {
            from: status.lastUpdate.from,
            version: status.lastUpdate.version,
            result: status.lastUpdate.result,
            stage: status.lastUpdate.stage,
            elapsedMs: status.lastUpdate.elapsedMs,
          },
        }),
        scans: scanTrace(),
      })
    } catch {
      setError(t('无法导出，请检查下载权限。', 'Cannot export. Check download permissions.'))
    }
  }
  const storageState = storage?.status ?? 'checking'
  const used =
    storage?.usage !== undefined && storage.quota
      ? Math.min(100, Math.floor((storage.usage * 100) / storage.quota))
      : undefined
  return (
    <div className="health-panel">
      <section>
        <h3>
          <Server />
          {t('本地服务', 'Local service')}
          <span data-tone={service}>
            {online === undefined
              ? t('检测中', 'Checking')
              : online
                ? t('已连接', 'Connected')
                : t('未连接', 'Disconnected')}
          </span>
        </h3>
        <p>
          {online === false
            ? t('请启动本地服务，再重新检查。', 'Start the local service and check again.')
            : watching
              ? t('客户端变化时自动刷新', 'Watching for client changes')
              : t('可手动刷新客户端', 'Manual client refresh')}
        </p>
      </section>
      <section>
        <h3>
          <Monitor />
          {t('本机客户端', 'Local clients')}
          <span>{failedScan ? t('待复查', 'Recheck needed') : t(ready + ' 个就绪', ready + ' ready')}</span>
        </h3>
        {limited && online && (
          <p role="status" data-limited-refresh="" className="error">
            {t(
              '未能强制刷新，列表可能是缓存记录。请更新本地服务。',
              'Could not force a refresh. The list may be cached. Update the local service.',
            )}
          </p>
        )}
        {failedScan && (
          <p role="status" data-scan-stale="" className="error">
            {t('扫描未完成，请重新检查。', 'Scan incomplete. Recheck clients.')}
          </p>
        )}
        {failedScan?.clients.map(({ id, status, at }) => (
          <div key={id} data-client={id} data-status="unknown">
            <strong>{sources[id].name}</strong>
            <small>
              {!status
                ? t('待复查', 'Recheck needed')
                : status === 'ready'
                  ? t('上次就绪', 'Previously ready')
                  : status === 'missing'
                    ? t('上次未检测到', 'Previously missing')
                    : status === 'login'
                      ? t('上次待登录', 'Previously signed out')
                      : t('上次已安装', 'Previously installed')}
              {!!at && ' · ' + new Date(at).toLocaleTimeString()}
            </small>
          </div>
        ))}
        {local.map((c) => (
          <div key={c.id} data-client={c.id} data-status={c.status}>
            <strong>{sources[c.id].name}</strong>
            <small>
              {c.source === 'managed'
                ? t('托管 CLI', 'Managed CLI')
                : c.source === 'system'
                  ? t('系统 CLI', 'System CLI')
                  : c.source === 'desktop'
                    ? t('桌面版', 'Desktop')
                    : '—'}
            </small>
            <span>{clientState(c)}</span>
            <small>
              {c.models ? t(c.models + ' 个模型', c.models + (c.models === 1 ? ' model' : ' models')) : '—'}
            </small>
            {c.setup && (
              <div className="component-note" data-failed={c.setup.status === 'failed'}>
                {diagnosticLabel(c.setup)}
              </div>
            )}
          </div>
        ))}
        <p>
          {failedScan
            ? null
            : !local.length
              ? t('暂未获取客户端信息。', 'No client information yet.')
              : needsCheck
                ? t(
                    '在「我的模型」中安装或登录。检测超时可直接重试。',
                    'Install or sign in under My models. Retry a timed-out check.',
                  )
                : t('仅统计已确认的模型。', 'Only confirmed models are counted.')}
        </p>
      </section>
      <section data-storage={storageState}>
        <h3>
          <Database />
          {t('本地存储', 'Local storage')}
          <span data-tone={storageState}>
            {storageState === 'ok'
              ? t('可读取', 'Readable')
              : storageState === 'attention'
                ? t('需检查', 'Needs attention')
                : storage
                  ? t('读取受限', 'Unavailable')
                  : t('检测中', 'Checking')}
          </span>
        </h3>
        {storage && storageState !== 'unavailable' && (
          <p>
            {t(
              storage.records + ' 条记录 · ' + storage.pending + ' 待恢复 · ' + storage.isolated + ' 已隔离',
              storage.records +
                ' records · ' +
                storage.pending +
                ' pending · ' +
                storage.isolated +
                ' isolated',
            )}
            {used !== undefined && t(' · 已用 ' + used + '%', ' · ' + used + '% used')}
          </p>
        )}
        {storage?.pendingLegacy ? (
          <p>
            {t(
              '旧版历史尚未合并。请到设置中的本地存储核对。当前备份不含旧版记录。',
              'Older history is waiting for review in Settings → Local storage. Current backups exclude those records.',
            )}
          </p>
        ) : (
          storage &&
          storageState !== 'ok' && (
            <p>
              {t(
                '请先备份历史，再检查存储权限和可用空间。',
                'Back up history before checking storage access and free space.',
              )}
            </p>
          )
        )}
      </section>
      <section>
        <h3>
          <Package />
          {t('软件更新', 'Software updates')}
          <span data-tone={updates.phase}>{updates.label}</span>
        </h3>
        <p>
          Concentus v{appVersion} · {device}
          {updates.phase === 'error' && t(' · 请在设置中重新检查更新', ' · Retry in Settings')}
        </p>
        {status?.lastUpdate && (
          <p>
            {new Date(status.lastUpdate.at).toLocaleString()} · {updateReceipt(status.lastUpdate)}
          </p>
        )}
      </section>
      <footer>
        <p>
          {t(
            '重新检查会复查本机客户端，并按设置联网刷新已有账号，不检查软件更新。报告仅保存到本机，不含账号、路径、模型名称或任务内容。',
            'Recheck scans local clients and refreshes existing accounts online if enabled. It skips software updates. Reports stay local and omit accounts, paths, model names and task content.',
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        <div>
          <button className="outline health-export" onClick={save} disabled={checking || !storage}>
            <Download />
            {t('导出诊断报告', 'Export report')}
          </button>
          <button
            className="primary health-refresh"
            onClick={() => void refresh()}
            disabled={checking || !storage}
          >
            <RefreshCw />
            {checking ? t('正在复查', 'Rechecking') : t('重新检查', 'Recheck')}
          </button>
        </div>
      </footer>
    </div>
  )
}
