import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Plus, Search, X } from 'lucide-react'
import { workspaceChoices } from '../shared/workspace-models.mjs'
import { sources, type Client } from './data'
import { t } from './i18n'
import { Logo, Modal } from './ui'
import type { WorkspaceProgress, WorkspaceReport, workspaceProgress } from './workspaceRun'

type Member = ReturnType<typeof workspaceChoices>[number]
type Lineup = { steps: Member[]; lead: number; reviewer: number }
const key = (m: Member) => m.provider + ':' + m.model
export const memberName = (m: Member) =>
  sources[m.provider].name + ' · ' + (m.model || t('默认模型', 'Default'))

function toggle(current: Lineup, member: Member): Lineup {
  const index = current.steps.findIndex((m) => key(m) === key(member))
  if (index < 0) return { ...current, steps: [...current.steps, member] }
  const steps = current.steps.filter((_, i) => i !== index)
  // Never promote a different member into a vacated role without a choice.
  const shift = (i: number) => (i === index ? -1 : i > index ? i - 1 : i)
  return steps.length < 2
    ? { steps, lead: 0, reviewer: 0 }
    : { steps, lead: shift(current.lead), reviewer: shift(current.reviewer) }
}

export function useWorkspaceModels(clients: Client[]) {
  const choices = useMemo(() => workspaceChoices(clients), [clients])
  const available = useMemo(() => new Set(choices.map(key)), [choices])
  const [lineup, change] = useState<Lineup>({ steps: [], lead: 0, reviewer: 0 })
  const { steps, lead, reviewer } = lineup
  const missing = steps.filter((m) => !available.has(key(m)))
  const team = steps.length > 1 ? { lead, reviewer } : undefined
  const ready = !!steps.length && !missing.length && lead >= 0 && reviewer >= 0
  return { steps, team, ready, choices, missing, change }
}

type Props = {
  models: ReturnType<typeof useWorkspaceModels>
  disabled: boolean
  connect: () => void
}

