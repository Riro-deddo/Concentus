import { useEffect, useRef, useState } from 'react'
import { connectionPlan } from '../shared/connection-plan.mjs'
import {
  api,
  fromList,
  isCloud,
  isWeb,
  sources,
  type Client,
  type Provider,
  type Spec,
  type Step,
} from './data'
import type { useBudgetPlan } from './useWorkspacePlan'
import { t } from './i18n'

export type Policy = {
  outputLimit?: number
  source?: 'relay' | 'task' | 'catalog' | 'connection' | 'default'
  nano?: string
  rate?: { router: string; context: number; inputPrice: number; outputPrice: number }
}

export function planConnections(
  spec: Spec,
  clients: Client[],
  prior?: Record<string, number>,
  policies?: Policy[],
) {
  const status = new Map(clients.map((client) => [client.id, client.apiStatus]))
  const plan = connectionPlan(
    spec,
    (id) => (spec.demo ? Infinity : Math.max(0, (status.get(id)?.maxCalls ?? Infinity) - (prior?.[id] ?? 0))),
    policies,
  )
  const blocked =
    plan.blockedAt !== undefined || [...plan.routes.values()].some((route) => route.required > route.left)
  const indices = new Set([...plan.required, ...plan.optional].map((call) => call.index))
  return { ...plan, blocked, status, policies, indices }
}

