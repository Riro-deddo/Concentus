import { systemText, t } from './i18n'
import { useState } from 'react'
import { Boxes, Cable, CircleUserRound, FlaskConical, Globe, Monitor, RefreshCw } from 'lucide-react'
import { category, type Client, type Mode, type Step, type Provider } from './data'
import { ClientList } from './ClientList'
import { Accounts } from './Accounts'
import { Leaderboard } from './Leaderboard'
import type { Catalog } from './catalog'
import { WebAccounts } from './WebAccounts'
import './connections.css'
import './web.css'
import './leaderboard.css'
import './catalog.css'

const connectionLabels = [
  ['网页版', '网页版', Globe],
  ['模型 API', 'API', Cable],
  ['账号登录', '账号', CircleUserRound],
  ['本机客户端', '客户端', Monitor],
] as const

type ConnectionProps = {
  desktop: boolean
  mine?: boolean
  catalog?: Catalog
  change: (catalog: Catalog) => void
  clients: Client[]
  target?: Provider
  canLogin: boolean
  watching: boolean
  rescan: () => void
  refresh: (reason?: 'return' | 'manual', client?: Provider) => Promise<void>
  loading: boolean
  use: (id: Provider) => void
  webGroup: React.ComponentProps<typeof WebAccounts>['webGroup']
  useRanked: (steps: Step[], mode: Mode) => void
  update: (client: Client) => void
  demo: () => void
  notify: (msg: string) => void
}
export function Connections(p: ConnectionProps) {
  const [tab, setTab] = useState<ReturnType<typeof category> | '智能榜'>(
    p.target ? category(p.target) : '智能榜',
  )
  const sections = connectionLabels
    .map(([label, shortLabel, Icon]) => ({
      label,
      shortLabel,
      Icon,
      clients: p.clients.filter((c) => category(c.id) === label),
    }))
    .filter((s) => s.clients.length)
  const current = sections.find((s) => s.label === tab) ?? sections[0]
  return (
    <>
      <div className="line connect-heading">
        <h1>{t('模型连接', 'Connections')}</h1>
        <div className="model-refresh">
          {p.watching && (
            <small
              title={t(
                '页面在前台时自动检查本机客户端和本地模型',
                'Check for local clients and models while this page is visible',
              )}
            >
              {t('自动检测中', 'Auto-detecting')}
            </small>
          )}
          <button
            className="outline"
            onClick={p.rescan}
            disabled={p.loading}
            title={t('刷新本机客户端和账号模型', 'Refresh clients and account models')}
          >
            <RefreshCw className={p.loading ? 'spin' : ''} />
            {p.loading ? t('刷新中', 'Refreshing') : t('刷新', 'Refresh')}
          </button>
        </div>
      </div>
      <div className="connect-tabs" role="group" aria-label={t('连接方式', 'Connection types')}>
        <button aria-pressed={tab === '智能榜'} onClick={() => setTab('智能榜')}>
          <Boxes />
          {t('模型库', 'Model library')}
        </button>
        {sections.map(({ label, shortLabel, Icon }) => (
          <button
            key={label}
            title={systemText(label)}
            aria-pressed={tab === label}
            onClick={() => setTab(label)}
          >
            <Icon />
            {systemText(shortLabel)}
          </button>
        ))}
      </div>
      {!p.loading && p.clients.length > 0 && (!p.catalog || !p.watching) && (
        <p className="error">
          {t(
            '本机服务仍在运行旧版本。请关闭旧服务并重新启动 Concentus，然后刷新页面。',
            'An older local service is running. Stop it, restart Concentus and refresh this page.',
          )}
        </p>
      )}
      {tab === '智能榜' ? (
        <Leaderboard {...p} />
      ) : !current ? (
        <p>
          {p.loading
            ? t('正在检测连接…', 'Checking connections…')
            : t('未获取到连接信息，请刷新。', 'No connection details available. Try refreshing.')}
        </p>
      ) : current.label === '网页版' ? (
        <WebAccounts {...p} />
      ) : current.label !== '本机客户端' ? (
        <Accounts
          key={current.label}
          {...p}
          clients={current.clients}
          showClients={() => setTab('本机客户端')}
        />
      ) : (
        <ClientList {...p} clients={current.clients} />
      )}
      <button className="outline" onClick={p.demo}>
        <FlaskConical />
        {t('离线演练', 'Offline demo')}
      </button>
    </>
  )
}
