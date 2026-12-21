import { useState } from 'react'
import { BookmarkPlus, Check, ChevronRight, Copy, Download, Pencil, Square } from 'lucide-react'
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
    if (index === 0) return item.note ? '默认分工' : '主模型分工'
    if (index === run.steps.length + 1) return item.final ? '检验与汇总' : '检验'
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
  const legacy = run.mode === 'relay' && !run.tokenLimit
  const next = item.continued && run.steps[index + 1]
  return (
    <article className={'turn' + (item.final ? ' final-answer' : '')}>
      <div className="line turn-head">
        <div className="name">
          <ModelLogo model={step} />
          <h3>{display(step)}</h3>
        </div>
        <span className={'status ' + item.status}>{next ? '已交接' : stateNames[item.status]}</span>
      </div>
      {role && (
        <div className="turn-role">
          <b>{role}</b>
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
      {item.status === 'running' && (
        <p className="waiting">
          <i className="spinner" />
          等待结果…
        </p>
      )}
      {item.error && <p className="error">{item.error}</p>}
      {item.output && (
        <>
          <pre className="turn-text">{item.output}</pre>
          <CopyButton text={item.output} />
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
  function turn(step: Step, index: number) {
    return <Turn key={index} run={run} index={index} step={step} active={active} replies={replies} />
  }
  return (
    <div className={'conversation' + (compare ? ' compare' : '')}>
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
            : '正在执行 · 已完成 ' + count + ' / ' + rows.length
          : completionLabel(run)}
        {run.demo && ' · 离线演练（未调用模型）'}
      </div>
      <Prompt text={run.prompt} />
      {collaborative ? (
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
