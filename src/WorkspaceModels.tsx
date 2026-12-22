import { useMemo, useState } from 'react'
import { Plus, Search, X } from 'lucide-react'
import { workspaceChoices } from '../shared/workspace-models.mjs'
import { sources, type Client } from './data'
import { t } from './i18n'
import { Logo, Modal } from './ui'
import type { WorkspaceProgress, WorkspaceReport } from './workspaceRun'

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
    case 'review':
      return t('检验与整合', 'Review and integration')
    case 'single':
      return t('执行任务', 'Working')
  }
}

export function ModelProgress({ steps, events }: { steps: Member[]; events: WorkspaceProgress[] }) {
  const phase = events.at(-1)?.phase
  if (!phase) return t('正在准备任务…', 'Preparing task…')
  if ((phase === 'review' || phase === 'single') && events.at(-1)?.status === 'done')
    return t('正在核对最终结果…', 'Checking the final result…')
  const done = events.filter((e) => e.status === 'done').length
  const active = events.filter((e) => e.status === 'running')
  return (
    <div className="ws-progress">
      {phaseLabel(phase)}
      {steps.length > 1 && ' · ' + done + ' / ' + (steps.length + 2)}
      {!!active.length && <small>{active.map((e) => memberName(steps[e.index])).join(t('、', ', '))}</small>}
    </div>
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
      </small>
      {reports.length > 1 && (
        <details className="ws-reports">
          <summary>{t('分工与贡献', 'Assignments and contributions')}</summary>
          {reports.slice(0, -1).map((r) => (
            <details key={r.phase + r.index} open={r.phase === 'plan'}>
              <summary>
                {phaseLabel(r.phase)} · #{r.index + 1} {memberName(r)}
                {r.usage?.inputTokens != null &&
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
