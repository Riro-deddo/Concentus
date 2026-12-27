import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  Clock3,
  Hand,
  Square,
  SlidersHorizontal,
  ChevronDown,
  CircleStop,
} from 'lucide-react'
import { api, type Run } from './data'
import { question } from '../shared/conversation.mjs'
import type { LiveTask } from './taskSessions'
import { t } from './i18n'
import { Modal } from './ui'
import './taskDesk.css'

export type TaskDeskProps = {
  selected?: string
  rows: LiveTask[]
  recent: Run[]
  open: (run: Run) => void
  stop: (id: string) => void
  clear: () => void
}
type Stats = {
  limit: number
  capacity: number
  running: number
  queued: number
  waiting: number
  total: number
}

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

export default function TaskDesk({ rows, recent, selected, open, stop, clear }: TaskDeskProps) {
  const [expanded, expand] = useState(true)
  const [dialog, show] = useState(false)
  const [stats, report] = useState<Stats>()
  const [saving, save] = useState(false)
  const [error, fail] = useState(false)
  const version = useRef(0)
  useEffect(() => {
    if (!dialog || saving) return
    const controller = new AbortController()
    const ticket = ++version.current
    let timer: number
    const poll = async () => {
      try {
        const data = await (await api('concurrency', undefined, controller.signal)).json()
        if (ticket === version.current) {
          report(data)
          fail(false)
        }
      } catch {
        if (ticket === version.current) fail(true)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2500)
    }
    void poll()
    return () => {
      ++version.current
      controller.abort()
      clearTimeout(timer)
    }
  }, [dialog, saving])
  async function change(limit: number) {
    ++version.current
    save(true)
    try {
      const data = await (await api('concurrency', { limit })).json()
      report(data)
      fail(false)
    } catch {
      fail(true)
    } finally {
      save(false)
    }
  }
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
    const label =
      labels[state] + (state === 'queued' && job?.schedule?.position ? ' · ' + job.schedule.position : '')
    return (
      <div className="desk-item" key={item.id} data-phase={state} data-selected={selected === item.id}>
        <button
          className="desk-open"
          type="button"
          aria-current={selected === item.id ? 'page' : undefined}
          title={title}
          onClick={() => open(item)}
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
  const hasItems = rows.length + recent.length > 0
  return (
    <section className="task-desk" aria-label={heading}>
      <div className="desk-head">
        <button
          className="nav-label"
          type="button"
          aria-expanded={hasItems ? expanded : undefined}
          onClick={() => (hasItems ? expand(!expanded) : show(true))}
        >
          {heading}
          {rows.length > 0 && <b>{rows.length}</b>}
          {hasItems && <ChevronDown />}
        </button>
        <button
          className="flow-more"
          onClick={() => show(true)}
          title={t('并发设置', 'Concurrency settings')}
          aria-label={t('并发设置', 'Concurrency settings')}
          aria-haspopup="dialog"
        >
          <SlidersHorizontal />
        </button>
      </div>
      {expanded && rows.map((job) => row(job.run, job))}
      {expanded && recent.map((item) => row(item))}
      {expanded && recent.length > 0 && (
        <button className="desk-clear" onClick={clear}>
          {t('收起已结束的任务', 'Hide finished tasks')}
        </button>
      )}
      {dialog &&
        createPortal(
          <Modal title={t('并发设置', 'Concurrency settings')} close={() => show(false)}>
            <div className="desk-settings">
              <label>
                {t('同时运行的任务数', 'Concurrent task limit')}
                <select
                  value={stats?.limit ?? 0}
                  disabled={saving || !stats}
                  onChange={(e) => void change(Number(e.target.value))}
                >
                  <option value={0}>{t('自动调节', 'Automatic')}</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {t(
                  '本地服务统一调度模型调用。超出上限时排队，调低上限不会打断已发出的请求。',
                  'Applies to model calls on this local service. Extra tasks queue up. Lowering the limit lets active calls finish.',
                )}
              </p>
              {stats && (
                <div className="desk-metrics" role="status">
                  {[
                    [t('当前上限', 'Capacity'), stats.capacity],
                    [labels.running, stats.running],
                    [labels.queued, stats.queued],
                    [labels.waiting, stats.waiting],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <b>{value}</b>
                      <small>{label}</small>
                    </div>
                  ))}
                </div>
              )}
              <p>
                {t(
                  '每个任务单独核算预算。排队期间请保持窗口打开，已发出的请求即使停止也可能计费。',
                  'Budgets apply per task. Keep this window open while queued. Stopping cannot undo charges for requests already sent.',
                )}
              </p>
              {error && (
                <p className="error" role="alert">
                  {t(
                    '无法同步并发设置，请检查本地服务。',
                    'Could not sync concurrency settings. Check the local service.',
                  )}
                </p>
              )}
            </div>
          </Modal>,
          document.querySelector('.shell') ?? document.body,
        )}
    </section>
  )
}
