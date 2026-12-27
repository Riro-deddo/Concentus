import { hasDispatch, dispatchScope, scopeDetails } from './dispatchScope'
import { ChatStream, type SendOrigin } from './ChatStream'
import { MaterialSummary } from './MaterialSummary'
import { locale, systemText, t, useLanguage } from './i18n'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookmarkPlus,
  Check,
  ChevronRight,
  Copy,
  Download,
  GitCompareArrows,
  MessagesSquare,
  Pencil,
} from 'lucide-react'
import {
  display,
  web,
  cloud,
  exportStage,
  fallback,
  isWeb,
  modelName,
  runRows,
  runTitle,
  stateNames,
  type Client,
  type Spec,
  type Result,
  type Run,
  type Step,
} from './data'
import {
  explainStep,
  discussionLimit,
  executionSummary,
  executionStep,
  exportRun,
  localChecks,
} from './executionReport'
import { question, reviewDecision } from '../shared/conversation.mjs'
import { ResumeTask } from './ResumeTask'
import { UsageSummary } from './UsageSummary'
import { useExportScope } from './ExportScope'
import { BudgetReport } from './BudgetControls'
import { ReviewTrace } from './ReviewTrace'
import { AnswerBody } from './AnswerBody'
import { completionLabel } from './completionLabel'
import { onDemand } from './onDemand'
import { ModelLogo } from './ModelLogo'
import { executionModes } from './ModeSelect'
import { WebReply, type Replies } from './Web'
import './conversation.css'
import './execution-log.css'
import './web.css'
import './chat.css'

const AnswerDiff = onDemand(() => import('./AnswerDiff').then((m) => m.AnswerDiff))

function SendReceipt({ run, rows }: { run: Run; rows: Step[] }) {
  if (!hasDispatch(run)) return null
  const recipients = rows.flatMap((step, i) => {
    const result = run.results[i]
    if (!result || result.carried || (!i && run.team?.auto)) return []
    const manual = isWeb(step.provider)
    const attempted =
      !manual &&
      (result.attempted === true ||
        (result.attempted !== false && ['done', 'handoff'].includes(result.status)))
    if (
      !attempted &&
      run.team?.live &&
      result.status === 'skipped' &&
      i > run.steps.length &&
      i < rows.length - 1
    )
      return []
    const scope = dispatchScope(run, step, run.steps.indexOf(step))
    const { answers, directed, own } = scope
    const status =
      result.status === 'skipped' && !attempted
        ? t('已跳过', 'Skipped')
        : manual
          ? t('网页手动操作', 'Manual web step')
          : attempted
            ? t('已发起调用', 'Call attempted')
            : result.attempted === false
              ? t('未调用', 'Not called')
              : t('调用状态未知', 'Attempt unconfirmed')
    return [
      <li key={i}>
        <strong>
          {stageLabel(run, i)} · {display(step)}
        </strong>
        <div>
          {[
            status,
            attempted && answers?.length
              ? t('引用回答 ', 'Answers ') + answers.map((id) => '#' + id).join(', ')
              : '',
            attempted && own && t('仅本模型上文', 'Own history only'),
            attempted && run.thread && !run.thread.isolated && t('对话上文', 'Previous turns'),
            attempted && run.sharedMaterial && t('共享资料', 'Shared material'),
            attempted && directed && t('定向资料', 'Directed material'),
            attempted && scopeDetails(scope),
            attempted &&
              !!result.effectiveTokenLimit &&
              (result.limitApplied
                ? t('生效上限 ', 'Effective cap · ')
                : t('提示预算 ', 'Requested limit · ')) +
                result.effectiveTokenLimit +
                ' Token',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </li>,
    ]
  })
  if (!recipients.length) return null
  return (
    <details className="send-receipt">
      <summary>
        <ChevronRight aria-hidden />
        <strong>{t('发送回执', 'Send receipt')}</strong>
      </summary>
      <p>
        {t(
          '仅显示本轮的调用尝试和直接引用范围，无法确认对方是否收妥。讨论与接力中可能转述其他回答。',
          'Shows this round’s attempts and direct references. Delivery is unconfirmed. Discussion and relay steps may quote peers.',
        )}
      </p>
      <ol>{recipients}</ol>
    </details>
  )
}

function stageLabel(run: Run, index: number) {
  if (!run.team && !run.reviewInput) return exportStage(run, index)
  const role =
    run.mode === 'single' && run.reviewInput
      ? run.automatic && !index
        ? t('首答', 'First answer')
        : t('独立复核', 'Independent review')
      : exportStage(run, index)
  return index + 1 + ' · ' + role
}

function ExecutionLog({ run, rows }: { run: Run; rows: Step[] }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="execution-log" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <ChevronRight aria-hidden />
        <strong>{t('执行记录', 'Execution log')}</strong>
        {!open && <span>{executionSummary(run)[0]}</span>}
      </summary>
      {open && (
        <>
          <div className="execution-totals">
            {executionSummary(run).map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
          <ol>
            {rows.map((step, index) => {
              if (!index && run.team?.auto) return null
              const row = run.results[index]
              // Hide unused capacity for optional speakers only. An explicit
              // pass or a failed call still belongs in the record.
              if (
                run.team?.live &&
                index > run.steps.length &&
                index < rows.length - 1 &&
                !row.attempted &&
                !row.carried &&
                ['skipped', 'stopped', 'waiting'].includes(row.status)
              )
                return null
              const { state, time, cost } = executionStep(run, step, row)
              return (
                <li key={index}>
                  <div className="execution-title">
                    <b>
                      {stageLabel(run, index)} · {display(step)}
                    </b>
                    <span>{state}</span>
                  </div>
                  <div className="execution-context">{explainStep(run, index, step)}</div>
                  <div className="execution-metrics">
                    <span>
                      {t('耗时 ', 'Elapsed ')}
                      {time}
                    </span>
                    <span>
                      {t('Token 输入 / 输出 ', 'Tokens in / out ')}
                      {row.carried ? '—' : (row.inputTokens ?? '—')} /{' '}
                      {row.carried ? '—' : (row.outputTokens ?? '—')}
                    </span>
                    <span>
                      {t('费用 ', 'Cost ')}
                      {cost}
                    </span>
                  </div>
                  {row.error && <div className="execution-reason">{systemText(row.error)}</div>}
                </li>
              )
            })}
          </ol>
          <p>
            {t(
              '只统计工作台发起的自动调用，重试单独计入。耗时从调用开始计算。手动回填和沿用步骤不增加自动调用次数。破折号表示无记录，失败或停止也可能计费。',
              'Counts automatic attempts, including retries. Timing starts at dispatch. Manual entries and reused steps add no automatic call. A dash means unavailable. Failed or stopped requests can still incur charges.',
            )}
          </p>
        </>
      )}
    </details>
  )
}

function CopyButton({ text }: { text: string }) {
  const [state, set] = useState('')
  return (
    <button
      className="copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('copied')
        } catch {
          set('manual')
        }
        setTimeout(() => set(''), 1600)
      }}
    >
      {state === 'copied' ? <Check /> : <Copy />}
      {state === 'copied'
        ? t('已复制', 'Copied')
        : state === 'manual'
          ? t('请手动复制', 'Copy manually')
          : t('复制', 'Copy')}
    </button>
  )
}

