import { useEffect, useMemo, useState } from 'react'
import { BookMarked, ClipboardPaste, ArrowUpRight } from 'lucide-react'
import { workspaceChoices } from '../shared/workspace-models.mjs'
import { verifiedTrace } from '../shared/review-trace.mjs'
import { excerpt } from '../shared/discussion-context.mjs'
import { finalAnswer } from '../shared/conversation.mjs'
import {
  display,
  exportStage,
  runRows,
  stateNames,
  type Client,
  type Mode,
  type Run,
  type Step,
} from './data'
import { t, systemText } from './i18n'
import { currentMode, executionModes } from './ModeSelect'
import { Modal } from './ui'
import { memberKey, nameOf, type BoardState } from './boardState'
import type { BoardTools } from './Board'
import { onDemand } from './onDemand'
import './workspace.css'
import './taskBoard.css'

const Board = onDemand(() => import('./Board').then((m) => m.Board))

type Props = {
  taskId: string
  mode: Mode
  compare?: boolean
  auto?: boolean
  demo?: boolean
  clients: Client[]
  run?: Run
  suggested?: Step[]
  quoteUnavailable?: string
  busy: boolean
  draft: string
  onBusy: (busy: boolean) => void
  onUse: (text: string) => void
  onDecision?: (text: string) => void
  close: () => void
}

type Source = { key: string; label: string; body: string; status?: string }

// Use actual task records. Nothing here goes to the board API or the
// participants until the user chooses excerpts, edits and posts a message.
function timeline(run: Run): Source[] {
  const steps = runRows(run)
  const last = run.results.length - 1
  const order = (i: number) => (!i ? 0 : i === last ? Infinity : (run.results[i].sequence ?? steps.length))
  const rows = run.results.flatMap((result, i) => {
    if (!steps[i]) return []
    if (
      run.team?.live &&
      i > run.steps.length &&
      i < last &&
      !result.attempted &&
      !result.carried &&
      ['skipped', 'stopped', 'waiting'].includes(result.status)
    )
      return []
    return [i]
  })
  if (run.team?.live) rows.sort((a, b) => order(a) - order(b))
  return rows.map((i) => {
    const result = run.results[i]
    const handoff = run.mode === 'relay' && result.handover
    const actor = run.team?.blind || (run.team?.auto && !i) ? '' : ' · ' + display(steps[i])
    const label = exportStage(run, i) + actor + (handoff ? t(' · 交接', ' · Handoff') : '')
    const body = handoff
      ? t('已完成\n', 'Progress\n') + handoff.progress + t('\n待继续\n', '\nNext\n') + handoff.next
      : result.status === 'done'
        ? result.output || result.assignment || result.tasks?.join('\n') || ''
        : ''
    return {
      key: 'result-' + i,
      label,
      body,
      status: result.error ? systemText(result.error) : stateNames[result.status],
    }
  })
}

function findings(board: BoardState, run?: Run): Source[] {
  const final = run?.results.at(-1)
  const review =
    run?.team && final?.final && final.status === 'done'
      ? verifiedTrace(final.trace, run.results, false, run.team.independent, run)
      : []
  const labels = {
    adopt: t('检验采纳', 'Adopted'),
    dispute: t('存在分歧', 'Disputed'),
    open: t('待核实', 'Open question'),
  }
  const items = review.map((entry, i) => ({
    key: 'review-' + i,
    label: labels[entry.kind] + ' · ' + exportStage(run!, entry.index),
    body: entry.reason + '\n“' + entry.quote + '”',
  }))

  // Only public messages may enter the local digest. Surface explicit
  // evidence and verbatim clues, never infer consensus from silence.
  const notes = board.messages.flatMap((m) => {
    if (m.to !== '*') return []
    const clue = m.text.replace(
      /(?:没有|并无|无|不存在)(?:明显|任何)?(?:分歧|异议|反对)|\bno (?:dispute|objection|disagreement)s?\b/gi,
      '',
    )
    const kind = m.pinned
      ? t('置顶', 'Pinned')
      : /不同意|有异议|存疑|分歧|反对|不建议|\b(disagree|dispute|objection|oppose)\b/i.test(clue)
        ? t('异议线索', 'Possible dispute')
        : /[?？]/.test(m.text)
          ? t('问题', 'Question')
          : /同意|赞成|一致认为|达成共识|\b(agree|support|consensus)\b/i.test(m.text)
            ? t('认同线索', 'Possible agreement')
            : undefined
    return kind
      ? [
          {
            key: 'note-' + m.id + '-' + m.at,
            label: kind + ' · #' + m.id + ' · ' + nameOf(m.from),
            body: m.text,
          },
        ]
      : []
  })
  return [...items, ...notes.slice(-24)]
}

