import { useMemo, useState } from 'react'
import { BookmarkPlus, ChevronDown, Trash2, X } from 'lucide-react'
import { locale, systemText, t } from './i18n'
import { display, modelName, sources, type Run } from './data'
import type { ShellProps } from './ui'
import type { SavedFlow } from '../shared/saved-flows.mjs'
import { question } from '../shared/conversation.mjs'
import { recentCombinations } from '../shared/recent-combinations.mjs'
import { conversationRows, groupHistory } from '../shared/history-search.mjs'

function RecentRow({
  flow,
  load,
  save,
  remove,
}: {
  flow: SavedFlow
  load: () => void
  save: () => void
  remove: () => void
}) {
  const steps = flow.steps.map((step) => ({ ...step, instruction: '' }))
  const names = steps.map(modelName)
  const separator = flow.mode === 'relay' ? ' → ' : ' + '
  const title = names.map((m) => m.replaceAll(' ', '\u00a0')).join(separator)
  const roles =
    flow.lead !== undefined && flow.reviewer !== undefined
      ? t('主模型 ', 'Lead ') + names[flow.lead] + t('，检验 ', ', reviewer ') + names[flow.reviewer]
      : ''
  const detail = flow.tokenLimit
    ? t('每棒 ', 'Per step · ') + flow.tokenLimit.toLocaleString(locale()) + t(' Token', ' tokens')
    : flow.lead === undefined
      ? t('独立回答', 'Independent answers')
      : flow.reviewer === flow.lead
        ? names[flow.lead] + t(' 主导并检验', ' leads and reviews')
        : names[flow.reviewer!] + t(' 检验', ' reviews')
  const name = systemText(flow.name)
  const mode = flow.blind
    ? t('匿名互评', 'Blind review')
    : flow.rounds
      ? name + ' · ' + flow.rounds + t(' 轮', flow.rounds === 1 ? ' round' : ' rounds')
      : name
  const summary = flow.auto
    ? t('自动 · 按任务选用候选模型', 'Auto · Selected by task')
    : flow.live
      ? t('实时 · ', 'Live · ') +
        steps.length +
        t(' 个模型 · 预算 ', ' models · ') +
        (flow.callBudget ? flow.callBudget + t(' 次', ' calls') : t('自动', 'Auto'))
      : mode + ' · ' + detail
  const hint = [
    flow.live
      ? summary + t(' · 每人最多回应 ', ' · Reply limit per model · ') + flow.rounds + t(' 次', '')
      : mode,
    roles || detail,
    steps.map(display).join(separator),
  ].join(' · ')
  return (
    <div className="combo-recent">
      <button title={hint} aria-label={t('使用最近组合 ', 'Load recent setup ') + hint} onClick={load}>
        <span>{title}</span>
        <small className={flow.live ? 'recent-live' : undefined}>{summary}</small>
      </button>
      <button
        className="flow-more"
        title={t('加入常用组合', 'Save as preset')}
        aria-label={t('加入常用组合 ', 'Save as preset ') + hint}
        onClick={save}
      >
        <BookmarkPlus />
      </button>
      <button
        className="flow-more side-remove"
        title={t('从最近移除', 'Remove from recent')}
        aria-label={t('从最近移除 ', 'Remove from recent ') + hint}
        onClick={remove}
      >
        <X />
      </button>
    </div>
  )
}

function HistoryShortcut({ turns, p }: { turns: Run[]; p: ShellProps }) {
  const [open, setOpen] = useState(false)
  const row = (r: Run) => (
    <div
      key={r.id}
      className={'history-entry' + (p.view === 'results' && r.id === p.currentId ? ' active' : '')}
    >
      <button onClick={() => p.openRun(r)} title={question(r).slice(0, 120)}>
        {r.interrupted && !r.resumedBy && (
          <span className="interrupted-mark" aria-label={t('未完成', 'Interrupted')} />
        )}
        <span>{question(r).slice(0, 120)}</span>
      </button>
      <button
        className="flow-more side-remove"
        title={t('删除记录', 'Delete task')}
        aria-label={t('删除历史记录 ', 'Delete task ') + question(r).slice(0, 40)}
        onClick={() => p.removeRun(r)}
      >
        <Trash2 />
      </button>
    </div>
  )
  if (turns.length === 1) return row(turns[0])
  const title = question(turns[0]).slice(0, 120)
  const label = t(
    '查看对话记录，共 ' + turns.length + ' 轮',
    'Conversation history, ' + turns.length + ' turns',
  )
  const current = p.view === 'results' && turns.some((r) => r.id === p.currentId)
  return (
    <div className="history-thread">
      <div className={'history-entry' + (current && !open ? ' active' : '')}>
        <button onClick={() => p.openRun(turns[turns.length - 1])} title={title}>
          <span>{title}</span>
        </button>
        <button
          type="button"
          className="expand-turns"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={label}
          title={label}
        >
          {turns.length}
          <ChevronDown />
        </button>
      </div>
      {open && <div className="history-turns">{turns.map(row)}</div>}
    </div>
  )
}

export default function SidebarHistory({
  p,
  setHideFlows,
}: {
  p: ShellProps
  setHideFlows: (v: boolean) => void
}) {
  const [hideRecent, setHideRecent] = useState(false)
  const recent = useMemo(() => recentCombinations(p.history, sources), [p.history])
  const [hideHistory, setHideHistory] = useState(false)
  const threads = useMemo(() => conversationRows(p.history), [p.history])
  const groups = groupHistory(Array.from(threads.keys()))
  return (
    <>
      {recent.length > 0 && (
        <nav aria-label={t('最近', 'Recent')}>
          <div className="combo-heading">
            <button
              className="nav-label"
              aria-expanded={!hideRecent}
              onClick={() => setHideRecent(!hideRecent)}
            >
              {t('最近', 'Recent')} <ChevronDown />
            </button>
            <button
              className="side-clear side-remove"
              aria-label={t('清空最近组合', 'Clear recent setups')}
              title={t('清空最近组合', 'Clear recent setups')}
              onClick={() => p.removeRecent()}
            >
              {t('清空', 'Clear')}
            </button>
          </div>
          {!hideRecent &&
            recent.map((flow) => (
              <RecentRow
                key={flow.id}
                flow={flow}
                load={() => p.loadFlow(flow)}
                remove={() => p.removeRecent(flow)}
                save={() => {
                  setHideFlows(false)
                  p.addFlow(flow)
                }}
              />
            ))}
        </nav>
      )}
      {groups.length > 0 && (
        <nav aria-label={t('历史记录', 'History')}>
          <div className="combo-heading">
            <button
              className="nav-label"
              aria-expanded={!hideHistory}
              onClick={() => setHideHistory(!hideHistory)}
            >
              {t('历史记录', 'History')} <ChevronDown />
            </button>
            <button
              className="side-clear side-remove"
              aria-label={t('清空历史记录', 'Clear history')}
              title={t('清空历史记录', 'Clear history')}
              onClick={() => p.removeRun()}
            >
              {t('清空', 'Clear')}
            </button>
          </div>
          {!hideHistory &&
            groups.map(({ label, runs }) => (
              <div key={label} className="recent-group">
                <small>{systemText(label)}</small>
                {runs.map((r) => {
                  const turns = threads.get(r)!
                  return <HistoryShortcut key={turns[0].id} turns={turns} p={p} />
                })}
              </div>
            ))}
        </nav>
      )}
    </>
  )
}