// Request only provider/model pairs. A catalog cap can differ between two
// models using the same key. Never send prompts or attachments for this view.
export function useReservations(
  spec: Spec,
  clients: Client[],
  prior?: Record<string, number>,
  backup?: Step,
  approval?: ReturnType<typeof useBudgetPlan>,
  reviewSpec = spec,
) {
  type Pins = Record<string, string>
  type Reply = { key: string; policies?: Policy[]; pins?: Pins; error?: string; changed?: boolean }
  const [reply, setReply] = useState<Reply>()
  const [revision, retry] = useState(0)
  const [checking, setChecking] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const offset = spec.resume?.length ?? 0
  const active = [...spec.steps.slice(offset), ...(backup ? [backup] : [])]
  const initial = planConnections(spec, clients, prior)
  const { indices } = initial
  if (backup) indices.add(spec.steps.length)
  const priced = (step: Step, i: number) => step.provider === 'openrouter' && indices.has(offset + i)
  const steps = active.filter(priced)
  const approved = approval?.plan?.policies
  const invalid = !!spec.tokenLimit && (spec.limits?.outputTokens ?? Infinity) < 256
  const needsPolicy =
    !invalid &&
    !approved &&
    !spec.demo &&
    steps.length > 0 &&
    (spec.limits?.usd !== undefined ||
      spec.tokenLimit ||
      spec.limits?.outputTokens ||
      clients.find((c) => c.id === 'openrouter')?.apiStatus?.maxOutput)
  const body =
    needsPolicy &&
    JSON.stringify({
      language: spec.language,
      limits: spec.limits,
      tokenLimit: spec.tokenLimit,
      steps: steps.map(({ provider, model }) => ({ provider, model })),
    })
  const key =
    body &&
    JSON.stringify([
      body,
      active.map(priced),
      offset,
      revision,
      approval?.revision,
      clients.find((c) => c.id === 'openrouter')?.apiStatus?.revision,
    ])
  async function request(signal: AbortSignal): Promise<Reply> {
    if (!body || !key) throw Error()
    const response = await api('connection-plan', JSON.parse(body), signal)
    const { policies, pins } = await response.json()
    if (
      !Array.isArray(policies) ||
      policies.length !== steps.length ||
      steps.some((s) => typeof pins?.[s.model] !== 'string')
    )
      throw Error(t('请更新本地服务。', 'Restart the updated local service.'))
    let index = 0
    return {
      key,
      pins,
      policies: [...Array(offset), ...active.map((s, i) => (priced(s, i) ? policies[index++] : {}))],
    }
  }
  useEffect(() => {
    setChecking(false)
    if (!key || !body) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const next = await request(controller.signal)
        if (!controller.signal.aborted) setReply(next)
      } catch (e) {
        if (!controller.signal.aborted) setReply({ key, error: (e as Error).message })
      }
    }, 90)
    return () => {
      clearTimeout(timer)
      controller.abort()
      pending.current?.abort()
      pending.current = null
    }
  }, [key, body])
  const current = key && key === reply?.key ? reply : undefined
  const policies =
    approved ??
    current?.policies ??
    (!steps.length && spec.tokenLimit && spec.limits?.usd !== undefined ? [] : undefined)
  const priorCaps = useRef<{ lineup: string; policies: Policy[] } | null>(null)
  const lineup = JSON.stringify([
    offset,
    active.map((s) => [s.provider, s.model]),
    spec.tokenLimit,
    spec.limits,
  ])
  const [diff, setDiff] = useState<{ lineup: string; changes: string[] }>()
  useEffect(() => {
    setDiff(undefined)
    priorCaps.current = null
  }, [lineup])
  useEffect(() => {
    if (!policies?.length) return
    const old = priorCaps.current
    if (old?.lineup === lineup) {
      const changes = policies.flatMap((p, i) => {
        const before = old.policies[i]?.outputLimit
        return before && p?.outputLimit && before !== p.outputLimit
          ? ['#' + (i + 1) + ' · ' + before + ' → ' + p.outputLimit + ' Token']
          : []
      })
      if (changes.length) setDiff({ lineup, changes })
    }
    priorCaps.current = { lineup, policies }
  }, [policies, lineup])
  // Explicit budgets already verify the complete stamped plan in run().
  // Implicit caps get a second metadata-only check before leaving the dialog.
  const latest = useRef(reviewSpec)
  latest.current = reviewSpec
  async function approve(send: (pins?: Pins) => void) {
    if (!key || approved) return send()
    if (pending.current || !current?.pins) return
    const ctrl = new AbortController()
    pending.current = ctrl
    setChecking(true)
    try {
      const next = await request(ctrl.signal)
      if (ctrl.signal.aborted || (approval && latest.current !== reviewSpec)) return
      if (
        JSON.stringify(next.pins) !== JSON.stringify(current.pins) ||
        JSON.stringify(next.policies) !== JSON.stringify(current.policies)
      )
        setReply({ ...next, changed: true })
      else send(current.pins)
    } catch (error) {
      if (!ctrl.signal.aborted) setReply({ key, error: (error as Error).message })
    } finally {
      if (pending.current === ctrl) {
        pending.current = null
        setChecking(false)
      }
    }
  }
  const plan = policies ? planConnections(spec, clients, prior, policies) : initial
  return {
    ...plan,
    indices,
    pending: checking || (!!key && !current),
    approve,
    invalid,
    changed: current?.changed,
    rates: policies?.flatMap((p) => (p?.rate ? [p.rate] : [])),
    changes: diff?.lineup === lineup && policies ? diff.changes : [],
    error: current?.error,
    retry: () => retry((n) => n + 1),
    blocked: invalid || checking || plan.blocked || (!!key && !current?.policies),
  }
}

export function resumeBlock(plan: ReturnType<typeof planConnections>) {
  const hit = [...plan.routes].find(([, entry]) => entry.required > entry.left)
  if (!hit)
    return plan.blockedAt === undefined
      ? undefined
      : t(
          '第 ' + (plan.blockedAt + 1) + ' 棒的额度不足，请先调整连接限额。',
          'Insufficient allowance for step ' + (plan.blockedAt + 1) + '. Adjust the connection limit first.',
        )
  const [id, { required, left }] = hit
  return (
    sources[id].name +
    ' · ' +
    t(
      '需要 ' + required + ' 次，剩余 ' + left + ' 次。调整连接限额前，原断点将保留。',
      'Required ' +
        required +
        ', remaining ' +
        left +
        '. Adjust the connection limit. Your checkpoint stays intact.',
    )
  )
}