function compose(items: Source[]) {
  if (!items.length) return ''
  // Bound the full string (including non-BMP text and labels), and show
  // the exact candidate text before copying into any other surface.
  const limit = Math.floor(3900 / items.length)
  return items
    .map(({ label, body }) => {
      const title = excerpt(label, Math.min(140, Math.floor(limit / 3)), t)
      return title + '\n' + excerpt(body, limit - title.length - 1, t)
    })
    .join('\n\n')
}

type SummaryProps = BoardTools & Pick<Props, 'run' | 'onUse' | 'onDecision' | 'quoteUnavailable'>
function SourceText({ body }: { body: string }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>{excerpt(body, 130, t)}</summary>
      {expanded && <p>{body}</p>}
    </details>
  )
}

function Summary({ board, room, locked, insert, run, onUse, onDecision, quoteUnavailable }: SummaryProps) {
  const events = useMemo(() => (run ? timeline(run) : []), [run])
  const points = useMemo(() => findings(board, run), [board, run])
  const [selected, select] = useState<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const picked = [...events, ...points].filter((x) => x.body && selected.includes(x.key))
  if (!events.length && !points.length) return null
  const selection = compose(picked)
  const choose = (item: Source) => {
    const active = picked.map(({ key }) => key)
    select(active.includes(item.key) ? active.filter((k) => k !== item.key) : [...active, item.key])
  }
  const compare = run?.mode === 'parallel' && !run.team
  const title =
    run?.mode === 'relay'
      ? t('接力与交接', 'Handoffs')
      : compare
        ? t('选择独立回答', 'Choose independent answers')
        : t('任务进度', 'Task timeline')
  const list = (items: Source[]) => (
    <div className="task-board-list">
      {items.map((item) => (
        <div key={item.key}>
          <label>
            <input
              type="checkbox"
              checked={!!item.body && selected.includes(item.key)}
              disabled={locked || !item.body || (picked.length >= 12 && !selected.includes(item.key))}
              onChange={() => choose(item)}
            />
            <span>{item.label}</span>
            {item.status && <small>{item.status}</small>}
          </label>
          {item.body && <SourceText body={item.body} />}
        </div>
      ))}
    </div>
  )
  return (
    <details className="task-board-summary" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        {events.length ? title + ' · ' + events.length : null}
        {!!events.length && !!points.length && '　'}
        {!!points.length && t('决定、分歧与问题', 'Decisions and questions') + ' · ' + points.length}
      </summary>
      <small>
        {t(
          '仅本机整理。最多选 12 条，可在下方核对节选后再使用。',
          'Local only. Select up to 12 entries and review the excerpts below.',
        )}
      </small>
      {expanded && !!events.length && list(events)}
      {expanded && !!points.length && (
        <>
          <small>
            {t(
              '检验意见来自可核对的原文。另列最近 24 条公开置顶或关键词线索，不代表全员同意。',
              'Review evidence uses matching quotes. Up to 24 recent public pins or keyword matches are clues, not a vote.',
            )}
          </small>
          {list(points)}
        </>
      )}
      {!!selection && (
        <div className="task-board-picked">
          <strong>
            {t('核对选中内容', 'Review selected text')} · {picked.length}
          </strong>
          <pre>{selection}</pre>
          <div className="line">
            <button
              className="outline task-board-insert"
              disabled={locked || selection.length > room}
              onClick={() => {
                insert(selection)
                select([])
              }}
            >
              <ClipboardPaste />
              {t('插入留言草稿', 'Insert in message')}
            </button>
            <button
              className="text task-board-use"
              disabled={locked || !!quoteUnavailable}
              title={quoteUnavailable}
              onClick={() => onUse(selection)}
            >
              <ArrowUpRight />
              {t('引用到任务', 'Quote in task')}
            </button>
            {onDecision && (
              <button
                className="text task-board-decision"
                disabled={locked}
                onClick={() => onDecision(selection)}
              >
                <BookMarked />
                {t('转为项目记忆草稿', 'Draft project memory')}
              </button>
            )}
          </div>
          {selection.length > room && (
            <small>
              {t('留言空间不足，请减少选择或缩短草稿。', 'Shorten the draft or select fewer items.')}
            </small>
          )}
        </div>
      )}
    </details>
  )
}