function Prompt({ text }: { text: string }) {
  const long = text.length > 260 || text.split('\n').length > 6
  return long ? (
    <details className="user-message">
      <summary>
        {t('原始任务', 'Original task')}
        <span>{text.slice(0, 100)}</span>
      </summary>
      <pre>{text}</pre>
    </details>
  ) : (
    <pre className="user-message" aria-label={t('原始任务', 'Original task')}>
      {text}
    </pre>
  )
}

type VisibleTurn = { question: string; answer: string; speaker?: Step }

// Only a direct single-model follow-up keeps a full display copy in this
// mounted conversation. It is never saved or used as a request. For a
// comparison the user's chosen excerpts are the only source of prior turns.
function EarlierTurns({ run, active, parent }: { run: Run; active: boolean; parent?: string }) {
  const [memory, remember] = useState<{ id: string; turns: VisibleTurn[]; previous?: VisibleTurn[] }>()
  // Stored context only guarantees these two fields. Only a response from
  // this mounted session can supply the speaker shown above an older reply.
  const saved = useMemo(
    () => run.thread?.turns.map(({ question, answer }) => ({ question, answer })),
    [run.thread?.turns],
  )
  const prior = memory && memory.id === parent && memory.turns.length ? memory.turns : saved
  const turns = memory?.id === run.id ? memory.previous : prior
  useLayoutEffect(() => {
    if (active || memory?.id === run.id) return
    const index = run.results.length - 1
    const result = run.results[index]
    if (run.mode !== 'single' || result?.status !== 'done' || !result.output) {
      remember({ id: run.id, turns: [], previous: prior })
      return
    }
    const { provider, model } = run.steps[index]
    const speaker = { provider, model, instruction: '' }
    const recent: VisibleTurn[] = [
      ...(prior ?? []),
      { question: question(run), answer: result.output, speaker },
    ]
    let size = 0
    const retained = []
    for (let i = recent.length - 1; i >= 0 && retained.length < 24; i--) {
      size += recent[i].question.length + recent[i].answer.length
      if (size > 512000) break
      retained.unshift(recent[i])
    }
    remember({ id: run.id, turns: retained, previous: prior })
  }, [run, active, parent])
  return turns?.length ? <PreviousMessages turns={turns} /> : null
}

