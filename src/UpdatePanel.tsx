import { updateReceipt } from './updateReceipt'
import { useExportScope } from './ExportScope'
import { useState } from 'react'
import type { Run } from './data'
import type { NumberedItem } from './pendingWork'
import { DraftRecovery } from './DraftRecovery'
import { Download, RefreshCw } from 'lucide-react'
import { downloadPercent, type UpdateControls } from './desktopUpdates'
import { language, locale, t } from './i18n'
import { Chorus } from './Chorus'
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
        '未能确认更新文件已清理。请关闭占用文件的程序后重试。',
        'Could not confirm removal of the update files. Close any apps using them and retry.',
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

type RestartChoice = {
  requested?: boolean
  decision?: 'saved' | 'discard'
  saving?: boolean
  error?: boolean
}
function RestartRow({
  item,
  current,
  state,
  change,
}: {
  item: NumberedItem
  current: boolean
  state: RestartChoice
  change: (choice: RestartChoice) => void
}) {
  const output = useExportScope(item.run)
  const label = item.label + ' #' + item.number
  async function save() {
    if (state.saving || item.disabled) return
    change({ saving: true })
    try {
      const report = await import('./executionReport')
      if (item.run) await report.exportRun(item.run, output.scope)
      else await report.exportDraftText(item.text?.() ?? '')
      // Download APIs cannot establish that the user actually saved the file.
      change({ requested: true })
    } catch {
      change({ error: true })
    }
  }
  return (
    <li aria-label={label}>
      <strong>{label}</strong>
      <DraftRecovery item={item} />
      <fieldset disabled={state.saving || item.disabled}>
        {item.run && <span onChangeCapture={() => change({})}>{output.control}</span>}
        {(item.run || item.text?.()?.trim()) && (
          <button
            className={current ? 'outline export-temporary' : 'outline restart-export'}
            disabled={output.blocked}
            onClick={() => void save()}
          >
            {state.requested
              ? t('再次导出', 'Export again')
              : item.run
                ? t('导出回答', 'Export answer')
                : t('导出文字', 'Export text')}
          </button>
        )}
        <select
          className="restart-choice"
          aria-label={t('重启前核对', 'Before restart') + ' · ' + label}
          value={state.decision ?? ''}
          onChange={(e) =>
            change({
              ...state,
              decision:
                e.target.value === 'saved' ? 'saved' : e.target.value === 'discard' ? 'discard' : undefined,
            })
          }
        >
          <option value="">
            {state.requested
              ? t('已请求导出，请核对文件', 'Export requested, check file')
              : t('待处理', 'Pending')}
          </option>
          <option value="saved">{t('已确认另存所需内容', 'I saved what I need')}</option>
          <option value="discard">{t('重启时放弃未保存内容', 'Discard unsaved work on restart')}</option>
        </select>
      </fieldset>
      {item.run && <small>{output.notice}</small>}
      {state.error && (
        <small role="alert" className="error">
          {t('未能导出，自动重启仍暂停。', 'Export failed. Automatic restart remains paused.')}
        </small>
      )}
    </li>
  )
}

