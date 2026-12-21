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
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const busy = pending || catalog.syncing
  async function send(body: { action: string; [k: string]: unknown }) {
    if (busy) return
    setPending(true)
    setError('')
    try {
      const data: Catalog = await (await api('catalog', body)).json()
      change(data)
      if (body.action === 'settings') {
        setOpen(false)
        notify('同步设置已保存。')
      } else if (body.action === 'clearKey') {
        if (data.issues.length) setError(data.issues.join(' '))
        notify('已断开本次会话的官方评分连接。')
      } else if (!data.issues.length) {
        setOpen(false)
        notify('模型库和智能榜已更新。')
      } else setError(data.issues.join(' '))
      if (body.action !== 'clearKey') refresh()
    } catch (e) {
      const message = (e as Error).message
      if (open) setError(message)
      else notify(message)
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
            setError('')
            setOpen(true)
          }}
        >
          <Settings2 />
          同步设置
        </button>
        <button
          className="outline"
          disabled={busy || catalog.offline}
          onClick={() => void send({ action: 'refresh' })}
        >
          <RefreshCw className={busy ? 'spin' : ''} />
          {busy ? '同步中…' : '立即更新'}
        </button>
      </div>
      {open && (
        <Modal
          title="模型同步设置"
          close={() => {
            if (!pending) setOpen(false)
          }}
        >
          <div className="sync-modal">
            <p>
              目录和评分每天更新。更新失败时保留缓存，约一小时后重试。
              {catalog.offline && '已通过启动环境禁用目录联网。'}
            </p>
            <div className="sync-info">
              <div>
                目录更新 <b>{shortDate(catalog.directoryAt)}</b>
              </div>
              <div>
                评分更新 <b>{shortDate(catalog.ratingsAt)}</b>
              </div>
              <div>
                下次检查 <b>{catalog.nextAt ? shortDate(catalog.nextAt) : '已关闭'}</b>
              </div>
              <div>
                上次变化{' '}
                <b>
                  {catalog.changes
                    ? '新增 ' +
                      catalog.changes.added +
                      ' · 移除 ' +
                      catalog.changes.removed +
                      ' · 调价 ' +
                      catalog.changes.prices
                    : '暂无记录'}
                </b>
              </div>
            </div>
            <form
              id="sync-options"
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                void send({
                  action: 'settings',
                  auto: f.has('auto'),
                  accounts: f.has('accounts'),
                  ...(catalog.iconSync && { icons: f.has('icons') }),
                })
              }}
            >
              <label>
                <input type="checkbox" name="auto" defaultChecked={catalog.auto} disabled={catalog.offline} />
                每日自动更新目录和评分
              </label>
              <small>从 OpenRouter 获取公开模型和评分。目录不可用时会尝试 GitHub 备用清单。</small>
              {catalog.iconSync && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      name="icons"
                      defaultChecked={catalog.iconSync.enabled}
                      disabled={catalog.offline}
                    />
                    自动补全厂商图标
                    <span className="icon-count">
                      {catalog.iconSync.active
                        ? '获取中…'
                        : catalog.iconSync.cached
                          ? '已缓存 ' + catalog.iconSync.cached
                          : ''}
                    </span>
                  </label>
                  <small>
                    新厂商优先从官网取图，缓存在本机，失败后自动重试。
                    {catalog.iconSync.pending > 0 &&
                      !catalog.iconSync.active &&
                      '待补全 ' + catalog.iconSync.pending + ' 家。'}
                    {catalog.iconSync.issue}
                  </small>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  name="accounts"
                  defaultChecked={catalog.accounts}
                  disabled={catalog.offline}
                />
                自动查询账号模型
              </label>
              <small>通过官方客户端或已连接的 API 查询模型列表。只在本机内存保留结果，不发送测试任务。</small>
            </form>
            <div className="sync-key">
              <strong>Artificial Analysis 官方评分</strong>
              <small>
                可选。使用自己的 Key 在本地获取更完整的智能指数。评分仅供个人或内部使用，不上传 GitHub。
              </small>
              <a
                href="https://artificialanalysis.ai/data-api"
                target="_blank"
                rel="noreferrer"
                className="text"
              >
                获取评分密钥
                <ArrowUpRight />
              </a>
              {catalog.keyType ? (
                <div className="line">
                  <span>
                    <ShieldCheck /> {catalog.keyType === 'env' ? '来自环境变量' : '本次会话已配置'}
                  </span>
                  <button
                    className="text danger"
                    disabled={busy || catalog.offline}
                    onClick={() => void send({ action: 'clearKey' })}
                  >
                    断开并清除
                  </button>
                </div>
              ) : (
                <form autoComplete="off" className="line" onSubmit={saveKey}>
                  <input
                    type="password"
                    aria-label="Artificial Analysis API Key"
                    placeholder="粘贴个人 API Key"
                    autoComplete="off"
                    minLength={8}
                    maxLength={4096}
                    required
                    disabled={catalog.offline}
                  />
                  <button className="outline" disabled={busy || catalog.offline}>
                    <KeyRound />
                    连接并同步
                  </button>
                </form>
              )}
              <small>界面填写的密钥仅保留至服务停止。无人值守可在启动前设置环境变量 CONCENTUS_AA_KEY。</small>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button className="outline" disabled={pending} onClick={() => setOpen(false)}>
                关闭
              </button>
              <button form="sync-options" className="primary" disabled={busy || catalog.offline}>
                保存设置
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