// A streaming token should not re-render the Markdown and controls of old replies.
const PreviousMessages = memo(function PreviousMessages({ turns }: { turns: VisibleTurn[] }) {
  useLanguage()
  return (
    <section className="earlier-turns" aria-label={t('先前对话', 'Earlier conversation')}>
      {turns.map((turn: VisibleTurn, i) => (
        <div key={i}>
          <Prompt text={turn.question} />
          <article className="turn earlier-answer">
            <div className="line turn-head">
              <div className="name">
                {turn.speaker ? <ModelLogo model={turn.speaker} /> : <MessagesSquare aria-hidden />}
                <h3>{turn.speaker ? display(turn.speaker) : t('先前回答', 'Earlier answer')}</h3>
              </div>
            </div>
            <div className="turn-response">
              <AnswerBody text={turn.answer} />
              <CopyButton text={turn.answer} />
            </div>
          </article>
        </div>
      ))}
    </section>
  )
})

function roleName(run: Run, index: number, item: Result) {
  if (item.carried && run.mode !== 'relay')
    return t('沿用上次结果 · 本次未调用', 'Saved result · No new call')
  if (run.team) {
    if (index === run.results.length - 1)
      return item.final ? t('检验与汇总', 'Review and synthesis') : t('检验', 'Review')
    if (run.team.blind) {
      if (index === 0) return t('评判标准', 'Criteria')
      if (index > run.steps.length) return t('评审其他答案', 'Peer review')
      return t('独立答案', 'Independent answer')
    }
    if (run.team.rounds) {
      if (!index && run.team.auto) return t('本地规划', 'Local plan')
      if (!index && run.team.independent) return t('审查重点', 'Review focus')
      if (index === 0)
        return item.note ? t('默认讨论方向', 'Default perspectives') : t('主模型开场', 'Opening')
      return
    }
    if (index === 0) return item.note ? t('默认分工', 'Default assignments') : t('主模型分工', 'Assignments')
    return t('子任务 ', 'Subtask ') + index
  }
  if (item.carried)
    return t(
      '沿用已保存的第 ' + (index + 1) + ' 棒 · 本次未调用',
      'Step ' + (index + 1) + ' restored · No new call',
    )
  if (run.mode === 'relay')
    return (
      t('第 ', 'Step ') + (index + 1) + t(' 棒', '') + (item.final ? t(' · 最终结果', ' · Final answer') : '')
    )
}

function usage(item: Result, limit: number) {
  const tokens = item.outputTokens?.toLocaleString(locale())
  const budget = (item.effectiveTokenLimit ?? limit).toLocaleString(locale())
  return [
    tokens && t('本棒输出 ', 'Output · ') + tokens + t(' Token', ' tokens'),
    item.limitApplied
      ? t('输出上限 ', 'Output limit · ') + budget + t(' Token', ' tokens')
      : t('提示预算 ', 'Requested limit · ') + budget + t(' Token', ' tokens'),
  ]
    .filter(Boolean)
    .join(' · ')
}

type TurnProps = {
  run: Run
  index: number
  step: Step
  active: boolean
  replies: Replies
}

function AnswerChecks({ run, item }: { run: Run; item: Result }) {
  const checks = localChecks(run, item)
  if (!checks.length) return null
  return (
    <small className="turn-note answer-checks">
      {checks.map(({ status, text }) => (
        <span key={status} data-check={status} className={status === 'failed' ? 'error' : undefined}>
          {text}
        </span>
      ))}
      <span>{t('仅检查列出的项目', 'Listed checks only')}</span>
    </small>
  )
}

