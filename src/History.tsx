import { locale, systemText, t } from './i18n'
import { useRef, useState } from 'react'
import { Clock, Search, Trash2, X } from 'lucide-react'
import { question } from '../shared/conversation.mjs'
import { groupHistory, searchHistory } from '../shared/history-search.mjs'
import { display, modelName, runTitle, type Run } from './data'
import { completionLabel } from './completionLabel'
import './history.css'

export function History({
  runs,
  select,
  remove,
  create,
}: {
  runs: Run[]
  select: (r: Run) => void
  remove: (run?: Run) => void
  create: () => void
}) {
  const recentTime = new Intl.DateTimeFormat(locale(), { timeStyle: 'short' })
  const olderTime = new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' })
  const [query, setQuery] = useState('')
  const [onlyPending, setOnlyPending] = useState(false)
  const pending = runs.filter((r) => r.interrupted && !r.resumedBy)
  const field = useRef<HTMLInputElement>(null)
  const { matches, excerpts } = searchHistory(
    onlyPending && pending.length ? pending : runs,
    query,
    (run) => [
      runTitle(run),
      run.demo ? t('离线演练', 'Offline demo') : '',
      ...run.steps.map(modelName),
      ...run.steps.map(display),
    ],
  )
  function clearQuery() {
    setQuery('')
    field.current?.focus()
  }
  return (
    <div className="task-history">
      <div className="line">
        <h1>{t('搜索任务', 'Search tasks')}</h1>
        {runs.length > 0 && !query.trim() && !(onlyPending && pending.length) && (
          <button className="danger" onClick={() => remove()}>
            <Trash2 />
            {t('清空历史', 'Clear history')}
          </button>
        )}
      </div>
      {runs.length ? (
        <>
          <div className="history-search" role="search">
            <Search />
            <input
              ref={field}
              type="search"
              autoFocus
              autoComplete="off"
              placeholder={t('搜索任务、模型或回答', 'Search tasks, models or replies')}
              aria-label={t('搜索任务、模型或回答', 'Search tasks, models or replies')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="icon" aria-label={t('清除搜索', 'Clear search')} onClick={clearQuery}>
                <X />
              </button>
            )}
          </div>
          {pending.length > 0 && (
            <div className="checkpoint-filter">
              <button
                className="outline"
                aria-pressed={onlyPending}
                onClick={() => setOnlyPending(!onlyPending)}
              >
                {onlyPending ? t('查看全部任务', 'All tasks') : t('只看未完成', 'Unfinished only')} ·{' '}
                {pending.length}
              </button>
              {pending.length >= 16 && (
                <small>
                  {t(
                    '断点接近 20 条上限，请导出并清理不再需要的任务。',
                    'Approaching the 20-checkpoint limit. Export and remove old tasks.',
                  )}
                </small>
              )}
            </div>
          )}
          <small role="status">
            {query.trim()
              ? t('找到 ', 'Found ') +
                matches.length +
                t(' 条记录', matches.length === 1 ? ' task' : ' tasks')
              : t(
                  '仅存本机。最近记录与未完成断点各保留最多 20 条，受存储空间限制。',
                  'On this device only. Up to 20 recent tasks plus 20 open checkpoints, subject to available storage.',
                )}
          </small>
          {groupHistory(matches).map(({ label, runs: entries }) => (
            <section key={label}>
              <h2>{systemText(label)}</h2>
              {entries.map((r) => {
                const excerpt = excerpts.get(r)
                return (
                  <div className="history-row" key={r.id}>
                    <button className="history-item" onClick={() => select(r)}>
                      <b>{question(r)}</b>
                      {excerpt && (
                        <small className="history-excerpt">
                          {excerpt.before}
                          <mark>{excerpt.match}</mark>
                          {excerpt.after}
                        </small>
                      )}
                      <small>
                        {(label === '更早' ? olderTime : recentTime).format(r.time)} ·{' '}
                        {r.demo && t('离线演练 · ', 'Offline demo · ')}
                        {runTitle(r)} · {r.steps.map(modelName).join(' / ')}
                      </small>
                      <span>{completionLabel(r)}</span>
                    </button>
                    <button
                      className="icon"
                      aria-label={t('删除记录', 'Delete task')}
                      onClick={() => remove(r)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                )
              })}
            </section>
          ))}
          {!matches.length && (
            <div className="empty">
              <Search />
              <h3>{t('没有找到相关任务', 'No matching tasks')}</h3>
              <button
                className="text"
                onClick={() => {
                  setOnlyPending(false)
                  clearQuery()
                }}
              >
                {t('查看全部记录', 'Show all tasks')}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="empty">
          <Clock />
          <h3>{t('还没有执行记录', 'No tasks yet')}</h3>
          <button className="text" onClick={create}>
            {t('新建任务', 'New task')}
          </button>
        </div>
      )}
    </div>
  )
}
