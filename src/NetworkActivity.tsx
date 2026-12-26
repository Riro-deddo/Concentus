import { RadioTower } from 'lucide-react'
import { cloud, type Cloud } from './data'
import { t } from './i18n'

export type NetworkSnapshot = {
  policy?: {
    networkRevision: string
    auto: boolean
    accounts: boolean
    icons: boolean
    offline: boolean
    localOnly: boolean
    policyBlocked: boolean
    ratings: boolean
  }
  rows: {
    purpose: string
    destination: string
    path: string
    initiator: string
    queued: number
    inFlight: number
    started: number
    stopped: number
  }[]
}

export function NetworkActivity({ snapshot }: { snapshot?: NetworkSnapshot }) {
  const rows = snapshot?.rows ?? []
  const count = (field: 'queued' | 'inFlight' | 'started') => rows.reduce((sum, r) => sum + r[field], 0)
  const purposes: Record<string, string> = {
    model: t('任务调用', 'Task'),
    list: t('查询模型', 'List models'),
    test: t('测试连接', 'Test connection'),
    location: t('查询出口', 'Exit lookup'),
    catalog: t('公开目录', 'Public catalog'),
    backup: t('备用目录', 'Backup catalog'),
    ratings: t('官方评分', 'Official scores'),
    icons: t('图标任务', 'Logo job'),
    check: t('检查更新', 'Check for updates'),
    download: t('下载更新', 'Download update'),
  }
  const services: Record<string, string> = {
    openwebui: 'Open WebUI',
    pangu: t('华为盘古', 'Pangu'),
    ollama: 'Ollama',
    codex: 'Codex',
    agy: 'Antigravity',
    gemini: 'Gemini CLI',
    qwencli: 'Qwen Code',
    claude: 'Claude Code',
    geojs: 'GeoJS',
    github: 'GitHub',
    analysis: 'Artificial Analysis',
    publishers: t('图标来源', 'Logo sources'),
  }
  const paths: Record<string, string> = {
    current: t('当前网络', 'Current network'),
    proxy: t('自定义代理', 'Custom proxy'),
    independent: t('独立联网', 'Separate connection'),
    device: t('本机服务', 'Local service'),
    client: t('独立客户端', 'Separate client'),
  }
  const causes: Record<string, string> = {
    background: t('后台', 'Background'),
    manual: t('用户操作', 'User action'),
    update: t('应用更新', 'App update'),
  }
  const unknown = t('未知', 'Unknown')
  return (
    <section className="network-activity">
      <h4>
        <RadioTower />
        {t('联网活动', 'Network activity')}
      </h4>
      <p>
        {t(
          '本次服务运行期间的操作计数，仅保留在内存中。记录已交给连接的操作，不代表对方已收到内容。独立应用后续联网不可见。',
          'In-memory counts for this service session. A dispatch to a connection does not confirm delivery. Further traffic from other apps is outside this view.',
        )}
      </p>
      {!snapshot ? (
        <small role="status">{t('活动待核对', 'Activity unavailable')}</small>
      ) : (
        <details>
          <summary>
            {t('排队 ', 'Queued ')}
            {count('queued')} · {t('进行中 ', 'In progress ')}
            {count('inFlight')} · {t('已发起 ', 'Started ')}
            {count('started')}
          </summary>
          {!rows.length ? (
            <small>{t('尚无活动记录', 'No activity recorded')}</small>
          ) : (
            <ul>
              {rows.map(({ purpose, destination, path, initiator, queued, inFlight, started, stopped }) => (
                <li key={[purpose, destination, path, initiator].join('/')}>
                  <b>
                    {Object.hasOwn(cloud, destination)
                      ? cloud[destination as Cloud].name
                      : (services[destination] ?? unknown)}{' '}
                    · {purposes[purpose] ?? unknown}
                  </b>
                  <small>
                    {causes[initiator] ?? unknown} · {paths[path] ?? unknown}
                  </small>
                  <small>
                    {t('已发起 ', 'Started ')}
                    {started}
                    {!!inFlight && (
                      <>
                        {' '}
                        · {t('进行中 ', 'In progress ')}
                        {inFlight}
                      </>
                    )}
                    {!!queued && (
                      <>
                        {' '}
                        · {t('排队 ', 'Queued ')}
                        {queued}
                      </>
                    )}
                    {!!stopped && (
                      <>
                        {' '}
                        · {t('排队时取消 ', 'Canceled in queue ')}
                        {stopped}
                      </>
                    )}
                  </small>
                </li>
              ))}
            </ul>
          )}
          <small>
            {t(
              '按服务、用途和线路合并，优先保留最近的活动。图标和更新按作业统计，模型 API 收到响应头即结束本次联网计数，回答可能仍在生成。',
              'Grouped by service, purpose and route, favoring recent activity. Logos and updates count as jobs. Model API requests leave the active count at response headers, even if text is still streaming.',
            )}
          </small>
        </details>
      )}
    </section>
  )
}