function Turn({ run, index, step, active, replies }: TurnProps) {
  const item = run.results[index]
  const role = roleName(run, index, item)
  const live = run.team?.live
  const speaking = live && item.status === 'running'
  const target = live && item.replyTo ? run.steps[item.replyTo - 1] : undefined
  const speaker =
    run.team?.rounds && index > 0 && index < run.results.length - 1
      ? ((index - 1) % run.steps.length) + 1
      : undefined
  const alias = run.team?.blind && speaker ? run.results[speaker].alias : undefined
  const legacy = run.mode === 'relay' && !run.tokenLimit
  const next = item.continued && run.steps[index + 1]
  return (
    <article
      data-reply-step={active && isWeb(step.provider) ? index : undefined}
      tabIndex={active && isWeb(step.provider) ? -1 : undefined}
      className={'turn' + (item.final ? ' final-answer' : '') + (speaking ? ' speaking' : '')}
    >
      <div className="line turn-head">
        <div className="name">
          {!(run.team?.auto && index === 0) && <ModelLogo model={step} />}
          {speaker && (!run.team?.blind || alias) && (
            <span className="speaker-id">{alias || '#' + speaker}</span>
          )}
          <h3 title={run.team?.auto && !index ? undefined : display(step)}>
            {run.team?.auto && !index ? 'Concentus' : live ? modelName(step) : display(step)}
          </h3>
          {target && (
            <small className="reply-target" title={modelName(target)}>
              {t('回复 #', 'Reply to #')}
              {item.replyTo}
            </small>
          )}
        </div>
        {speaking ? (
          <span className="speaking-status">
            <i />
            {index === 0
              ? t('正在开场', 'Opening')
              : index === run.results.length - 1
                ? t('正在检验', 'Reviewing')
                : t('正在发言', 'Writing')}
          </span>
        ) : live && item.status === 'done' && item.output && !item.final ? (
          <CopyButton text={item.output} />
        ) : (
          <span className={'status ' + item.status}>
            {next ? t('已交接', 'Handed off') : stateNames[item.status]}
          </span>
        )}
      </div>
      {role && (
        <div className="turn-role">
          <b>{role}</b>
          {!!run.team?.rounds && item.final && (
            <small className="discussion-key" aria-label={t('发言人编号', 'Participants')}>
              {run.steps.map((s, i) => (
                <span key={i} title={display(s)}>
                  {run.team?.blind ? (run.results[i + 1].alias ?? '—') : '#' + (i + 1)} {modelName(s)}
                </span>
              ))}
            </small>
          )}
          {!item.carried &&
            run.tokenLimit &&
            !run.demo &&
            ['done', 'error'].includes(item.status) &&
            (item.outputTokens !== undefined ||
              item.limitApplied !== undefined ||
              item.status === 'done') && <small>{usage(item, run.tokenLimit)}</small>}
        </div>
      )}
      {legacy && <p className="role">{step.instruction || fallback(index, run.steps.length)}</p>}
      {item.assignment && (
        <p className="turn-assignment">
          {run.team?.independent && t('首答后审查 · ', 'Check after drafts · ')}
          {item.assignment}
        </p>
      )}
      {active && item.status === 'handoff' && item.webPrompt && isWeb(step.provider) && (
        <WebReply {...replies} index={index} run={run} provider={step.provider} prompt={item.webPrompt} />
      )}
      {item.status === 'running' && !live && !item.output && (
        <p className="waiting">
          <i className="spinner" />
          {t('等待结果…', 'Waiting for a reply…')}
        </p>
      )}
      {run.mode === 'single' && (run.automatic ? index === 1 : run.reviewInput && index === 0) && (
        <p className="turn-note">
          {item.attempted || item.status === 'done'
            ? t(
                '首答未通过本地校验，已请求独立复核。',
                'Local checks flagged the first answer. An independent review was requested.',
              )
            : t('首答未通过本地校验。', 'Local checks flagged the first answer.')}
          {run.reviewInput === 'original' &&
            t(
              ' 原题接近长度上限，复核仅使用完整原题，未附加纠错提示。',
              ' The question is near the length limit. Review uses the full question without a correction hint.',
            )}
        </p>
      )}
      {item.error && <p className="error">{systemText(item.error)}</p>}
      {item.output && (
        <div className="turn-response">
          {item.status === 'done' ? (
            <AnswerBody key={run.id} text={item.output} />
          ) : (
            <pre className="turn-text" data-streaming={item.status === 'running' || undefined}>
              {item.output}
            </pre>
          )}
          {(!live || item.final) && <CopyButton text={item.output} />}
        </div>
      )}
      <AnswerChecks run={run} item={item} />
      {(item.note || next) && (
        <div className="turn-note">
          {next && (
            <b>
              {t('交给', 'Next up')} {modelName(next)}
            </b>
          )}
          {item.note && systemText(item.note)}
        </div>
      )}
      {item.final && run.team && <ReviewTrace run={run} />}
    </article>
  )
}

type DiscussionProps = { run: Run; active: boolean; render: (index: number) => ReactNode }

function discussionCount(proposals: number, replies: number) {
  return t(
    `${proposals} 份提案 · ${replies} 条回应`,
    `${proposals} ${proposals === 1 ? 'proposal' : 'proposals'} · ${replies} ${replies === 1 ? 'reply' : 'replies'}`,
  )
}