export default function UpdatePanel(
  props: UpdateControls & {
    temporaryResult?: Run
    count: number
    workItems: NumberedItem[]
    openPending: () => void
  },
) {
  const [choices, setChoices] = useState<Record<number, RestartChoice>>({})
  const items = props.workItems.filter((item) => !item.stored)
  const saving = items.some((item) => choices[item.number]?.saving)
  const exported = items.filter((item) => choices[item.number]?.requested).length
  const remaining = items.filter((item) => !choices[item.number]?.decision).length
  const discard = items.filter((item) => choices[item.number]?.decision === 'discard')
  const { status, requesting, pending, busy, queued, clearing, cancel, update, retry, later, skip, close } =
    props
  if (!status) return null
  const { phase, current, release, error, retryAt, retryAttempt, maxRetries } = status
  const offline = status.offline || error === 'offline'
  const checking = requesting === 'check' || phase === 'checking'
  const verifying = phase === 'verifying'
  const installing = requesting === 'install' || phase === 'installing' || verifying
  const downloading = !clearing && (phase === 'downloading' || requesting === 'download')
  const failed = phase === 'error' && !checking && !offline && !downloading && !clearing
  const offer = release && !offline && !failed && !checking && !clearing
  const percent = downloadPercent(status)
  const retained = clearing || (failed && (error === 'discard' || error === 'check'))
  const saved =
    !!status.received && status.canInstall && (phase === 'available' || props.canRetryDownload || retained)
  const waiting = downloading && !status.reconnectMs && retryAt !== undefined
  const seconds = waiting ? Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)) : 0
  const notes = language() === 'en' ? release?.notesEn || release?.notes : release?.notes || release?.notesEn
  const title = clearing
    ? t('正在清理更新文件…', 'Removing update files…')
    : offline
      ? t('离线模式', 'Offline mode')
      : checking
        ? t('正在检查更新…', 'Checking for updates…')
        : failed
          ? t('更新失败', 'Update failed')
          : installing
            ? verifying
              ? t('正在核实安装状态', 'Verifying installation')
              : t('正在安装并重启…', 'Installing and restarting…')
            : downloading
              ? (waiting ? t('等待重试', 'Retry pending') : t('下载中', 'Downloading')) +
                ' · ' +
                percent +
                '%'
              : offer
                ? 'Concentus v' + release.version
                : t('已是最新版本', 'Up to date')
  const restart = props.unsaved
    ? t(
        '最新结果尚未保存。请重试保存，或先导出再明确放弃未保存的回答。',
        'Retry saving the latest result, or export it and then explicitly discard the unsaved answer.',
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
          : props.openDraft
            ? t(
                '有尚未提交的输入或文件选择。可先下载，自动重启已暂停。请返回核对并另存所需内容，重启会丢弃未保存的输入和临时内容。',
                'There are open drafts or file selections. You can download now. Automatic restart is paused. Save what you need first. Restart discards unsaved input and temporary content.',
              )
            : props.temporary
              ? t(
                  '临时内容只在当前窗口中。可先下载，之后由你决定是否重启。重启将丢弃所有临时回答和草稿。',
                  'Temporary content exists only in this window. Download now and choose when to restart. Restarting discards all temporary replies and drafts.',
                )
              : busy || error === 'busy'
                ? t(
                    '当前任务结束后，客户端会自动重启。',
                    'The app will restart after the current task finishes.',
                  )
                : t(
                    '更新完成后将自动重启，请先保存草稿。',
                    'The app will restart automatically. Save any drafts first.',
                  )

  return (
    <div className="update-panel">
      <div className="update-header">
        <Chorus />
        <div>
          <h3 role="status">{status.reconnectMs ? props.notice : title}</h3>
          {current && (
            <small>
              {t('当前版本 ', 'Current version ')}v{current}
              {release && retained && ' → v' + release.version}
              {release && (offer || saved) && ' · ' + size(release.size)}
              {phase === 'ready' &&
                !!status.received &&
                t(' · 已缓存 ', ' · Cached ') + size(status.received)}
            </small>
          )}
        </div>
      </div>
      {props.count > 0 && (
        <button type="button" className="outline open-pending" onClick={props.openPending}>
          {t('查看待处理内容', 'Review pending work')} · {props.count}
        </button>
      )}
      {status.lastUpdate && !checking && !downloading && <p>{updateReceipt(status.lastUpdate)}</p>}
      {props.canDiscard && (
        <section className="restart-review">
          <p role="status">
            {t('已请求导出', 'Export requested')} {exported}/{items.length} · {t('待核对', 'To review')}{' '}
            {remaining}
          </p>
          <p>
            {t(
              '请逐项核对。文字导出不含附件、文件选择或前文。重启会关闭当前窗口，不会清除本地已存草稿。',
              'Review each item. Text exports omit attachments, file selections and history. Restart closes this window and keeps previously saved local drafts.',
            )}
          </p>
          <ul>
            {items.map((item) => (
              <RestartRow
                key={item.number}
                item={item}
                current={!!item.run && item.run.id === props.temporaryResult?.id}
                state={choices[item.number] ?? {}}
                change={(next) => setChoices((old) => ({ ...old, [item.number]: next }))}
              />
            ))}
          </ul>
          {!!discard.length && (
            <p className="update-error">
              {t('将放弃未保存内容', 'Unsaved work to discard')} ·{' '}
              {discard.map((item) => '#' + item.number).join(', ')}
            </p>
          )}
        </section>
      )}
      {verifying && (
        <div>
          <p>
            {t(
              '安装程序长时间没有回报进度。请勿重复安装。可刷新状态，或在安装程序退出后重新打开和声核对版本。',
              'No recent progress. Do not run another installer. Refresh status or reopen Concentus once the installer exits to check the version.',
            )}
          </p>
          <button className="outline" disabled={!!requesting} onClick={props.refreshStatus}>
            {t('刷新安装状态', 'Refresh status')}
          </button>
        </div>
      )}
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
            <span>
              {retained
                ? t(`上次下载进度 ${percent}%`, `Last download progress: ${percent}%`)
                : t(`已下载 ${percent}%，可继续下载。`, `${percent}% downloaded. You can resume.`)}
            </span>
          )}
        </div>
      )}
      {status.reconnectMs ? (
        <p>
          {t(
            '暂时无法读取进度，正在自动重试。请勿重复操作。',
            'Progress is temporarily unavailable. Retrying automatically. Please do not repeat the operation.',
          )}
        </p>
      ) : clearing ? (
        <p>{t('清理完成后可重新下载。', 'You can download again once cleanup finishes.')}</p>
      ) : checking || installing ? (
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
                          '下载缓存满 7 天后会在下次检查或下载时清理。自动重启已暂停。',
                          'Cached downloads expire after 7 days and are cleaned up on the next check or download. Automatic restart is paused.',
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
          {status.reconnectMs ? (
            <button className="outline" onClick={close}>
              {t('转到后台', 'Continue in background')}
            </button>
          ) : failed ? (
            <>
              {(props.canRetryDownload || error === 'check') && saved && (
                <button className="left" disabled={!!requesting} onClick={cancel}>
                  {t('取消更新', 'Cancel update')}
                </button>
              )}
              <button className="outline" disabled={!!requesting} onClick={retry}>
                <RefreshCw />
                {error === 'discard'
                  ? t('重试清理', 'Retry cleanup')
                  : props.canRetryDownload
                    ? t('重试下载', 'Retry download')
                    : t('重试', 'Retry')}
              </button>
            </>
          ) : offer && status.canInstall ? (
            props.canDiscard ? (
              <>
                <button className="left clear-package" disabled={saving} onClick={cancel}>
                  {t('清除安装包', 'Remove download')}
                </button>
                <button className="outline" onClick={close}>
                  {t('稍后', 'Later')}
                </button>
                <button
                  className="danger discard-temporary"
                  disabled={saving || !!remaining || !items.length}
                  onClick={props.discardAndInstall}
                >
                  {remaining
                    ? t('逐项核对后重启', 'Review all items to restart')
                    : discard.length
                      ? t('确认放弃所选内容并重启', 'Discard selected work and restart')
                      : t('确认已保存，安装并重启', 'Saved, install and restart')}
                </button>
              </>
            ) : downloading || queued ? (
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
              {clearing ? t('转到后台', 'Continue in background') : t('完成', 'Done')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
