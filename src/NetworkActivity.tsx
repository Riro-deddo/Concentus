import { RadioTower } from 'lucide-react'
import { useState } from 'react'
import { cloud, type Cloud } from './data'
import { t } from './i18n'

export type NetworkSnapshot = {
  sync?: Partial<
    Record<
      'accounts' | 'auto' | 'icons',
      {
        queued?: string
        started?: string
        canceled?: string
        finished?: string
        failed?: boolean
        application?: 'applied' | 'invalid' | 'unavailable'
        batch?: { applied: number; invalid: number; unavailable: number }
        appliedAt?: number
      }
    >
  >
  policy?: {
    networkRevision: string
    saved?: Record<'auto' | 'accounts' | 'icons', boolean>
    auto: boolean
    accounts: boolean
    eligibleAccounts?: number
    accountScan?: 'pending' | 'partial' | 'complete'
    accountCheckedAt?: number
    icons: boolean
    offline: boolean
    localOnly: boolean
    policyBlocked: boolean
    ratings: boolean
    iconsAvailable?: boolean
    syncing: boolean
    stopping?: boolean
    syncSource?: 'manual' | 'background'
    syncNumber?: number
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
    failed?: number
  }[]
}

const initiatorLabel = (value: string) =>
  value === 'background'
    ? t('后台', 'Background')
    : value === 'manual'
      ? t('用户操作', 'User action')
      : value === 'update'
        ? t('应用更新', 'App update')
        : t('未知', 'Unknown')