export function WorkspaceModels({ models, disabled, connect }: Props) {
  const { steps, team, choices, missing, change } = models
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const chosen = new Set(steps.map(key))
  const needle = query.trim().toLowerCase()
  const matches = picking
    ? [...missing, ...choices].filter((m) => !needle || memberName(m).toLowerCase().includes(needle))
    : []
  const select = (m: Member) => change((current) => toggle(current, m))
  const title = t('选择模型', 'Choose models')
  const hint = t(
    '可选择多个已验证的模型。若新模型未列出，请先在「新建任务」中成功调用一次。',
    'Select one or more verified models. If a new model is missing, run it successfully in New task first.',
  )
  function role(which: 'lead' | 'reviewer', label: string) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={team?.[which]}
          disabled={disabled}
          onChange={(e) => {
            const index = Number(e.target.value)
            change((current) => ({ ...current, [which]: index }))
          }}
        >
          {team?.[which] === -1 && (
            <option value={-1} disabled>
              {t('请重新选择', 'Choose again')}
            </option>
          )}
          {steps.map((m, i) => (
            <option value={i} key={key(m)} disabled={missing.includes(m)}>
              #{i + 1} {memberName(m)}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <>
      <div className="ws-members" role="group" aria-label={t('参与模型', 'Participating models')}>
        {steps.map((m, i) => (
          <span key={key(m)} className={missing.includes(m) ? 'error' : undefined}>
            <Logo id={m.provider} />
            <span>
              {team && '#' + (i + 1) + ' '}
              {memberName(m)}
              {missing.includes(m) && t('（不可用）', ' (unavailable)')}
            </span>
            <button
              disabled={disabled}
              aria-label={t('移除 ', 'Remove ') + memberName(m)}
              onClick={() => select(m)}
            >
              <X />
            </button>
          </span>
        ))}
        <button
          className="text"
          aria-haspopup="dialog"
          disabled={disabled}
          onClick={() => {
            setQuery('')
            setPicking(true)
          }}
        >
          <Plus />
          {title}
        </button>
      </div>
      {team && (
        <div className="ws-roles">
          {role('lead', t('主模型', 'Lead model'))}
          {role('reviewer', t('检验模型', 'Reviewer'))}
        </div>
      )}
      {!choices.length && <small>{hint}</small>}
      {(!choices.length || !!missing.length) && (
        <button className="text" disabled={disabled} onClick={connect}>
          {t('管理模型连接', 'Manage connections')}
        </button>
      )}
      {picking && (
        <Modal title={title} close={() => setPicking(false)}>
          <label className="ws-search">
            <Search />
            <input
              type="search"
              autoComplete="off"
              placeholder={t('搜索模型或服务商', 'Search models or providers')}
              aria-label={t('搜索模型', 'Search models')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="ws-options">
            {matches.map((m) => (
              <label key={key(m)}>
                <input
                  type="checkbox"
                  aria-label={memberName(m)}
                  checked={chosen.has(key(m))}
                  disabled={disabled}
                  onChange={() => select(m)}
                />
                <Logo id={m.provider} />
                <span>
                  {memberName(m)}
                  {missing.includes(m) && t('（不可用）', ' (unavailable)')}
                </span>
              </label>
            ))}
            {!matches.length && <small>{t('没有匹配的模型', 'No matching models')}</small>}
          </div>
          <small>{hint}</small>
          <div className="actions ws-picker-actions">
            <button
              className="text left"
              onClick={() => {
                setPicking(false)
                connect()
              }}
            >
              {t('管理模型连接', 'Manage connections')}
            </button>
            <small>
              {t('已选 ', 'Selected ')}
              {steps.length}
            </small>
            <button className="primary" onClick={() => setPicking(false)}>
              {t('完成', 'Done')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

function phaseLabel(phase: WorkspaceProgress['phase']) {
  switch (phase) {
    case 'plan':
      return t('分工', 'Planning')
    case 'develop':
      return t('协作', 'Contributions')
    case 'peer':
      return t('交叉审阅', 'Peer review')
    case 'review':
      return t('检验与整合', 'Review and integration')
    case 'single':
      return t('执行任务', 'Working')
  }
}

function callLabel(call: WorkspaceProgress | WorkspaceReport, member: Member) {
  if (call.local) return t('本地分工', 'Local assignments')
  return phaseLabel(call.phase) + ' · #' + (call.index + 1) + ' ' + memberName(member)
}

function stats({ elapsedMs, checks, local }: WorkspaceProgress | WorkspaceReport) {
  if (local) return ''
  const parts = []
  if (elapsedMs != null) parts.push((elapsedMs / 1000).toFixed(1) + ' s')
  if (checks != null)
    parts.push(
      checks === 0 ? t('初检无提示', 'No flags') : t('初检提示 ' + checks + ' 处', 'Flags · ' + checks),
    )
  return parts.length ? ' · ' + parts.join(' · ') : ''
}

function Timer({ start }: { start: number }) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(performance.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return <span> · {Math.floor((now - start) / 1000)} s</span>
}

// Preview only the human-readable fields while a plan or file response is still incomplete.
function preview(text: string) {
  if (!/^\s*(?:```(?:json)?\s*)?\{/i.test(text)) return text
  const lines: string[] = []
  const fields = /"(summary|task|path|content|find|replace)"\s*:\s*"((?:[^"\\]|\\.)*)/g
  for (const [, field, content] of text.matchAll(fields)) {
    let value = content
    try {
      value = JSON.parse('"' + content + '"')
    } catch {
      // A partial escape can be completed by the next chunk.
    }
    const prefix = field === 'task' ? '• ' : field === 'find' ? '− ' : field === 'replace' ? '+ ' : ''
    if (value) lines.push(prefix + value)
  }
  if (lines.length) return lines.join('\n')
  if (/"[^"]+"\s*:/.test(text) && !/"(tasks|files|summary)"\s*:/.test(text)) return text
  return t('正在接收内容…', 'Receiving output…')
}

const LiveCall = memo(function LiveCall({ call, member }: { call: WorkspaceProgress; member: Member }) {
  const output = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  const running = call.status === 'running'
  useEffect(() => {
    const el = output.current
    if (el && running && follow.current) el.scrollTop = el.scrollHeight
  }, [call.text, running])
  const label = (
    <>
      {callLabel(call, member)}
      <span className={running ? 'ws-running' : 'ws-finished'}>
        {running ? <Timer start={call.started} /> : ' · ' + t('已完成', 'Done') + stats(call)}
      </span>
    </>
  )
  if (!call.text) return <div>{label}</div>
  return (
    <details open={running}>
      <summary>{label}</summary>
      <pre
        ref={output}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20
        }}
      >
        {preview(call.text)}
      </pre>
    </details>
  )
})

type ProgressProps = {
  steps: Member[]
  queuePosition?: number
  progress: ReturnType<typeof workspaceProgress>
  calls: number
  stop: ReactNode
}

export function ModelProgress({ steps, progress, calls, stop, queuePosition }: ProgressProps) {
  const events = useSyncExternalStore(progress.subscribe, progress.snapshot)
  const last = events.at(-1)
  const final = (last?.phase === 'review' || last?.phase === 'single') && last.status === 'done'
  const done = events.filter((e) => !e.local && e.status === 'done').length
  return (
    <>
      <div role="status" className="ws-row">
        <i className="spinner" />
        <div className="ws-progress">
          {queuePosition
            ? t('排队中 · 第 ' + queuePosition + ' 位', 'Queued · Position ' + queuePosition)
            : !last || last.local
              ? t('正在准备任务…', 'Preparing task…')
              : final
                ? t('正在核对最终结果…', 'Checking the final result…')
                : phaseLabel(last.phase)}
          {steps.length > 1 && ' · ' + done + ' / ' + calls}
        </div>
        {!final && stop}
      </div>
      {!!events.length && (
        <div className="ws-live">
          {events.map((call) => (
            <LiveCall key={call.phase + call.index} call={call} member={steps[call.index]} />
          ))}
        </div>
      )}
    </>
  )
}

export function ModelReports({ reports }: { reports: WorkspaceReport[] }) {
  const last = reports.at(-1)
  if (!last) return null
  return (
    <>
      <small className="ws-byline">
        <Logo id={last.provider} />
        {last.phase === 'review' && t('检验模型 ', 'Reviewer ')}
        {memberName(last)}
        {stats(last)}
      </small>
      {reports.length > 1 && (
        <details className="ws-reports">
          <summary>{t('分工与贡献', 'Assignments and contributions')}</summary>
          {reports.slice(0, -1).map((r) => (
            <details key={r.phase + r.index} open={r.phase === 'plan'}>
              <summary>
                {callLabel(r, r)}
                {r.carried && t(' · 已沿用', ' · Reused')}
                {stats(r)}
                {!r.local &&
                  r.usage?.inputTokens != null &&
                  r.usage.outputTokens != null &&
                  ' · ' + (r.usage.inputTokens + r.usage.outputTokens) + ' Tokens'}
              </summary>
              <pre>{r.summary}</pre>
            </details>
          ))}
        </details>
      )}
    </>
  )
}
