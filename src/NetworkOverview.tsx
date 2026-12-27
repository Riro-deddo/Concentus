import { Network } from 'lucide-react'
import { useState, useCallback, useEffect, useRef } from 'react'
import { NetworkActivity, SyncPermissions, type NetworkSnapshot } from './NetworkActivity'
import { api, cloud, isCloud, type Client } from './data'
import { t, systemText } from './i18n'
import type { Catalog } from './catalog'

export type NetworkProps = {
  clients: Client[]
  catalog?: Catalog
  changeCatalog: (snapshot: Catalog) => void
}

function route(status?: Client['apiStatus']) {
  if (!status) return t('无法确认', 'Unknown')
  if (status.paused || (status.reason && !(status.reason === 'cooldown' && status.retryAt <= Date.now())))
    return t('已停止', 'Blocked')
  return status.enabled ? t('自定义代理', 'Custom proxy') : t('当前网络', 'Current network')
}

export function NetworkOverview({ clients, catalog, changeCatalog }: NetworkProps) {
  const [pending, setPending] = useState<'pause' | 'stop'>()
  const [issue, setIssue] = useState('')
  const [snapshot, setSnapshot] = useState<NetworkSnapshot>()
  const [unavailable, setUnavailable] = useState(false)
  const mounted = useRef(false)
  const reading = useRef<AbortController | null>(null)
  const read = useCallback(async () => {
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    try {
      const data: NetworkSnapshot = await (
        await api(
          'network-activity',
          undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        )
      ).json()
      if (!Array.isArray(data.rows)) throw new Error()
      if (controller.signal.aborted) return
      setSnapshot(data)
      setUnavailable(false)
    } catch {
      if (controller.signal.aborted) return
      setSnapshot(undefined)
      setUnavailable(true)
    } finally {
      if (reading.current === controller) reading.current = null
    }
  }, [])
  useEffect(() => {
    mounted.current = true
    setSnapshot(undefined)
    const poll = () => {
      if (!document.hidden && !reading.current) void read()
    }
    const onFocus = () => {
      if (!document.hidden) void read()
    }
    void read()
    const timer = window.setInterval(poll, 2500)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      mounted.current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
      reading.current?.abort()
      reading.current = null
    }
  }, [read, catalog?.networkRevision])
  const policy = snapshot?.policy
  const routes = clients.flatMap((c) => (isCloud(c.id) ? [{ ...c, name: cloud[c.id].name }] : []))
  const router = routes.find((c) => c.id === 'openrouter')
  const localIcons =
    policy?.localOnly ||
    routes.some(
      ({ apiStatus }) =>
        apiStatus?.enabled || ['external', 'reviewing', 'corrupt'].includes(apiStatus?.reason || ''),
    )
  const allowed = policy && (policy.auto || policy.accounts || policy.icons || policy.saved?.icons)
  async function control(action: 'pause' | 'stop') {
    if (pending) return
    setPending(action)
    setIssue('')
    reading.current?.abort()
    try {
      if (action === 'stop') {
        await api('catalog', {
          action: 'stopSync',
          syncNumber: policy?.syncNumber,
          networkRevision: policy?.networkRevision,
        })
        return
      }
      const data: Catalog = await (
        await api('catalog', { action: 'settings', auto: false, accounts: false, icons: false })
      ).json()
      changeCatalog(data)
      if (data.auto || data.accounts || data.iconSync?.enabled) {
        setIssue(t('请在模型库核对自动同步设置。', 'Review automatic sync in the model library.'))
      }
    } catch (e) {
      setIssue(systemText((e as Error).message))
    } finally {
      setPending(undefined)
      if (mounted.current) void read()
    }
  }

  return (
    <>
      <section className="network-overview">
        <h4>
          <Network />
          {t('网络连接总览', 'Network overview')}
        </h4>
        <div className="network-pause">
          <strong role="status">
            {!policy
              ? t('暂停状态待核对', 'Pause status unknown')
              : policy.offline
                ? t('离线模式', 'Offline mode')
                : !policy.auto &&
                    policy.accounts &&
                    (policy.accountScan === 'pending' || policy.accountScan === 'partial')
                  ? t('已开启账号同步 · 数量待核对', 'Account sync enabled · Count pending')
                  : !policy.auto && policy.accounts && policy.eligibleAccounts === 0
                    ? t('已开启账号同步 · 无可同步账号', 'Account sync enabled · No eligible accounts')
                    : policy.auto || policy.accounts
                      ? t('已开启自动同步', 'Automatic sync enabled')
                      : allowed
                        ? t('自动同步未生效', 'Automatic sync inactive')
                        : t('自动同步已暂停', 'Automatic sync paused')}
          </strong>
          {snapshot && <SyncPermissions snapshot={snapshot} localIcons={localIcons} />}
          {policy?.policyBlocked && (
            <small role="alert">
              {t(
                '设置已更改或无法读取。请到同步设置中核对并保存。',
                'Settings changed or could not be read. Review and save them in Sync settings.',
              )}
            </small>
          )}
          {unavailable && (
            <small className="error" role="alert">
              {t(
                '无法核对当前状态，仍可尝试暂停。',
                'Cannot verify current access. You can still request a pause.',
              )}
            </small>
          )}
          {policy?.syncing && policy.syncNumber !== undefined && (
            <button
              type="button"
              className="outline stop-sync"
              disabled={!!pending || policy.stopping}
              onClick={() => void control('stop')}
            >
              {pending === 'stop' || policy.stopping
                ? t('正在停止…', 'Stopping…')
                : t('仅停止本次目录同步', 'Stop this catalog sync only')}
            </button>
          )}
          {(allowed || !policy || policy?.policyBlocked) && !policy?.offline && (
            <button
              type="button"
              className="outline pause-all"
              disabled={!!pending}
              onClick={() => void control('pause')}
            >
              {pending === 'pause' ? t('正在暂停…', 'Pausing…') : t('暂停后台同步', 'Pause background sync')}
            </button>
          )}
          <small>
            {t(
              '暂停将关闭以上三项并中止当前目录同步。已发出的请求可能完成。手动操作、任务、登录检查、外部客户端和应用更新仍可联网。可在模型库的同步设置中逐项恢复。',
              'Pause disables all three permissions and stops the current catalog sync. Sent requests may finish. User actions, tasks, sign-in checks, external clients and app updates can still connect. Restore individual options in the model library’s sync settings.',
            )}
          </small>
          <small>
            {t(
              '按允许自动查询列表的连接计数。处理中的操作含排队，已结束含失败。发起方按实际启动排序。只统计本次服务保留的操作，正常结束不代表对方已收到内容。',
              'Counts reflect connections eligible for automatic listing. Active includes queued work. Ended includes failures. Last activity uses dispatch order. Local completion does not confirm delivery. Only retained session events are counted.',
            )}
          </small>
          {issue && (
            <small className="error" role="alert">
              {issue}
            </small>
          )}
        </div>
        <p>
          {t(
            '按已保存的配置列出网络路线。打开此处不会测试连接或查询 IP。',
            'Saved routes only. Opening this section does not test connections or look up IPs.',
          )}
        </p>
        <details>
          <summary>
            {t('查看联网线路', 'View network routes')} · {routes.length} API
          </summary>
          <ul>
            {routes.map(({ id, name, apiStatus }) => (
              <li key={id}>
                <span>{name}</span>
                <b>{route(apiStatus)}</b>
              </li>
            ))}
          </ul>
          <p>
            {t(
              '每个 API 使用自己的设置。模型列表自动刷新还需在该 API 的高级设置中开启。',
              'Each API uses its own settings. Scheduled list queries also require auto-refresh for that API.',
            )}
          </p>
          <dl>
            <dt>{t('公开模型目录', 'Public model catalog')}</dt>
            <dd>
              OpenRouter · {route(router?.apiStatus)}
              {t(
                '。目录获取失败时，GitHub 备用清单独立联网。',
                '. GitHub uses a separate connection if the catalog fetch fails.',
              )}
            </dd>
            <dt>{t('官方评分', 'Official ratings')}</dt>
            <dd>
              {!policy
                ? t('状态待核对', 'Status unknown')
                : !policy.ratings
                  ? t(
                      '未连接 Artificial Analysis，公开评分随目录获取。',
                      'Artificial Analysis is disconnected. Public scores come with the catalog.',
                    )
                  : t('Artificial Analysis 使用独立连接。', 'Artificial Analysis connects separately.')}
            </dd>
            <dt>{t('厂商图标', 'Publisher logos')}</dt>
            <dd>
              {localIcons
                ? t(
                    '仅使用本机缓存。启用 API 代理时不自动获取图标。',
                    'Local cache only. Logo fetching stops when an API proxy is enabled.',
                  )
                : !policy
                  ? t('状态待核对', 'Status unknown')
                  : policy.icons
                    ? t('允许独立联网补全图标。', 'Logo fetching can use a separate connection.')
                    : t('未开启图标补全。', 'Logo fetching is off.')}
            </dd>
            <dt>{t('应用更新', 'App updates')}</dt>
            <dd>{t('桌面版独立联网检查更新。', 'The desktop app checks for updates separately.')}</dd>
            <dt>{t('网页与独立客户端', 'Websites and clients')}</dt>
            <dd>
              {t(
                '网页、账号、客户端和本机服务的实际出口无法在此确认。',
                'This panel cannot verify exits for websites, accounts, clients or local services.',
              )}
            </dd>
          </dl>
        </details>
      </section>
      <NetworkActivity snapshot={snapshot} />
    </>
  )
}
