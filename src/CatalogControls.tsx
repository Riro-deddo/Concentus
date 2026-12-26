import { systemText, t } from './i18n'
import { useState, type FormEvent } from 'react'
import { ArrowUpRight, RefreshCw, Settings2, KeyRound, ShieldCheck } from 'lucide-react'
import { Modal } from './ui'
import { shortDate, type Catalog } from './catalog'
import { api } from './data'

export function CatalogControls({
  catalog,
  change,
  refresh,
  notify,
}: {
  catalog: Catalog
  change: (c: Catalog) => void
  refresh: () => void
  notify: (s: string) => void
}) {
  // Freeze the original checkboxes while editing. Only explicitly changed fields
  // are submitted, so another window's unrelated settings survive.
  const [initial, setInitial] = useState(catalog)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const busy = pending || catalog.syncing
  async function send(body: { action: string; [k: string]: unknown }) {
    if (busy) return
    setPending(true)
    setErrors([])
    try {
      const data: Catalog = await (await api('catalog', body)).json()
      change(data)
      if (body.action === 'settings') {
        setOpen(false)
        notify(t('同步设置已保存。', 'Sync settings saved.'))
      } else if (body.action === 'clearKey') {
        if (data.issues.length) setErrors(data.issues)
        notify(t('已断开本次会话的官方评分连接。', 'Official ratings disconnected for this session.'))
      } else if (!data.issues.length) {
        setOpen(false)
        notify(t('模型库和智能榜已更新。', 'Model library and rankings updated.'))
      } else setErrors(data.issues)
      if (body.action !== 'clearKey') refresh()
    } catch (e) {
      if (open && body.action === 'settings') {
        try {
          const fresh: Catalog = await (await api('catalog', undefined, AbortSignal.timeout(8000))).json()
          if (fresh.networkRevision && fresh.networkRevision !== initial.networkRevision) {
            change(fresh)
            setInitial(fresh)
            setErrors([
              t(
                '后台权限已变化，已重新读取。请核对当前选项后再保存。',
                'Background permissions changed. Review the reloaded options before saving.',
              ),
            ])
            return
          }
        } catch {
          // Keep the original error and never retry an access grant automatically.
        }
      }
      const message = (e as Error).message
      if (open) setErrors([message])
      else notify(systemText(message))
    } finally {
      setPending(false)
    }
  }
  function saveKey(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const input = e.currentTarget.querySelector('input')!
    const apiKey = input.value.trim()
    input.value = ''
    void send({ action: 'key', apiKey })
  }
  return (
    <>
      <div className="sync-actions">
        <button
          className="outline"
          onClick={() => {
            setErrors([])
            setInitial(catalog)
            setOpen(true)
          }}
        >
          <Settings2 />
          {t('同步设置', 'Sync settings')}
        </button>
        <button
          className="outline"
          disabled={busy || catalog.offline}
          onClick={() => void send({ action: 'refresh' })}
        >
          <RefreshCw className={busy ? 'spin' : ''} />
          {busy ? t('同步中…', 'Syncing…') : t('立即更新', 'Sync now')}
        </button>
      </div>
      {open && (
        <Modal
          title={t('模型同步设置', 'Model sync settings')}
          close={() => {
            if (!pending) setOpen(false)
          }}
        >
          <div className="sync-modal">
            {catalog.policyBlocked && (
              <p className="error" role="alert">
                {t(
                  '后台联网设置已更改或无法读取，自动同步已暂停。请核对后重新保存。',
                  'Background settings changed or could not be read. Automatic sync is paused. Review and save your choices.',
                )}
              </p>
            )}
            <p>
              {t(
                '目录和评分每天更新。更新失败时保留缓存，约一小时后重试。',
                'The catalog and scores update daily. If an update fails, Concentus keeps the cached data and retries in about an hour. ',
              )}
              {catalog.offline &&
                t('已通过启动环境禁用目录联网。', 'Online updates are disabled at startup.')}
            </p>
            <div className="sync-info">
              <div>
                {t('目录更新', 'Catalog updated')} <b>{shortDate(catalog.directoryAt)}</b>
              </div>
              <div>
                {t('评分更新', 'Scores updated')} <b>{shortDate(catalog.ratingsAt)}</b>
              </div>
              <div>
                {t('下次检查', 'Next check')}{' '}
                <b>{catalog.nextAt ? shortDate(catalog.nextAt) : t('已关闭', 'Off')}</b>
              </div>
              <div>
                {t('上次变化', 'Last changes')}{' '}
                <b>
                  {catalog.changes
                    ? t(
                        `新增 ${catalog.changes.added} · 移除 ${catalog.changes.removed} · 调价 ${catalog.changes.prices}`,
                        `${catalog.changes.added} added · ${catalog.changes.removed} removed · ${catalog.changes.prices} repriced`,
                      )
                    : t('暂无记录', 'No data yet')}
                </b>
              </div>
            </div>
            <form
              id="sync-options"
              key={initial.networkRevision}
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                const changes: Record<string, boolean> = {}
                for (const field of ['auto', 'accounts'] as const)
                  if (initial[field] !== f.has(field)) changes[field] = f.has(field)
                if (initial.iconSync && catalog.iconSync && initial.iconSync.enabled !== f.has('icons'))
                  changes.icons = f.has('icons')
                if (catalog.policyBlocked)
                  for (const field of ['auto', 'accounts', 'icons']) changes[field] = f.has(field)
                if (!Object.keys(changes).length) return setOpen(false)
                void send({
                  action: 'settings',
                  ...changes,
                  policyReview: initial.policyReview,
                  networkRevision: initial.networkRevision,
                })
              }}
            >
              <label>
                <input type="checkbox" name="auto" defaultChecked={initial.auto} disabled={catalog.offline} />
                {t('每日自动更新目录和评分', 'Update catalog and scores daily')}
              </label>
              <small>
                {t(
                  '从 OpenRouter 获取公开模型和评分。目录不可用时会尝试 GitHub 备用清单。',
                  'Fetch public listings and scores from OpenRouter. If the catalog is unavailable, use the backup list on GitHub.',
                )}
              </small>
              {catalog.iconSync && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      name="icons"
                      defaultChecked={initial.iconSync?.enabled}
                      disabled={catalog.offline}
                    />
                    {t('自动补全厂商图标', 'Fetch provider logos')}
                    <span className="icon-count">
                      {catalog.iconSync.localOnly
                        ? t('代理保护中，仅用本地图标', 'Using local logos while proxy protection is active')
                        : catalog.iconSync.active
                          ? t('获取中…', 'Loading…')
                          : catalog.iconSync.cached
                            ? t('已缓存 ' + catalog.iconSync.cached, catalog.iconSync.cached + ' cached')
                            : ''}
                    </span>
                  </label>
                  <small>
                    {t(
                      '新厂商优先从官网取图，缓存在本机，失败后自动重试。',
                      'Prefer logos from official websites. Save them locally and retry failed downloads automatically. ',
                    )}
                    {!catalog.iconSync.localOnly &&
                      catalog.iconSync.pending > 0 &&
                      !catalog.iconSync.active &&
                      t(
                        '待补全 ' + catalog.iconSync.pending + ' 家。',
                        catalog.iconSync.pending + ' pending. ',
                      )}
                    {catalog.iconSync.issue && systemText(catalog.iconSync.issue)}
                  </small>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  name="accounts"
                  defaultChecked={initial.accounts}
                  disabled={catalog.offline}
                />
                {t('自动查询账号模型', 'Discover account models')}
              </label>
              <small>
                {t(
                  '查询官方客户端和已在高级设置中开启自动刷新的 API。列表只保存在本机内存中，不发送测试任务。',
                  'Query official clients and APIs with auto-refresh enabled in Advanced settings. Lists stay in local memory. No test tasks are sent.',
                )}
              </small>
            </form>
            <div className="sync-key">
              <strong>{t('Artificial Analysis 官方评分', 'Official Artificial Analysis scores')}</strong>
              <small>
                {t(
                  '可选。使用自己的 Key 在本地获取更完整的智能指数。评分仅供个人或内部使用，不上传 GitHub。',
                  'Optionally, use your own key to access more Intelligence Index scores locally. Scores are for personal or internal use only and are never uploaded to GitHub.',
                )}
              </small>
              <a
                href="https://artificialanalysis.ai/data-api"
                target="_blank"
                rel="noreferrer"
                className="text"
              >
                {t('获取评分密钥', 'Get a ratings key')}
                <ArrowUpRight />
              </a>
              {catalog.keyType ? (
                <div className="line">
                  <span>
                    <ShieldCheck />{' '}
                    {catalog.keyType === 'env'
                      ? t('来自环境变量', 'From environment')
                      : t('本次会话已配置', 'Connected for this session')}
                  </span>
                  <button
                    className="text danger"
                    disabled={busy || catalog.offline}
                    onClick={() => void send({ action: 'clearKey' })}
                  >
                    {t('断开并清除', 'Disconnect and clear')}
                  </button>
                </div>
              ) : (
                <form autoComplete="off" className="line" onSubmit={saveKey}>
                  <input
                    type="password"
                    aria-label="Artificial Analysis API Key"
                    placeholder={t('粘贴个人 API Key', 'Paste your API key')}
                    autoComplete="off"
                    minLength={8}
                    maxLength={4096}
                    required
                    disabled={catalog.offline}
                  />
                  <button className="outline" disabled={busy || catalog.offline}>
                    <KeyRound />
                    {t('连接并同步', 'Connect and sync')}
                  </button>
                </form>
              )}
              <small>
                {t(
                  '界面填写的密钥仅保留至服务停止。无人值守可在启动前设置环境变量 CONCENTUS_AA_KEY。',
                  'Keys entered here are cleared when the server stops. For unattended sync, set CONCENTUS_AA_KEY before startup.',
                )}
              </small>
            </div>
            {errors.length > 0 && (
              <p className="error" role="alert">
                {errors.map((issue) => systemText(issue)).join(' ')}
              </p>
            )}
            <div className="actions">
              <button className="outline" disabled={pending} onClick={() => setOpen(false)}>
                {t('关闭', 'Close')}
              </button>
              <button form="sync-options" className="primary" disabled={busy || catalog.offline}>
                {t('保存设置', 'Save settings')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
