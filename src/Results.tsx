import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  BookmarkPlus,
  Check,
  ChevronRight,
  Copy,
  Download,
  MessagesSquare,
  Pencil,
  Square,
} from 'lucide-react'
import {
  display,
  exportRun,
  fallback,
  isWeb,
  modelName,
  runRows,
  runTitle,
  stateNames,
  type Result,
  type Run,
  type Step,
} from './data'
import { ModelLogo } from './ModelLogo'
import { WebReply, type Replies } from './Web'

function CopyButton({ text }: { text: string }) {
  const [state, set] = useState('')
  return (
    <button
      className="copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('已复制')
        } catch {
          set('请手动复制')
        }
        setTimeout(() => set(''), 1600)
      }}
    >
      {state === '已复制' ? <Check /> : <Copy />}
      {state || '复制'}
    </button>
  )
}

export function completionLabel(run: Run) {
  const results = run.results
  const done = results.filter((r) => r.status === 'done').length
  const final = results.findIndex((r) => r.final && r.status === 'done')
  if (run.tokenLimit && final >= 0) return '第 ' + (final + 1) + ' 棒完成'
  if (results.some((r) => r.status === 'stopped')) return '已停止'
  if (run.team?.live && final >= 0) {
    // An unused response slot with no new peer message is a normal end of discussion.
    const missing = results.some((r) => r.status === 'error' || (r.status === 'skipped' && !r.note))
    return missing ? '已检验 · 部分发言缺失' : '已完成检验'
  }
  if (run.team?.rounds && final >= 0 && done < results.length) return '已检验 · 部分发言缺失'
  if (run.team && final >= 0) return done === results.length ? '已完成检验' : '部分报告缺失'
  if (run.team || run.tokenLimit) return '未完成'
  return done + ' / ' + results.length + ' 完成'
}

function Prompt({ text }: { text: string }) {
  const long = text.length > 260 || text.split('\n').length > 6
  return long ? (
    <details className="user-message">
      <summary>
        原始任务<span>{text.slice(0, 100)}</span>
      </summary>
      <pre>{text}</pre>
    </details>
  ) : (
    <pre className="user-message" aria-label="原始任务">
      {text}
    </pre>
  )
}

function roleName(run: Run, index: number, item: Result) {
  if (run.team) {
    if (index === run.results.length - 1) return item.final ? '检验与汇总' : '检验'
    if (run.team.rounds) {
      if (index === 0) return item.note ? '默认讨论方向' : '主模型开场'
      return
    }
    if (index === 0) return item.note ? '默认分工' : '主模型分工'
    return '子任务 ' + index
  }
  if (run.mode === 'relay') return '第 ' + (index + 1) + ' 棒' + (item.final ? ' · 最终结果' : '')
}

