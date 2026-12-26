import { Network } from 'lucide-react'
import { useState } from 'react'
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
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState('')
  const routes = clients.flatMap((c) => (isCloud(c.id) ? [{ ...c, name: cloud[c.id].name }] : []))
  const router = routes.find((c) => c.id === 'openrouter')
  const localIcons =
    catalog?.iconSync?.localOnly ||
    routes.some(
      ({ apiStatus }) =>
        apiStatus?.enabled || ['external', 'reviewing', 'corrupt'].includes(apiStatus?.reason || ''),
    )
  const enabled = catalog && (catalog.auto || catalog.accounts || catalog.iconSync?.enabled)
  async function pause() {
    if (pending) return
    setPending(true)
    setIssue('')
    try {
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
      setPending(false)
    }
  }

  return (
    <section className="network-overview">
      <h4>
        <Network />
        {t('网络连接总览', 'Network overview')}
      </h4>
      <p>
        {t(
          '按已保存的配置列出网络路线。打开此处不会测试连接或查询 IP。',
          'Saved routes only. Opening this section does not test connections or look up IPs.',
        )}
      </p>
      <details>
        <summary>
          {t('模型调用与列表查询', 'Model calls and list queries')} · {routes.length}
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
      </details>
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
          {catalog && !catalog.keyType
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
            : catalog?.iconSync?.enabled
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
      {catalog && (
        <div className="network-pause">
          <strong role="status">
            {catalog.offline
              ? t('离线模式', 'Offline mode')
              : enabled
                ? t('部分或全部自动同步已开启', 'Automatic sync enabled')
                : t('自动同步已暂停', 'Automatic sync paused')}
          </strong>
          <small>
            {t(
              '仅控制模型库和评分、账号模型查询及图标补全。已发出的请求可能完成。手动操作、应用更新和客户端登录不受影响。可在模型库的同步设置中逐项开启。',
              'Controls catalog and ratings refresh, account model discovery and logo fetching. Requests already sent may complete. Manual actions, app updates and client sign-in are unaffected. Re-enable individual options in Model library → Sync settings.',
            )}
          </small>
          {catalog.policyBlocked && (
            <small role="alert">
              {t(
                '设置已更改或无法读取。请到同步设置中核对并保存。',
                'Settings changed or could not be read. Review and save them in Sync settings.',
              )}
            </small>
          )}
          {enabled && !catalog.offline && (
            <button type="button" className="outline" disabled={pending} onClick={() => void pause()}>
              {pending ? t('正在暂停…', 'Pausing…') : t('暂停后台同步', 'Pause background sync')}
            </button>
          )}
          {issue && (
            <small className="error" role="alert">
              {issue}
            </small>
          )}
        </div>
      )}
    </section>
  )
}