export function SyncPermissions({
  snapshot,
  localIcons,
}: {
  snapshot: NetworkSnapshot
  localIcons: boolean
}) {
  const { policy, rows } = snapshot
  if (!policy) return null
  const groups = [
    { id: 'auto', name: t('目录与评分', 'Catalog and scores'), purposes: ['catalog', 'ratings', 'backup'] },
    { id: 'accounts', name: t('账号模型列表', 'Account models'), purposes: ['list'] },
    { id: 'icons', name: t('厂商图标', 'Publisher logos'), purposes: ['icons'] },
  ] as const
  return (
    <dl className="network-permissions">
      {groups.map(({ id, name, purposes }) => {
        const saved = policy.saved?.[id] ?? policy[id]
        const allowed = policy.policyBlocked
          ? t('待核对', 'Check settings')
          : saved
            ? t('已允许', 'Allowed')
            : t('未允许', 'Off')
        const reason = policy.offline
          ? t('离线模式', 'Offline')
          : policy.policyBlocked
            ? t('设置待核对', 'Needs review')
            : !saved
              ? t('已暂停', 'Paused')
              : id === 'icons' && localIcons
                ? t('仅用缓存 · 代理限制', 'Cache only · proxy policy')
                : id === 'icons' && policy.iconsAvailable === false
                  ? t('服务不可用', 'Unavailable')
                  : id === 'icons' && !policy.auto
                    ? t('仅手动同步时', 'Manual sync only')
                    : ''
        const eligible =
          id === 'accounts' && !reason
            ? policy.accountScan === 'pending'
              ? t('首次扫描中 · 数量待核对', 'First scan pending · Count unavailable')
              : policy.accountScan === 'partial'
                ? t('部分扫描未完成 · 数量待核对', 'Partial scan · Count unavailable')
                : policy.eligibleAccounts === undefined
                  ? t('数量待核对', 'Count unavailable')
                  : policy.eligibleAccounts === 0
                    ? t('无可同步账号', 'No eligible accounts')
                    : t(policy.eligibleAccounts + ' 个连接可同步', policy.eligibleAccounts + ' eligible')
            : ''
        const group = rows.filter((r) => purposes.some((p) => p === r.purpose))
        const receipt = snapshot.sync?.[id]
        const last = receipt?.started ?? group.find((r) => r.started > 0)?.initiator
        const active = new Set(
          group.filter((r) => r.queued || r.inFlight).map((r) => initiatorLabel(r.initiator)),
        )
        const finished = group.reduce((sum, r) => sum + r.started - r.inFlight, 0)
        const queued = group.reduce((sum, r) => sum + r.queued, 0)
        const canceled = group.reduce((sum, r) => sum + r.stopped, 0)
        const failures = group.every((r) => r.failed !== undefined)
          ? group.reduce((sum, r) => sum + (r.failed ?? 0), 0)
          : undefined
        const pending = group.reduce((sum, r) => sum + r.queued + r.inFlight, 0)
        if (id === 'auto' && policy.syncing && policy.syncSource)
          active.add(initiatorLabel(policy.syncSource))
        return (
          <div key={id} data-permission={id}>
            <dt>{name}</dt>
            <dd>
              <span>
                {allowed} · {reason || eligible || t('自动同步生效', 'Auto-sync on')}
              </span>
              {id === 'accounts' && !!policy.accountCheckedAt && (
                <small>
                  {t('上次完整扫描 · ', 'Last full scan · ') +
                    new Date(policy.accountCheckedAt).toLocaleTimeString()}
                </small>
              )}
              <small data-active={!!active.size}>
                {active.size
                  ? (id === 'auto' && policy.stopping ? t('正在停止', 'Stopping') : t('处理中', 'Active')) +
                    (pending ? ' ' + pending : '') +
                    ' · ' +
                    [...active].join(t('、', ', '))
                  : t('空闲', 'Idle')}
                {!!finished && ' · ' + t('已结束 ', 'Ended ') + finished}
              </small>
              {last && <small>{t('最近发起方 · ', 'Last activity · ') + initiatorLabel(last)}</small>}
              {(receipt || queued > 0 || canceled > 0 || (finished > 0 && failures !== undefined)) && (
                <details data-sync-receipt="">
                  <summary>{t('同步回执', 'Sync receipt')}</summary>
                  <small>{t('本次服务运行累计', 'Totals for this service session')}</small>
                  <small>
                    {[
                      queued > 0 && t('排队 ', 'Queued ') + queued,
                      canceled > 0 && t('启动前取消 ', 'Canceled before start ') + canceled,
                      finished > 0 &&
                        failures !== undefined &&
                        t('请求正常结束 ', 'Requests completed ') + (finished - failures),
                      !!failures && t('失败 ', 'Failed ') + failures,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  {receipt?.queued && (
                    <small>{t('最近入队 · ', 'Last queued · ') + initiatorLabel(receipt.queued)}</small>
                  )}
                  {receipt?.canceled && (
                    <small>
                      {t('最近启动前取消 · ', 'Last canceled before start · ') +
                        initiatorLabel(receipt.canceled)}
                    </small>
                  )}
                  {receipt?.finished && (
                    <small>
                      {t('最近结束 · ', 'Last finished · ') +
                        initiatorLabel(receipt.finished) +
                        ' · ' +
                        (receipt.failed ? t('失败', 'Failed') : t('请求正常结束', 'Request completed'))}
                    </small>
                  )}
                  {receipt?.batch && (
                    <small className="sync-batch">
                      {t('最近完成的一批 · 已应用 ', 'Last completed batch · Applied ')}
                      {receipt.batch.applied}
                      {t(' · 未应用 ', ' · Not applied ')}
                      {receipt.batch.invalid + receipt.batch.unavailable}
                      {!!receipt.batch.invalid && t(' · 列表无效 ', ' · Invalid ') + receipt.batch.invalid}
                      {!!receipt.batch.unavailable &&
                        t(' · 未取全 ', ' · Incomplete ') + receipt.batch.unavailable}
                    </small>
                  )}
                  {receipt?.application && (
                    <small>
                      {t('最近一次 API 列表处理 · ', 'Latest API list processing · ')}
                      {receipt.application === 'applied'
                        ? t('解析成功，已应用', 'Parsed and applied')
                        : receipt.application === 'invalid'
                          ? t('列表无效，未应用', 'Invalid list, not applied')
                          : t('未取得完整列表，未应用', 'List unavailable, not applied')}
                    </small>
                  )}
                  {!!receipt?.appliedAt && (
                    <small>
                      {t('上次成功应用 · ', 'Last applied · ')}
                      {new Date(receipt.appliedAt).toLocaleString(undefined, {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </small>
                  )}
                  <small>
                    {t('请求结束并不代表数据已更新。', 'A completed request does not confirm an update.')}
                  </small>
                  <small>{t('已发起不代表对方已收到内容。', 'Dispatch does not confirm delivery.')}</small>
                </details>
              )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

export function NetworkActivity({ snapshot }: { snapshot?: NetworkSnapshot }) {
  const [explain, setExplain] = useState(false)
  const rows = snapshot?.rows ?? []
  const count = (field: 'queued' | 'inFlight' | 'started') => rows.reduce((sum, r) => sum + r[field], 0)
  const purposes: Record<string, string> = {
    model: t('任务调用', 'Task'),
    list: t('查询模型', 'List models'),
    login: t('登录', 'Sign in'),
    logout: t('退出登录', 'Sign out'),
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
              {rows.map(
                ({ purpose, destination, path, initiator, queued, inFlight, started, stopped, failed }) => (
                  <li key={[purpose, destination, path, initiator].join('/')}>
                    <b>
                      {Object.hasOwn(cloud, destination)
                        ? cloud[destination as Cloud].name
                        : (services[destination] ?? unknown)}{' '}
                      · {purposes[purpose] ?? unknown}
                    </b>
                    <small>
                      {initiatorLabel(initiator)} · {paths[path] ?? unknown}
                    </small>
                    <small>
                      {t('已发起 ', 'Started ')}
                      {started}
                      {!!failed && ' · ' + t('失败 ', 'Failed ') + failed}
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
                ),
              )}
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
      <button
        type="button"
        className="text explain-network"
        aria-expanded={explain}
        onClick={() => setExplain(!explain)}
      >
        {t('暂停后为何还有活动？', 'Why can activity continue after pausing?')}
      </button>
      {explain && (
        <small>
          {t(
            '已发起是累计次数。手动操作、模型任务、会话到期退出和应用更新仍可联网，已发请求可能完成。这里只统计工作台可见的操作，包括直接发起的盘古登录和 Open WebUI 登录、退出。登录状态检查、网页和独立客户端的内部请求不在统计内。',
            'Started counts earlier operations too. User actions, tasks, session expiry and app updates can still use the network. Sent requests may finish. Counts include direct Pangu sign-in and Open WebUI sign-in and sign-out. Sign-in status checks and internal traffic from websites or separate clients are outside this view.',
          )}
        </small>
      )}
    </section>
  )
}
