import { createPortal } from 'react-dom'
import { useState } from 'react'
import { Check, CircleAlert, Clock3, Hand, Square, CircleStop, Layers } from 'lucide-react'
import { cloud, isWeb, runRows, web, type Run } from './data'
import { question } from '../shared/conversation.mjs'
import type { LiveTask } from './taskSessions'
import type { TaskDeskProps } from './TaskDesk'
import { t } from './i18n'
import { Modal } from './ui'

function phase(item: Run, job?: LiveTask) {
  if (job) {
    if (job.stopping) return 'stopping'
    if (job.pending.size || job.schedule?.state === 'waiting') return 'waiting'
    if (job.schedule?.state === 'queued') return 'queued'
    return 'running'
  }
  if (item.results.some((r) => r.status === 'error')) return 'failed'
  if (item.interrupted || item.results.some((r) => r.status === 'stopped')) return 'stopped'
  return 'done'
}

export default function TaskList({ rows, recent, selected, open, stop, compact }: TaskDeskProps) {
  const [switching, switchTasks] = useState(false)
  const labels = {
    running: t('运行中', 'Running'),
    queued: t('排队中', 'Queued'),
    waiting: t('待操作', 'Needs input'),
    stopping: t('停止中', 'Stopping'),
    stopped: t('已停止', 'Stopped'),
    failed: t('失败', 'Failed'),
    done: t('已完成', 'Completed'),
  }
  const icons = {
    queued: Clock3,
    waiting: Hand,
    stopping: CircleStop,
    stopped: CircleStop,
    failed: CircleAlert,
    done: Check,
  }
  function row(item: Run, job?: LiveTask) {
    const state = phase(item, job)
    const Icon = state === 'running' ? undefined : icons[state]
    const title = job?.temporary
      ? t('临时任务', 'Temporary task') + ' · ' + item.id.slice(0, 4)
      : question(item).trim().slice(0, 96)
    // In teams, pending indices include the opening, every discussion round and review.
    const steps = state === 'waiting' && job && !job.temporary ? runRows(item) : undefined
    const pendingSites =
      steps && job
        ? [...job.pending.keys()].flatMap((i) => {
            const site = steps[i]?.provider
            return site && isWeb(site) && site !== 'museManual' ? [cloud[web[site].api].name] : []
          })
        : []
    const label =
      (pendingSites.length
        ? (compact ? '' : t('待回填 · ', 'Reply · ')) + pendingSites.join(' / ')
        : labels[state]) +
      (state === 'queued' && job?.schedule?.position ? ' · ' + job.schedule.position : '')
    return (
      <div className="desk-item" key={item.id} data-phase={state} data-selected={selected === item.id}>
        <button
          className="desk-open"
          type="button"
          aria-current={selected === item.id ? 'page' : undefined}
          title={title}
          onClick={() => {
            switchTasks(false)
            open(item)
          }}
        >
          {Icon ? <Icon aria-hidden /> : <i className="spinner" aria-hidden />}
          <span>{title}</span>
          <small>{label}</small>
        </button>
        {job && !job.stopping && (
          <button
            type="button"
            className="desk-stop"
            aria-label={
              (state === 'queued' ? t('取消排队 ', 'Cancel queued task ') : t('停止任务 ', 'Stop task ')) +
              title
            }
            title={state === 'queued' ? t('取消排队', 'Cancel queued task') : t('停止任务', 'Stop task')}
            onClick={() => stop(item.id)}
          >
            <Square aria-hidden />
          </button>
        )}
      </div>
    )
  }
  const heading = t('任务工作台', 'Task desk')

  if (compact) {
    const needsInput = (job: LiveTask) => phase(job.run, job) === 'waiting'
    const waiting = rows.filter(needsInput)
    const rest = rows.filter((job) => !needsInput(job))
    const label = waiting.length
      ? t('待操作', 'Needs input')
      : rows.length
        ? t('进行中', 'Active')
        : t('最近任务', 'Recent tasks')
    const count = waiting.length || rows.length || recent.length
    return (
      <>
        <button
          type="button"
          className="task-switch"
          aria-haspopup="dialog"
          aria-label={heading + ' · ' + label + ' ' + count}
          data-pending={!!waiting.length}
          title={label + ' ' + count}
          onClick={() => switchTasks(true)}
        >
          {waiting.length ? <Hand aria-hidden /> : <Layers aria-hidden />}
          <span>{label}</span>
          {count}
        </button>
        {switching &&
          createPortal(
            <Modal title={heading} close={() => switchTasks(false)}>
              <div className="desk-switch-list">
                {!!waiting.length && <h3>{labels.waiting}</h3>}
                {waiting.map((job) => row(job.run, job))}
                {!!rest.length && <h3>{t('进行中', 'Active')}</h3>}
                {rest.map((job) => row(job.run, job))}
                {!!recent.length && <h3>{t('最近结束', 'Recently finished')}</h3>}
                {recent.map((item) => row(item))}
              </div>
            </Modal>,
            document.querySelector('.shell') ?? document.body,
          )}
      </>
    )
  }
  return (
    <>
      {rows.map((job) => row(job.run, job))}
      {recent.map((item) => row(item))}
    </>
  )
}
