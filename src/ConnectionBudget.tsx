import { connectionPlan } from '../shared/connection-plan.mjs'
import { sources, type Client, type Provider, type Spec, type Step } from './data'
import { t } from './i18n'

export function planConnections(spec: Spec, clients: Client[]) {
  const status = new Map(clients.map((client) => [client.id, client.apiStatus]))
  const plan = connectionPlan(spec, (id) => (spec.demo ? Infinity : (status.get(id)?.maxCalls ?? Infinity)))
  const blocked = [...plan.routes.values()].some((route) => route.required > route.left)
  return { ...plan, blocked, status }
}

type Props = {
  spec: Spec
  plan: ReturnType<typeof planConnections>
  reservedUsd?: number
  backup?: Step
  trim: (spec: Spec) => void
}

export function ConnectionBudget({ spec, plan, reservedUsd, backup, trim }: Props) {
  const { team } = spec
  const { routes, required, maximum, status, blocked } = plan
  if (spec.demo || (!team && spec.steps.length === 1 && !backup && !blocked)) return null
  const ids = new Set<Provider>(routes.keys())
  if (backup) ids.add(backup.provider)
  const optional = maximum - required.length + (backup ? 1 : 0)
  const reduced = [...routes.values()].some((entry) => entry.capacity < Math.min(plan.slots, entry.optional))
  return (
    <section
      className="budget-control connection-budget"
      aria-label={t('按连接预留', 'Connection reservations')}
    >
      <div>
        <strong>{t('按连接预留', 'Connection reservations')}</strong>
        <span>
          {t(
            '必需 ' + required.length + ' 次 · 可选最多 ' + optional + ' 次',
            required.length + ' required · up to ' + optional + ' optional',
          )}
        </span>
      </div>
      {[...ids].map((id) => {
        const {
          required = 0,
          review = 0,
          capacity = 0,
          left = status.get(id)?.maxCalls ?? Infinity,
        } = routes.get(id) ?? {}
        const limit = Math.min(
          spec.limits?.outputTokens ?? Infinity,
          status.get(id)?.maxOutput ?? Infinity,
          spec.tokenLimit ?? Infinity,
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
              {Number.isFinite(limit)
                ? t('每次输出 ≤ ' + limit + ' Token', 'Output ≤ ' + limit + ' tokens per call') + ' · '
                : ''}
              {price === undefined
                ? t('金额未知', 'Cost unknown')
                : t('最多预留 $', 'Reserve up to $') + price}
            </small>
          </div>
        )
      })}
      {blocked ? (
        <div role="alert" className="budget-warning">
          {t(
            '剩余次数不足以完成必需步骤。请返回调整模型或连接限额。',
            'Required calls exceed a connection limit. Adjust your selection or limits first.',
          )}
        </div>
      ) : (
        team?.live && (
          <footer>
            <span>
              {reduced
                ? t('已缩减可选讨论，优先保留终审。', 'Optional discussion reduced to protect final review.')
                : t(
                    '各连接共用任务总上限，优先保留终审。',
                    'Connections share the task cap. Final review comes first.',
                  )}
            </span>
            {optional > 0 && !spec.resumeTeam && (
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