function LiveDiscussion({ run, active, render }: DiscussionProps) {
  const feed = useRef<HTMLDivElement>(null)
  const firstPending = useRef<number | undefined>(undefined)
  // Preserve the reader's place at completion. History opens on the review.
  const [showAll, setShowAll] = useState(active)
  const review = run.results.length - 1
  const final = run.results[review].final
  const messages = run.results.flatMap((item, index) =>
    item.status === 'waiting' || (['skipped', 'stopped'].includes(item.status) && !item.output)
      ? []
      : [index],
  )
  // Row numbers are fixed for saving/export. Only the conversation follows arrival order.
  const rank = (index: number) =>
    index === 0 ? 0 : (run.results[index].sequence ?? run.results.length + index)
  messages.sort((a, b) => rank(a) - rank(b))
  const handoffs = messages.filter((i) => run.results[i].status === 'handoff')
  const pending = handoffs.at(0)
  const spoken = messages.filter((i) => i > 0 && i < review && run.results[i].status === 'done')
  const replies = spoken.filter((i) => i > run.steps.length).length
  const transcript = active || !final || showAll
  const skipped = new Set(
    run.results
      .filter((r) => r.status === 'skipped' && r.note && (!run.team?.callBudget || r.attempted || !final))
      .map((r) => r.note),
  )

  useLayoutEffect(() => {
    if (!active || !feed.current || pending === undefined || firstPending.current === pending) return
    firstPending.current = pending
    const el = feed.current.closest('.chat-scroll')
    if (
      !el ||
      el.scrollHeight - el.scrollTop - el.clientHeight > 48 ||
      feed.current.querySelector('textarea:focus')
    )
      return
    feed.current.querySelector('.live-handoffs .turn')?.scrollIntoView({ block: 'nearest' })
  }, [active, pending])

  return (
    <div className="discussion live-discussion">
      <div className="discussion-heading">
        <MessagesSquare />
        <b>{t('实时讨论', 'Live discussion')}</b>
        <small>{discussionCount(spoken.length - replies, replies)}</small>
      </div>
      {!active && final && (
        <div className="discussion-tabs" role="group" aria-label={t('查看实时讨论', 'View live discussion')}>
          <button aria-pressed={!transcript} onClick={() => setShowAll(false)}>
            {t('检验结果', 'Final review')}
          </button>
          <button aria-pressed={transcript} onClick={() => setShowAll(true)}>
            {t('全部发言', 'Transcript')}
          </button>
        </div>
      )}
      {transcript ? (
        <div className="exchange-log live-feed" ref={feed}>
          {active && !messages.length && (
            <p className="waiting">
              <i className="spinner" />
              {run.team?.auto
                ? t('正在本地规划…', 'Planning locally…')
                : t('等待主模型开场…', 'Waiting for the lead model…')}
            </p>
          )}
          {messages.filter((i) => !handoffs.includes(i)).map(render)}
          {handoffs.length > 0 && <div className="live-handoffs">{handoffs.map(render)}</div>}
          {[...skipped].map((note) => (
            <small key={note}>{note && systemText(note)}</small>
          ))}
        </div>
      ) : (
        <div className="discussion-final">{render(review)}</div>
      )}
      {!!handoffs.length && (
        <button
          className="live-follow"
          onClick={() => feed.current?.querySelector('.live-handoffs')?.scrollIntoView({ block: 'start' })}
        >
          {t('查看待回填', 'View pending replies')}
        </button>
      )}
    </div>
  )
}

function stageState(items: Result[]) {
  if (items.some((r) => r.status === 'handoff'))
    return { id: 'handoff', label: t('待回填', 'Awaiting reply') }
  if (items.some((r) => r.status === 'error')) return { id: 'error', label: t('有错误', 'Error') }
  if (items.some((r) => r.status === 'skipped' || r.status === 'stopped'))
    return { id: 'incomplete', label: t('未完成', 'Incomplete') }
}

function Discussion({ run, active, render }: DiscussionProps) {
  // Follow new rounds until the reader explicitly chooses an earlier one or the whole conversation.
  const [pinned, pin] = useState<number>()
  const size = run.steps.length
  const review = run.results.length - 1
  const rounds = Math.min(3, run.team?.rounds ?? 0)
  const stages = Array.from({ length: rounds + 2 }, (_, i) => {
    const last = i === rounds + 1
    const label = last
      ? t('检验结果', 'Final review')
      : run.team?.blind
        ? i
          ? t('匿名互评', 'Peer reviews')
          : t('独立答案', 'Independent answers')
        : i
          ? t('第 ', 'Round ') + i + t(' 轮讨论', '')
          : t('初始提案', 'Initial proposals')
    const short = last
      ? t('检验', 'Final')
      : run.team?.blind
        ? i
          ? t('互评', 'Reviews')
          : t('答案', 'Answers')
        : i
          ? t('第', 'R') + i + t('轮', '')
          : t('提案', 'Proposals')
    const start = last ? review : i ? i * size + 1 : 0
    const end = last ? review + 1 : (i + 1) * size + 1
    const items = run.results.slice(start, end)
    const indices = items.flatMap((r, offset) => (r.status === 'waiting' ? [] : [start + offset]))
    return { i, label, short, indices, state: stageState(items) }
  })
  const started = stages.filter((stage) => stage.indices.length)
  const latest = started.at(-1)?.i ?? 0
  const current = pinned ?? (!active && !run.results[review]?.final ? -1 : latest)
  const done = (start: number, end: number) =>
    run.results.slice(start, end).filter((r) => r.status === 'done').length
  return (
    <div className="discussion">
      <div className="discussion-heading">
        <MessagesSquare />
        <b>{t('模型交流记录', 'Discussion log')}</b>
        <small>
          {run.team?.blind
            ? t('已交评语 ', 'Reviews received · ') + done(size + 1, review) + ' / ' + size
            : discussionCount(done(1, size + 1), done(size + 1, review))}
        </small>
      </div>
      <div
        className="discussion-tabs"
        role="group"
        aria-label={t('按阶段查看讨论', 'View discussion stages')}
      >
        {stages.map(({ i, label, short, indices, state }) => (
          <button
            key={i}
            disabled={!indices.length}
            aria-label={label}
            aria-pressed={current === i}
            aria-current={active && latest === i ? 'step' : undefined}
            title={state ? label + ' · ' + state.label : label}
            data-state={state?.id}
            onClick={() => pin(active && i === latest ? undefined : i)}
          >
            <span>{label}</span>
            <span>{short}</span>
          </button>
        ))}
        <button aria-pressed={current === -1} onClick={() => pin(-1)}>
          {t('全部', 'All')}
        </button>
      </div>
      {active && !started.length && (
        <p className="waiting">
          <i className="spinner" />
          {t('等待主模型开场…', 'Waiting for the lead model…')}
        </p>
      )}
      {started.map(({ i, label, indices }) => {
        if (current !== -1 && current !== i) return null
        const first = run.results[indices[0]]
        // A cancelled or skipped stage can have the same reason repeated for every participant.
        const repeated =
          indices.length > 1 &&
          ['stopped', 'skipped', 'error'].includes(first.status) &&
          indices.every((index) => {
            const r = run.results[index]
            return (
              r.status === first.status &&
              r.note === first.note &&
              r.error === first.error &&
              !r.output &&
              !r.assignment
            )
          })
        return (
          <div key={i} className={i === rounds + 1 ? 'discussion-final' : 'exchange-log'}>
            {current === -1 && <h2 className="discussion-stage">{label}</h2>}
            {repeated ? (
              <p className={first.status === 'error' ? 'error' : undefined}>
                {systemText(first.error || first.note || stateNames[first.status])}
              </p>
            ) : (
              indices.map(render)
            )}
          </div>
        )
      })}
    </div>
  )
}