function usage(item: Result, limit: number) {
  const tokens = item.outputTokens?.toLocaleString('zh-CN')
  const budget = limit.toLocaleString('zh-CN')
  return [
    tokens && '本棒输出 ' + tokens + ' Token',
    item.limitApplied ? '输出上限 ' + budget + ' Token' : '提示预算 ' + budget + ' Token',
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
  const legacy = run.mode === 'relay' && !run.tokenLimit
  const next = item.continued && run.steps[index + 1]
  return (
    <article className={'turn' + (item.final ? ' final-answer' : '') + (speaking ? ' speaking' : '')}>
      <div className="line turn-head">
        <div className="name">
          <ModelLogo model={step} />
          {speaker && <span className="speaker-id">#{speaker}</span>}
          <h3 title={display(step)}>{live ? modelName(step) : display(step)}</h3>
          {target && (
            <small className="reply-target" title={modelName(target)}>
              回复 #{item.replyTo}
            </small>
          )}
        </div>
        {speaking ? (
          <span className="speaking-status">
            <i />
            {index === 0 ? '正在开场' : index === run.results.length - 1 ? '正在检验' : '正在发言'}
          </span>
        ) : live && item.status === 'done' && item.output && !item.final ? (
          <CopyButton text={item.output} />
        ) : (
          <span className={'status ' + item.status}>{next ? '已交接' : stateNames[item.status]}</span>
        )}
      </div>
      {role && (
        <div className="turn-role">
          <b>{role}</b>
          {!!run.team?.rounds && item.final && (
            <small className="discussion-key" aria-label="发言人编号">
              {run.steps.map((s, i) => (
                <span key={i} title={display(s)}>
                  #{i + 1} {modelName(s)}
                </span>
              ))}
            </small>
          )}
          {run.tokenLimit &&
            !run.demo &&
            ['done', 'error'].includes(item.status) &&
            (item.outputTokens !== undefined ||
              item.limitApplied !== undefined ||
              item.status === 'done') && <small>{usage(item, run.tokenLimit)}</small>}
        </div>
      )}
      {legacy && <p className="role">{step.instruction || fallback(index, run.steps.length)}</p>}
      {item.assignment && <p className="turn-assignment">{item.assignment}</p>}
      {active && item.status === 'handoff' && item.webPrompt && isWeb(step.provider) && (
        <WebReply {...replies} index={index} run={run} provider={step.provider} prompt={item.webPrompt} />
      )}
      {item.status === 'running' && !live && (
        <p className="waiting">
          <i className="spinner" />
          等待结果…
        </p>
      )}
      {item.error && <p className="error">{item.error}</p>}
      {item.output && (
        <>
          <pre className="turn-text">{item.output}</pre>
          {(!live || item.final) && <CopyButton text={item.output} />}
        </>
      )}
      {(item.note || next) && (
        <div className="turn-note">
          {next && <b>交给 {modelName(next)}</b>}
          {item.note}
        </div>
      )}
    </article>
  )
}

type DiscussionProps = { run: Run; active: boolean; render: (index: number) => ReactNode }

function LiveDiscussion({ run, active, render }: DiscussionProps) {
  const feed = useRef<HTMLDivElement>(null)
  const firstPending = useRef<number | undefined>(undefined)
  const [following, setFollowing] = useState(true)
  const [showAll, setShowAll] = useState<boolean>()
  const wasActive = useRef(active)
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
  const transcript = active || !final || (showAll ?? !following)
  const skipped = new Set(
    run.results
      .filter((r) => r.status === 'skipped' && r.note && (!run.team?.callBudget || r.attempted || !final))
      .map((r) => r.note),
  )

  useLayoutEffect(() => {
    // Start a long final answer at the top unless the reader chose to stay in the discussion.
    if (wasActive.current && !active && !transcript) window.scrollTo(0, 0)
    wasActive.current = active
  }, [active, transcript])

  useEffect(() => {
    if (!active) return
    const track = () => {
      if (feed.current) setFollowing(feed.current.getBoundingClientRect().bottom <= window.innerHeight + 48)
    }
    window.addEventListener('scroll', track, { passive: true })
    return () => window.removeEventListener('scroll', track)
  }, [active])

  useLayoutEffect(() => {
    // Never pull someone away from a reply form or a passage they are reading.
    if (!active || !feed.current || !following || !window.getSelection()?.isCollapsed) return
    const changed = firstPending.current !== pending
    firstPending.current = pending
    if (pending !== undefined) {
      const form = feed.current.querySelector('.live-handoffs .turn')
      if (changed && form && !feed.current.querySelector('textarea:focus')) {
        form.scrollIntoView({ block: 'nearest' })
      }
      return
    }
    const overflow = feed.current.getBoundingClientRect().bottom - window.innerHeight + 22
    if (overflow > 0) window.scrollBy(0, overflow)
  }, [active, following, pending, run.results])

  return (
    <div className="discussion live-discussion">
      <div className="discussion-heading">
        <MessagesSquare />
        <b>实时讨论</b>
        <small>
          {spoken.length - replies} 份提案 · {replies} 条回应
        </small>
      </div>
      {!active && final && (
        <div className="discussion-tabs" role="group" aria-label="查看实时讨论">
          <button aria-pressed={!transcript} onClick={() => setShowAll(false)}>
            检验结果
          </button>
          <button aria-pressed={transcript} onClick={() => setShowAll(true)}>
            全部发言
          </button>
        </div>
      )}
      {transcript ? (
        <div className="exchange-log live-feed" ref={feed}>
          {active && !messages.length && (
            <p className="waiting">
              <i className="spinner" />
              等待主模型开场…
            </p>
          )}
          {messages.filter((i) => !handoffs.includes(i)).map(render)}
          {handoffs.length > 0 && <div className="live-handoffs">{handoffs.map(render)}</div>}
          {[...skipped].map((note) => (
            <small key={note}>{note}</small>
          ))}
        </div>
      ) : (
        <div className="discussion-final">{render(review)}</div>
      )}
      {active && !following && (
        <button
          className="live-follow"
          onClick={() => {
            const log = feed.current
            if (handoffs.length) log?.querySelector('.live-handoffs')?.scrollIntoView({ block: 'start' })
            else {
              setFollowing(true)
              log?.scrollIntoView({ block: 'end' })
            }
          }}
        >
          <ArrowDown />
          {handoffs.length ? '查看待回填' : '跟随最新发言'}
        </button>
      )}
    </div>
  )
}

function stageState(items: Result[]) {
  if (items.some((r) => r.status === 'handoff')) return '待回填'
  if (items.some((r) => r.status === 'error')) return '有错误'
  if (items.some((r) => r.status === 'skipped' || r.status === 'stopped')) return '未完成'
}

function Discussion({ run, active, render }: DiscussionProps) {
  // Follow new rounds until the reader explicitly chooses an earlier one or the whole conversation.
  const [pinned, pin] = useState<number>()
  const size = run.steps.length
  const review = run.results.length - 1
  const rounds = Math.min(3, run.team?.rounds ?? 0)
  const stages = Array.from({ length: rounds + 2 }, (_, i) => {
    const last = i === rounds + 1
    const label = last ? '检验结果' : i ? '第 ' + i + ' 轮讨论' : '初始提案'
    const short = last ? '检验' : i ? '第' + i + '轮' : '提案'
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
        <b>模型交流记录</b>
        <small>
          {done(1, size + 1)} 份提案 · {done(size + 1, review)} 条回应
        </small>
      </div>
      <div className="discussion-tabs" role="group" aria-label="按阶段查看讨论">
        {stages.map(({ i, label, short, indices, state }) => (
          <button
            key={i}
            disabled={!indices.length}
            aria-label={label}
            aria-pressed={current === i}
            aria-current={active && latest === i ? 'step' : undefined}
            title={state ? label + ' · ' + state : label}
            data-state={state}
            onClick={() => pin(active && i === latest ? undefined : i)}
          >
            <span>{label}</span>
            <span>{short}</span>
          </button>
        ))}
        <button aria-pressed={current === -1} onClick={() => pin(-1)}>
          全部
        </button>
      </div>
      {active && !started.length && (
        <p className="waiting">
          <i className="spinner" />
          等待主模型开场…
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
                {first.error || first.note || stateNames[first.status]}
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
    const plan = results[0].note ? '采用默认分工' : modelName(steps[team.lead]) + ' 分工'
    return [plan, count + ' 份报告', modelName(steps[team.reviewer]) + ' 检验'].join(' · ')
  }
  if (!run.tokenLimit) return ''
  const count = results.filter((r) => r.continued).length
  const skipped = results.filter((r) => r.status === 'skipped').length
  return [
    '每棒预算 ' + run.tokenLimit.toLocaleString('zh-CN') + ' Token',
    count ? '交接 ' + count + ' 次' : results.some((r) => r.final) && '无需交接',
    skipped > 0 && skipped + ' 棒已跳过',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function Results({
  run,
  active,
  stop,
  edit,
  saveFlow,
  ...replies
}: {
  run: Run
  active: boolean
  stop: () => void
  edit: () => void
  saveFlow: () => void
} & Replies) {
  const rows = runRows(run)
  const collaborative = !!(run.team || run.tokenLimit)
  const compare = !run.team && run.mode === 'parallel'
  const trio = rows.length === 3 && rows.every((s) => isWeb(s.provider) && s.provider !== 'museManual')
  const final = run.results.findIndex((r) => r.final && r.status === 'done')
  const waiting = run.results.some((r) => r.status === 'handoff')
  const count = run.results.filter((r) => r.status === 'done').length
  const inFlight =
    active && run.mode === 'parallel' ? run.results.filter((r) => r.status === 'running').length : 0
  const limit = run.team?.callBudget
  const attempted =
    limit &&
    run.results.filter((r) => r.attempted ?? ['running', 'handoff', 'done', 'error'].includes(r.status))
      .length
  function turn(step: Step, index: number) {
    return <Turn key={index} run={run} index={index} step={step} active={active} replies={replies} />
  }
  return (
    <div
      className={
        'conversation' + (compare ? ' compare' : '') + (active && run.team?.live ? ' live-active' : '')
      }
    >
      <div className="line conversation-bar">
        <h1>{runTitle(run)}</h1>
        {active ? (
          <button className="danger" onClick={stop}>
            <Square />
            停止执行
          </button>
        ) : (
          <div className="tools">
            <button onClick={edit}>
              <Pencil />
              重新编辑
            </button>
            <button onClick={saveFlow}>
              <BookmarkPlus />
              保存为常用组合
            </button>
            <button onClick={() => exportRun(run)}>
              <Download />
              导出
            </button>
          </div>
        )}
      </div>
      <div className="conversation-state" role="status">
        {active
          ? waiting
            ? '等待回填回复'
            : limit
              ? '正在执行'
              : '正在执行 · 已完成 ' + count + ' / ' + rows.length
          : completionLabel(run)}
        {limit && ' · ' + (run.demo ? '模拟 ' : '已用 ') + attempted + ' / ' + limit + ' 次'}
        {inFlight > 1 && ' · ' + inFlight + ' 个模型并发中'}
        {run.demo && ' · 离线演练（未调用模型）'}
      </div>
      <Prompt text={run.prompt} />
      {run.team?.live ? (
        <LiveDiscussion key={run.id} run={run} active={active} render={(i) => turn(rows[i], i)} />
      ) : run.team?.rounds ? (
        <Discussion key={run.id} run={run} active={active} render={(i) => turn(rows[i], i)} />
      ) : collaborative ? (
        <>
          <details key={run.id} className="exchange" open={active || final < 0}>
            <summary>
              <ChevronRight />
              <b>{run.team ? '模型交流记录' : '接力记录'}</b>
              <small>{recordSummary(run)}</small>
            </summary>
            <div className="exchange-log">{rows.map((step, i) => (i === final ? null : turn(step, i)))}</div>
          </details>
          {final >= 0 && turn(rows[final], final)}
        </>
      ) : (
        <div className={compare ? 'outputs parallel' + (trio ? ' web-trio' : '') : 'plain-results'}>
          {rows.map(turn)}
        </div>
      )}
    </div>
  )
}
