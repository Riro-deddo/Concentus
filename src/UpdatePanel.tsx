import { Download, RefreshCw } from 'lucide-react'
import { downloadPercent, type UpdateControls } from './desktopUpdates'
import { language, locale, t } from './i18n'
import './update.css'

function size(bytes: number) {
  const mb = bytes / 1_000_000
  return mb.toLocaleString(locale(), { maximumFractionDigits: 1 }) + ' MB'
}

function failure(reason?: string) {
  switch (reason) {
    case 'verify':
      return t('更新包未通过验证，已停止安装。', 'The update could not be verified. Installation stopped.')
    case 'download':
      return t(
        '下载未完成。请检查网络连接后重试。',
        'Download interrupted. Check your connection and try again.',
      )
    case 'discard':
      return t(
        '未能确认取消结果，请重新检查更新。',
        'Unable to confirm cancellation. Check for updates again.',
      )
    case 'install':
      return t(
        '无法安装更新。请检查安装目录的写入权限。',
        'Unable to install the update. Check access to the installation folder.',
      )
    default:
      return t(
        '未能检查更新。请检查网络连接后重试。',
        'Unable to check for updates. Check your connection and try again.',
      )
  }
}

export default function UpdatePanel(props: UpdateControls) {
  const { status, requesting, pending, busy, queued, cancel, update, retry, later, skip, close } = props
  if (!status) return null
  const { phase, current, release, error, retryAt, retryAttempt, maxRetries } = status
  const offline = status.offline || error === 'offline'
  const checking = requesting === 'check' || phase === 'checking'
  const installing = requesting === 'install' || phase === 'installing'
  const downloading = phase === 'downloading' || requesting === 'download'
  const failed = phase === 'error' && !checking && !offline && !downloading
  const offer = release && !offline && !failed && !checking
  const percent = downloadPercent(status)
  const saved = !!status.received && status.canInstall && (phase === 'available' || props.canRetryDownload)
  const waiting = phase === 'downloading' && retryAt !== undefined
  const seconds = waiting ? Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)) : 0
  const notes = language() === 'en' ? release?.notesEn || release?.notes : release?.notes || release?.notesEn
  const title = offline
    ? t('离线模式', 'Offline mode')
    : checking
      ? t('正在检查更新…', 'Checking for updates…')
      : failed
        ? t('更新失败', 'Update failed')
        : installing
          ? t('正在安装并重启…', 'Installing and restarting…')
          : downloading
            ? (waiting ? t('等待重试', 'Retry pending') : t('下载中', 'Downloading')) + ' · ' + percent + '%'
            : offer
              ? 'Concentus v' + release.version
              : t('已是最新版本', 'Up to date')
  const restart = props.unsaved
    ? t(
        '最新结果尚未保存。请先保存或导出，再手动安装。',
        'Your latest result is unsaved. Save or export it before installing manually.',
      )
    : props.browserOpen
      ? t(
          '内置浏览器已展开。请先保存网页内容，收起浏览器后再手动安装。重启会关闭标签页。',
          'Save any work in the side browser, hide it, then install manually. Restarting closes its tabs.',
        )
      : props.loginPending
        ? t(
            '登录期间可以下载更新。请完成或取消登录，再手动安装。',
            'The download can continue. Finish or cancel sign-in before installing manually.',
          )
        : pending
          ? t(
              '请先在工作区暂存、应用或放弃修改，再手动安装。下载可继续。',
              'Save, apply or discard the pending review before installing manually. The download can continue.',
            )
          : busy || error === 'busy'
            ? t('当前任务结束后，客户端会自动重启。', 'The app will restart after the current task finishes.')
            : t(
                '更新完成后将自动重启，请先保存草稿。',
                'The app will restart automatically. Save any drafts first.',
              )

  return (
    <div className="update-panel">
      <div className="update-header">
        <img src="/mark.svg" alt="" />
        <div>
          <h3 role="status">{title}</h3>
          {current && (
            <small>
              {t('当前版本 ', 'Current version ')}v{current}
              {release && (offer || (failed && saved)) && ' · ' + size(release.size)}
            </small>
          )}
        </div>
      </div>
      {!checking && !installing && !offline && (downloading || saved) && (
        <div className="update-progress">
          <progress value={percent} max={100} aria-label={t('下载进度', 'Download progress')} />
          {waiting && (
            <span>
              {seconds
                ? t(`${seconds} 秒后自动重试`, `Retrying in ${seconds}s`)
                : t('正在重试…', 'Retrying…')}
              {retryAttempt && maxRetries && ` · ${retryAttempt}/${maxRetries}`}
            </span>
          )}
          {!downloading && saved && (
            <span>{t(`已下载 ${percent}%，可继续下载。`, `${percent}% downloaded. You can resume.`)}</span>
          )}
        </div>
      )}
      {checking || installing ? (
        <progress aria-label={title} />
      ) : offline ? (
        <p>{t('离线模式下不检查更新。', 'Update checks are disabled in offline mode.')}</p>
      ) : failed ? (
        <p className="update-error" role="alert">
          {failure(error)}
        </p>
      ) : offer ? (
        <>
          {!downloading && notes && (
            <div
              className="update-notes"
              tabIndex={0}
              role="region"
              aria-label={t('更新内容', 'Release notes')}
            >
              {notes}
            </div>
          )}
          <p>
            {!status.canInstall
              ? t(
                  '请先将 Concentus 移至「应用程序」文件夹，再从那里打开并更新。',
                  'Move Concentus to Applications and open it there to install updates.',
                )
              : props.blocked
                ? restart
                : error === 'review'
                  ? t(
                      '有工作区修改待确认。请先在原窗口处理，再手动安装。',
                      'A workspace review is pending. Resolve it in the original window, then install manually.',
                    )
                  : error === 'login'
                    ? t(
                        '登录期间已暂停重启。完成登录后，请手动安装。',
                        'Restart paused for sign-in. Install manually once sign-in finishes.',
                      )
                    : phase === 'ready' && !queued
                      ? t(
                          '安装包最多保留 7 天。自动重启已暂停，准备好后可手动安装。',
                          'The download is kept for up to 7 days. Automatic restart is paused. Install when ready.',
                        )
                      : downloading && !queued
                        ? t('下载完成后可手动安装。', 'Install manually when the download finishes.')
                        : restart}
          </p>
        </>
      ) : (
        <p>
          {t(
            '客户端会在启动时及每隔 6 小时自动检查更新。',
            'Concentus checks for updates on startup and every 6 hours.',
          )}
        </p>
      )}
      {!checking && !installing && !offline && (
        <div className="update-meta">
          {status.checkedAt && (
            <div>
              {t('上次成功检查', 'Last successful check')}{' '}
              {new Date(status.checkedAt).toLocaleString(locale(), {
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </div>
          )}
          {failed && error === 'check' && (
            <div>{t('恢复联网时或 5 分钟后自动重试。', 'Retrying when back online or in 5 minutes.')}</div>
          )}
        </div>
      )}
      {!installing && (
        <div className="actions">
          {failed ? (
            <>
              {props.canRetryDownload && saved && (
                <button className="left" disabled={!!requesting} onClick={cancel}>
                  {t('取消更新', 'Cancel update')}
                </button>
              )}
              <button className="outline" disabled={!!requesting} onClick={retry}>
                <RefreshCw />
                {props.canRetryDownload ? t('重试下载', 'Retry download') : t('重试', 'Retry')}
              </button>
            </>
          ) : offer && status.canInstall ? (
            downloading || queued ? (
              <>
                <button className="left" disabled={!!requesting} onClick={cancel}>
                  {t('取消更新', 'Cancel update')}
                </button>
                <button className="outline" onClick={close}>
                  {t('转到后台', 'Continue in background')}
                </button>
              </>
            ) : (
              <>
                <button
                  className="left"
                  onClick={phase === 'available' ? skip : cancel}
                  disabled={!!requesting}
                >
                  {phase === 'available' ? t('跳过此版本', 'Skip version') : t('取消更新', 'Cancel update')}
                </button>
                <button className="outline" onClick={phase === 'available' ? later : close}>
                  {phase === 'available' ? t('稍后提醒', 'Remind me later') : t('稍后安装', 'Install later')}
                </button>
                <button
                  className="primary"
                  onClick={update}
                  disabled={!!requesting || (phase === 'ready' && props.blocked)}
                >
                  {phase === 'ready' ? (
                    t('安装并重启', 'Install and restart')
                  ) : (
                    <>
                      <Download />
                      {saved ? t('继续更新', 'Resume update') : t('立即更新', 'Update now')}
                    </>
                  )}
                </button>
              </>
            )
          ) : (
            <button className="outline" onClick={close}>
              {t('完成', 'Done')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