function recordSummary(run: Run) {
  const { team, steps, results } = run
  if (team) {
    const count = results.slice(1, -1).filter((r) => r.status === 'done').length
    const plan = results[0].note
      ? t('采用默认分工', 'Default assignments')
      : modelName(steps[team.lead]) + t(' 分工', ' assigned tasks')
    return [
      plan,
      count + t(' 份报告', count === 1 ? ' report' : ' reports'),
      modelName(steps[team.reviewer]) + t(' 检验', ' reviews'),
    ].join(' · ')
  }
  if (!run.tokenLimit) return ''
  const count = results.filter((r) => r.continued).length
  const skipped = results.filter((r) => r.status === 'skipped').length
  return [
    t('每棒申请预算 ', 'Requested per step · ') +
      run.tokenLimit.toLocaleString(locale()) +
      t(' Token', ' tokens'),
    count
      ? t('交接 ', 'Handoffs · ') + count + t(' 次', '')
      : results.some((r) => r.final) && t('无需交接', 'No handoff needed'),
    skipped > 0 && skipped + t(' 棒已跳过', skipped === 1 ? ' step skipped' : ' steps skipped'),
  ]
    .filter(Boolean)
    .join(' · ')
}

function comparableAnswers(run: Run) {
  return run.steps.flatMap((step, i) => {
    const item = run.results[i + (run.team ? 1 : 0)]
    if (item?.status !== 'done' || !item.output?.trim()) return []
    return [{ step, label: (item.alias || '#' + (i + 1)) + ' · ' + display(step), text: item.output }]
  })
}

// Keep time updates separate from the live status and streamed transcript.
function Elapsed({ start }: { start: number }) {
  const seconds = () => Math.max(0, Math.floor((Date.now() - start) / 1000))
  const [elapsed, setElapsed] = useState(seconds)
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(seconds()), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return (
    <span role="timer" className="task-elapsed">
      {t('已用时 ', 'Elapsed ')}
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
    </span>
  )
}

function phase(run: Run) {
  const current = run.results.findIndex((row) => row.status === 'running')
  if (current < 0) return t('正在执行', 'Running')
  if (run.mode === 'relay') return t('接力第 ' + (current + 1) + ' 棒', 'Relay step ' + (current + 1))
  if (!run.team) return t('正在生成', 'Generating')
  if (!current)
    return run.team.auto
      ? t('本地规划', 'Local plan')
      : run.team.independent
        ? t('审查重点', 'Review focus')
        : t('主模型开场', 'Opening')
  if (current === run.results.length - 1) return t('检验与汇总', 'Final review')
  if (current <= run.steps.length) return t('各自提案', 'Proposals')
  return run.team.blind ? t('匿名互评', 'Blind review') : t('讨论中', 'Discussing')
}