type Props = {
  spec: Spec
  plan: ReturnType<typeof useReservations>
  reservedUsd?: number
  backup?: Step
  trim: (spec: Spec) => void
}

export function ConnectionBudget({ spec, plan, reservedUsd, backup, trim }: Props) {
  const { team } = spec
  const { routes, required, maximum, status, blocked } = plan
  if (
    spec.demo ||
    (!team &&
      spec.steps.length === 1 &&
      !spec.tokenLimit &&
      !backup &&
      !blocked &&
      !plan.policies &&
      !status.get(spec.steps[0].provider)?.maxOutput)
  )
    return null
  const ids = new Set<Provider>(routes.keys())
  if (backup) ids.add(backup.provider)
  const optional = Math.max(0, maximum - required.length) + (backup ? 1 : 0)
  const offset = spec.resume?.length ?? 0
  const all = [...spec.steps, ...(backup ? [backup] : [])]
  const reasons = {
    catalog: t('模型目录', 'model catalog'),
    task: t('任务', 'task'),
    connection: t('连接', 'connection'),
    relay: t('接力', 'relay'),
    default: t('默认上限', 'default'),
  }
  const reduced = [...routes.values()].some((entry) => entry.capacity < Math.min(plan.slots, entry.optional))
  return (
    <section className="connection-budget" aria-label={t('按连接预留', 'Connection reservations')}>
      <div>
        <strong>{t('按连接预留', 'Connection reservations')}</strong>
        <span>
          {t(
            '必需 ' + required.length + ' 次 · 可选最多 ' + optional + ' 次',
            required.length + ' required · up to ' + optional + ' optional',
          )}
        </span>
      </div>
      {(plan.changed || !!plan.changes?.length) && (
        <p className="budget-warning" role="status">
          {t('报价或上限已更新，请核对后确认。', 'Pricing or limits updated. Review before confirming.')}{' '}
          {plan.changes?.join(' · ')}
        </p>
      )}
      {[...ids].map((id) => {
        const {
          required = 0,
          review = 0,
          capacity = 0,
          left = status.get(id)?.maxCalls ?? Infinity,
        } = routes.get(id) ?? {}
        const ceiling = Math.min(
          spec.limits?.outputTokens ?? Infinity,
          status.get(id)?.maxOutput ?? Infinity,
          spec.tokenLimit ?? Infinity,
          (id === 'anthropic' || id === 'bedrock') &&
            status.get(id)?.maxOutput &&
            !spec.limits?.outputTokens &&
            !spec.tokenLimit
            ? 8192
            : Infinity,
        )
        const extra = capacity + (backup?.provider === id ? 1 : 0)
        const price =
          id === 'ollama'
            ? 0
            : id === 'openrouter' && spec.limits?.usd !== undefined
              ? reservedUsd
              : undefined
        return (
          <div key={id} className={required > left ? 'budget-warning' : undefined}>
            <b>{sources[id].name}</b>
            <span>
              {Number.isFinite(left)
                ? t('剩余 ' + left + ' 次', left + ' left')
                : t('未设次数上限', 'No call cap')}
              {' · '}
              {t('必需 ' + required, required + ' required')}
              {!!review && t('（含终审 1 次）', ' (incl. final review)')}
              {' · '}
              {t('可选 ≤ ' + extra, 'Optional ≤ ' + extra)}
            </span>
            <small>
              {status.get(id)?.maxOutput
                ? t('连接上限 ', 'Connection cap · ') + status.get(id)!.maxOutput + ' Token · '
                : ''}
              {price === undefined
                ? t('金额未知', 'Cost unknown')
                : t('最多预留 $', 'Reserve up to $') + price}
            </small>
            {all.map((step, i) => {
              if (plan.invalid || !plan.indices.has(i) || step.provider !== id) return null
              const policy = plan.policies?.[i]
              const limit = policy?.outputLimit ?? ceiling
              if (!Number.isFinite(limit) || (id === 'openrouter' && !policy)) return null
              const hard = isCloud(id) || fromList(id)
              const reason =
                policy?.source === 'relay' &&
                limit === spec.limits?.outputTokens &&
                limit < (spec.tokenLimit ?? Infinity)
                  ? 'task'
                  : (policy?.source ??
                    (limit === spec.tokenLimit
                      ? 'relay'
                      : limit === spec.limits?.outputTokens
                        ? 'task'
                        : limit === status.get(id)?.maxOutput
                          ? 'connection'
                          : 'default'))
              return (
                <small key={i} className="model-cap">
                  {t('模型 #', 'Model #')}
                  {i + 1} ·{' '}
                  {hard
                    ? t('生效上限 ', 'Effective cap · ')
                    : isWeb(id)
                      ? t('手动交接，目标 ', 'Manual handoff target · ')
                      : t('提示预算，可能超过 ', 'Prompt target, may exceed ')}
                  {limit} Token · {reasons[reason]}
                </small>
              )
            })}
          </div>
        )
      })}
      {plan.pending && <small role="status">{t('核对模型上限…', 'Checking model caps…')}</small>}
      {plan.error && (
        <p className="error" role="alert">
          {plan.error}{' '}
          <button type="button" className="text" onClick={plan.retry}>
            {t('重新检查', 'Check again')}
          </button>
        </p>
      )}
      {plan.blockedAt !== undefined ? (
        <footer>
          <span className="budget-warning" role="alert">
            {t('第 ' + (plan.blockedAt + 1) + ' 棒', 'Step ' + (plan.blockedAt + 1))} ·{' '}
            {sources[spec.steps[plan.blockedAt].provider].name} ·{' '}
            {plan.reason === 'connection'
              ? t('连接次数不足', 'Connection cap reached')
              : plan.reason === 'usd'
                ? t('金额不足', 'USD limit reached')
                : t('任务次数不足', 'Task call cap reached')}
          </span>
          <span>
            {t('完整接力 ', 'Full relay · ')}
            {spec.steps.length - offset}
            {t(' 次', ' calls')}
            {plan.fullUsd !== undefined && ' · $' + plan.fullUsd}
            {' / '}
            {t('按顺序可执行 ', 'Reachable · ')}
            {maximum}
            {t(' 次', ' calls')}
            {plan.prefixUsd !== undefined && ' · $' + plan.prefixUsd}
          </span>
          {!!maximum && (
            <button
              type="button"
              className="outline relay-prefix"
              disabled={plan.pending || plan.invalid}
              onClick={() =>
                trim({
                  ...spec,
                  relayPrefix: true,
                  steps: spec.steps.slice(0, offset + maximum),
                  materialCounts: spec.materialCounts?.slice(0, offset + maximum + 1),
                })
              }
            >
              {t('仅保留前 ' + maximum + ' 棒并重新核对', 'Review only the first ' + maximum + ' steps')}
            </button>
          )}
        </footer>
      ) : resumeBlock(plan) ? (
        <p role="alert" className="budget-warning">
          {t(
            '剩余次数不足以完成必需步骤。请返回调整模型或连接限额。',
            'Required calls exceed a connection limit. Adjust your selection or limits first.',
          )}
        </p>
      ) : (
        team?.live &&
        !spec.resumeTeam && (
          <footer>
            <span>
              {reduced
                ? t('已缩减可选讨论，优先保留终审。', 'Optional discussion reduced to protect final review.')
                : t(
                    '各连接共用任务总上限，优先保留终审。',
                    'Connections share the task cap. Final review comes first.',
                  )}
            </span>
            {optional > 0 && (
              <button
                type="button"
                className="outline"
                onClick={() => trim({ ...spec, team: { ...team, callBudget: spec.steps.length + 2 } })}
              >
                {t('仅保留必需步骤', 'Keep required steps only')}
              </button>
            )}
          </footer>
        )
      )}
    </section>
  )
}
