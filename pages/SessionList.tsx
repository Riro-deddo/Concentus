import { useLayoutEffect, useRef, useState } from 'react'
import { Search, Trash2, X } from 'lucide-react'
import type { Job, Words } from './model'
import './sessionList.css'

type Props = {
  jobs: Job[]
  current?: Job
  words: Words
  open: (id: number) => void
  remove: (job: Job) => void
}

type Filter = 'waiting' | 'running'
function state(job: Job): Filter | Exclude<Job['status'], 'active'> {
  if (job.status !== 'active') return job.status
  return job.turns.some((turn) => turn.submit) ? 'waiting' : 'running'
}

export function SessionList({ jobs, current, words, open, remove }: Props) {
  const { t, name, mode } = words
  const [searching, showSearch] = useState(false)
  const [query, search] = useState('')
  const [filter, choose] = useState<Filter>()
  const panel = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const newest = jobs[0]?.id
  const previous = useRef(newest)
  const needle = query.trim().toLowerCase()
  const labels = {
    waiting: t('待回填', 'Needs input'),
    running: t('运行中', 'Running'),
    done: t('已完成', 'Done'),
    stopped: t('已停止', 'Stopped'),
    failed: t('失败', 'Failed'),
  }
  const counts = { waiting: 0, running: 0 }
  const results: { job: Job; status: keyof typeof labels; title: string }[] = []
  for (const job of jobs) {
    const status = state(job)
    if (status === 'waiting' || status === 'running') counts[status]++
    if (filter && status !== filter) continue
    const title = job.prompt.trim().slice(0, 65)
    if (
      needle &&
      !title.toLowerCase().includes(needle) &&
      !job.plan.ids.some((id) => name(id).toLowerCase().includes(needle))
    )
      continue
    results.push({ job, status, title })
  }

  function reset() {
    search('')
    choose(undefined)
    showSearch(false)
  }

  // New tasks are prepended. Keep a user's filters when an older task updates or is deleted.
  useLayoutEffect(() => {
    if (!newest || newest > (previous.current ?? 0)) {
      reset()
      if (panel.current) panel.current.scrollTop = 0
    }
    previous.current = newest
  }, [newest])

  const title = t('本页任务', 'This session')
  const searchLabel = t('搜索本页任务或模型', 'Search tasks or models')
  const collapse = t('关闭搜索', 'Close search')
  const filtered = !!(needle || filter)
  return (
    <section className="history session-list" ref={panel} aria-label={title}>
      <div className="session-tools">
        <h2>
          {title}
          {!!jobs.length && (
            <span className="session-count" aria-live="polite" aria-atomic="true">
              {filtered ? results.length + ' / ' : ''}
              {jobs.length}
            </span>
          )}
        </h2>
        {!!jobs.length && (
          <button
            className="session-find"
            ref={toggle}
            title={searching ? collapse : searchLabel}
            aria-label={searching ? collapse : searchLabel}
            aria-expanded={searching}
            onClick={() => {
              if (searching) search('')
              showSearch(!searching)
            }}
          >
            {searching ? <X /> : <Search />}
          </button>
        )}
      </div>
      {searching && (
        <div className="session-search">
          <input
            autoFocus
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder={searchLabel}
            aria-label={searchLabel}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.stopPropagation()
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              if (e.key === 'Escape') {
                e.preventDefault()
                if (query) search('')
                else {
                  showSearch(false)
                  toggle.current?.focus()
                }
              } else if (e.key === 'Enter' && results.length) {
                e.preventDefault()
                open(results[0].job.id)
              }
            }}
          />
        </div>
      )}
      {(filter || (jobs.length > 1 && counts.waiting + counts.running > 0)) && (
        <div className="session-filters" role="group" aria-label={t('按任务状态筛选', 'Filter by status')}>
          {(['waiting', 'running'] as const).map((value) => (
            <button
              key={value}
              data-filter={value}
              aria-pressed={filter === value}
              disabled={!counts[value] && filter !== value}
              onClick={() => choose(filter === value ? undefined : value)}
            >
              {labels[value]} <span>{counts[value]}</span>
            </button>
          ))}
        </div>
      )}
      {!jobs.length ? (
        <p>{t('开始后可在这里切换任务。', 'Started tasks will appear here.')}</p>
      ) : !results.length ? (
        <p>{t('没有符合条件的任务。', 'No matching tasks.')}</p>
      ) : null}
      {filtered && (
        <button
          className="session-reset"
          onClick={() => {
            reset()
            toggle.current?.focus()
          }}
        >
          <X />
          {t('清空筛选', 'Clear filters')}
        </button>
      )}
      {results.map(({ job, status, title }) => (
        <div className="entry" key={job.id} aria-current={current?.id === job.id ? 'page' : undefined}>
          <button onClick={() => open(job.id)} title={title}>
            <b>{title}</b>
            <small>
              {mode[job.mode]} · {labels[status]}
            </small>
          </button>
          <button
            className="icon danger"
            title={t('删除任务', 'Delete task')}
            aria-label={t('删除任务', 'Delete task') + ' ' + job.id}
            onClick={() => remove(job)}
          >
            <Trash2 />
          </button>
        </div>
      ))}
    </section>
  )
}