export function Results({
  run,
  unsaved,
  temporary,
  active,
  queued,
  entryPoint,
  acceptReview,
  edit,
  saveFlow,
  resumeProps,
  followUp,
  ...replies
}: {
  entryPoint?: SendOrigin
  followUp?: ReactNode
  unsaved?: boolean
  temporary?: boolean
  run: Run
  active: boolean
  queued?: number
  acceptReview: () => void
  edit: () => void
  saveFlow: () => void
  resumeProps: {
    clients: Client[]
    native: boolean
    teamSupported: boolean
    execute: (spec: Spec, pins?: Record<string, string>) => void
  }
} & Replies) {
  const rows = runRows(run)
  const [diffRun, setDiffRun] = useState<string>()
  const [exportFailure, setExportFailure] = useState<string>()
  const output = useExportScope(run, !!temporary || !!unsaved)
  const answers = !active && run.mode === 'parallel' ? comparableAnswers(run) : []
  const open = answers.length >= 2 && diffRun === run.id
  const collaborative = !!(run.team || run.tokenLimit)
  const compare = !run.team && run.mode === 'parallel'
  const ModeIcon = executionModes().find(
    ([key]) => key === (run.automatic || run.team?.auto ? 'auto' : compare ? 'compare' : run.mode),
  )?.[2]
  const trio = rows.length === 3 && rows.every((s) => isWeb(s.provider) && s.provider !== 'museManual')
  const final = run.results.findIndex((r) => r.final && r.status === 'done')
  const waiting = run.results.some((r) => r.status === 'handoff')
  const webSteps =
    active && waiting && !run.team
      ? rows.flatMap(({ provider }, index) =>
          isWeb(provider) && run.results[index]
            ? [{ provider, index, status: run.results[index].status }]
            : [],
        )
      : []
  const count = run.results.filter((r) => r.status === 'done').length
  const inFlight =
    active && run.mode === 'parallel' ? run.results.filter((r) => r.status === 'running').length : 0
  const limit = discussionLimit(run)
  const attempted = run.results.filter(
    (r, i) =>
      !(i === 0 && run.team?.auto) &&
      (r.attempted ?? ['running', 'handoff', 'done', 'error'].includes(r.status)),
  ).length
  const freshCalls = run.results.filter(
    (r, i) =>
      !r.carried &&
      rows[i] &&
      !isWeb(rows[i].provider) &&
      (r.attempted ?? ['running', 'done', 'error'].includes(r.status)),
  ).length
  function turn(step: Step, index: number) {
    return <Turn key={index} run={run} index={index} step={step} active={active} replies={replies} />
  }
  const editLabel = t('重新编辑', 'Edit task')
  const saveLabel = t('保存为常用组合', 'Save as preset')
  const exportLabel = t('导出', 'Export')
  const decision = !active && reviewDecision(run)
  return (
    <div className={'conversation' + (compare ? ' compare' : '') + (run.mode === 'single' ? ' solo' : '')}>
      {webSteps.length > 1 && (
        <nav className="reply-jump" aria-label={t('网页回填进度', 'Website replies')}>
          {webSteps.map(({ provider, index, status }) => {
            const note =
              status === 'handoff' && replies.drafts[index]?.trim()
                ? t('已草拟', 'Draft')
                : stateNames[status]
            const label = provider === 'museManual' ? modelName(rows[index]) : cloud[web[provider].api].name
            return (
              <button
                key={index}
                type="button"
                data-status={status}
                title={label + ' · ' + note}
                onClick={(event) => {
                  const target = event.currentTarget
                    .closest('.conversation')
                    ?.querySelector<HTMLElement>('.chat-latest [data-reply-step="' + index + '"]')
                  if (!target) return
                  const log = target.closest<HTMLDetailsElement>('details.exchange')
                  if (log) log.open = true
                  target.focus({ preventScroll: true })
                  target.scrollIntoView({ block: 'start', inline: 'nearest' })
                }}
              >
                <ModelLogo model={rows[index]} />
                <span>{label}</span>
                <small>{status === 'done' ? <Check aria-label={note} /> : note}</small>
              </button>
            )
          })}
        </nav>
      )}
      <ChatStream id={run.id} active={active} origin={entryPoint} composer={followUp}>
        <EarlierTurns run={run} active={active} parent={entryPoint?.parent} />
        <section key={run.id} className="chat-latest" aria-label={t('当前问答', 'Current exchange')}>
          <Prompt text={question(run)} />
          <MaterialSummary spec={run} />
          {!active && !unsaved && !temporary && (
            <ResumeTask key={'resume-' + run.id} source={run} {...resumeProps} />
          )}

          {run.team?.live ? (
            <LiveDiscussion
              key={'live-' + run.id}
              run={run}
              active={active}
              render={(i) => turn(rows[i], i)}
            />
          ) : run.team?.rounds ? (
            <Discussion
              key={'discussion-' + run.id}
              run={run}
              active={active}
              render={(i) => turn(rows[i], i)}
            />
          ) : collaborative ? (
            <>
              <details key={run.id} className="exchange" open={active || final < 0}>
                <summary>
                  <ChevronRight />
                  <b>{run.team ? t('模型交流记录', 'Discussion log') : t('接力记录', 'Relay log')}</b>
                  <small>{recordSummary(run)}</small>
                </summary>
                <div className="exchange-log">
                  {rows.map((step, i) => (i === final ? null : turn(step, i)))}
                </div>
              </details>
              {final >= 0 && turn(rows[final], final)}
            </>
          ) : (
            <div className={compare ? 'outputs parallel' + (trio ? ' web-trio' : '') : 'plain-results'}>
              {rows.map(turn)}
            </div>
          )}

          {(decision === 'pending' || decision === 'accepted') && (
            <section className="review-disposition" role="status">
              <strong>
                {t('调用已完成 · 复核稿未通过本地验收', 'Call completed · Review did not pass local checks')}
              </strong>
              {decision === 'accepted' ? (
                <p>{t('已由你采用。校验记录保持不变。', 'Accepted by you. Check results are unchanged.')}</p>
              ) : (
                <>
                  {run.reviewInput && run.steps.length === 1 && (
                    <p>
                      {t(
                        '已用完 1 次手动复核机会。不会再自动调用模型。',
                        'The one manual review retry has been used. No further calls will run automatically.',
                      )}
                    </p>
                  )}
                  <p>
                    {t(
                      '你可以修改任务或保留完整记录。明确采用后，才会把复核稿作为最终回答导出或带入追问。',
                      'Edit the task or keep the full record. Accept the review explicitly to use it for answer-only export or follow-up.',
                    )}
                  </p>
                  <button type="button" className="outline" onClick={edit}>
                    {editLabel}
                  </button>
                  {!unsaved && !run.resumedBy && (
                    <button type="button" className="outline" onClick={acceptReview}>
                      {t('仍采用复核稿', 'Accept review anyway')}
                    </button>
                  )}
                </>
              )}
            </section>
          )}
          <footer className="chat-activity">
            <div className="line conversation-bar">
              <h1>
                {ModeIcon && <ModeIcon aria-hidden />}
                {temporary && t('临时任务 · ', 'Temporary · ')}
                {runTitle(run)}
              </h1>
              {!active && (
                <div className="tools">
                  <button onClick={edit} aria-label={editLabel} title={editLabel}>
                    <Pencil />
                    <span>{editLabel}</span>
                  </button>
                  <button onClick={saveFlow} disabled={temporary} aria-label={saveLabel} title={saveLabel}>
                    <BookmarkPlus />
                    <span>{saveLabel}</span>
                  </button>
                  {output.control}
                  <button
                    disabled={output.blocked}
                    onClick={() => {
                      setExportFailure(undefined)
                      void exportRun(run, output.scope).catch(() => setExportFailure(run.id))
                    }}
                    aria-label={exportLabel}
                    title={output.notice}
                  >
                    <Download />
                    <span>{exportLabel}</span>
                  </button>
                </div>
              )}
            </div>
            {exportFailure === run.id && (
              <p className="error" role="alert">
                {t(
                  '未导出。检测到凭据或本机检查未完成，请在设置的本地存储中复查。',
                  'Export paused. Credentials detected or local check incomplete. Review in Settings → Local storage.',
                )}
              </p>
            )}
            <div className="result-summary">
              <div className="conversation-state" role="status">
                {queued !== undefined
                  ? t('排队中', 'Queued') + (queued ? ' · ' + queued : '')
                  : active
                    ? waiting
                      ? t('等待回填回复', 'Awaiting your reply')
                      : phase(run) +
                        (limit || run.mode === 'single'
                          ? ''
                          : t(' · 已完成 ', ' · Completed ') + count + ' / ' + rows.length)
                    : run.mode === 'single' && count === 1 && !run.demo
                      ? null
                      : completionLabel(run)}
                {limit &&
                  ' · ' +
                    (run.demo ? t('模拟 ', 'Simulated ') : t('讨论进度 ', 'Discussion slots ')) +
                    attempted +
                    ' / ' +
                    limit +
                    t(' 步', ' steps')}
                {active &&
                  !run.budget &&
                  !run.demo &&
                  !limit &&
                  freshCalls > 0 &&
                  ' · ' +
                    t('调用 ' + freshCalls + ' 次', freshCalls + (freshCalls === 1 ? ' call' : ' calls'))}
                {inFlight > 1 && ' · ' + inFlight + t(' 个模型并发中', ' models running')}
                {run.routing && (
                  <span>
                    {' · '}
                    {run.routing === 'direct'
                      ? t('直接作答', 'Direct task')
                      : run.routing === 'review'
                        ? t('交叉核对', 'Cross-check')
                        : t('复杂或高风险任务', 'Complex or high-impact task')}
                  </span>
                )}
                {run.demo && t(' · 离线演练（未调用模型）', ' · Offline demo (no models called)')}
              </div>
              {active && <Elapsed key={run.id} start={run.time} />}
              {answers.length >= 2 && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={open}
                  onClick={() => setDiffRun(open ? undefined : run.id)}
                >
                  <GitCompareArrows />
                  {open ? t('收起差异', 'Hide changes') : t('查看差异', 'Show changes')}
                </button>
              )}
              {run.budget && <BudgetReport summary={run.budget} limits={run.limits} />}
              {!active && <UsageSummary run={run} />}
            </div>
            {!run.demo && <ExecutionLog key={'log-' + run.id} run={run} rows={rows} />}
            {!active && !run.demo && <SendReceipt key={'receipt-' + run.id} run={run} rows={rows} />}
          </footer>
          {open && (
            <AnswerDiff key={'diff-' + run.id} answers={answers} close={() => setDiffRun(undefined)} />
          )}
        </section>
      </ChatStream>
    </div>
  )
}