export default function TaskBoard({
  taskId,
  mode,
  compare,
  auto,
  demo,
  clients,
  suggested,
  quoteUnavailable: reason,
  run,
  busy,
  draft,
  onBusy,
  onUse,
  onDecision,
  close,
}: Props) {
  const choices = useMemo(() => workspaceChoices(clients), [clients])
  const quoteUnavailable =
    reason ??
    (run && !busy && !finalAnswer(run, display)
      ? t(
          '这条任务没有可追问的完整答复。仍可记录笔记或整理为项目记忆草稿。',
          'This task has no complete answer for follow-up. You can still take notes or draft project memory.',
        )
      : undefined)
  const participants = new Set((suggested ?? run?.steps ?? []).filter(Boolean).map(memberKey))
  const matches = choices.filter((m) => participants.has(memberKey(m)))
  const id = 'task:' + taskId
  const variant = currentMode({ mode, compare, auto })
  const [, title, Icon] = executionModes().find(([id]) => id === variant)!
  const subtitle = {
    auto: t(
      '按任务选用候选模型，只有被选中的模型会收到任务。',
      'Only models included in the confirmed plan receive the task.',
    ),
    single: t('为任务留笔记，或指定模型追问。', 'Take notes or direct a follow-up to a model.'),
    parallel: t(
      '可查看分工和讨论，挑选结论或分歧继续追问。',
      'Review contributions and select decisions or disagreements for discussion.',
    ),
    compare: t(
      '各自独立作答。结束后只讨论你选中并发布的回答。',
      'Answers stay independent. After the task, only answers you select and post enter discussion.',
    ),
    relay: t(
      '接近每棒预算时交接进度和待办。这里可查看已记录的交接信息。',
      'Progress and next steps pass near the budget limit. Review recorded handoffs here.',
    ),
  }[variant]
  useEffect(() => () => onBusy(false), [onBusy])
  return (
    <Modal title={t('任务留言板', 'Task board')} close={close}>
      <div className="workspace task-board">
        <div className="task-board-scope">
          <b>
            <Icon />
            {title}
          </b>
          <span>{subtitle}</span>
          <small>
            {t(
              '临时笔记与讨论仅保留最近 24 个任务，重启本地服务后清除。任务和附件不会自动加入讨论。',
              'Temporary boards cover 24 recent tasks and clear on service restart. Task text and attachments are not shared automatically.',
            )}
            {(demo || run?.demo) && t('离线演练中不调用模型。', 'Offline demo disables model calls.')}
          </small>
          {quoteUnavailable && !busy && <small role="status">{quoteUnavailable}</small>}
        </div>
        <Board
          folder={{ id, projectKey: id }}
          choices={choices}
          onUse={onUse}
          onDecision={onDecision}
          draft={draft}
          disabled={busy}
          onBusy={onBusy}
          task={{
            suggested: matches,
            quoteUnavailable,
            demo: demo || run?.demo,
            tools: (tools) => (
              <Summary
                key={id}
                {...tools}
                run={run}
                onUse={onUse}
                onDecision={onDecision}
                quoteUnavailable={quoteUnavailable}
              />
            ),
          }}
        />
      </div>
    </Modal>
  )
}
