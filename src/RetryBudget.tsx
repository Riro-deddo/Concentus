import type { ReactNode } from 'react'
import { budgetSteps } from '../shared/budget-controls.mjs'
import { BudgetControls, BudgetReport, RelayLimitPreview } from './BudgetControls'
import { ConnectionBudget, useReservations } from './ConnectionBudget'
import { type Client, type Run, type Spec, display, routeAvailable } from './data'
import type { Catalog } from './catalog'
import { t } from './i18n'
import { Modal } from './ui'
import type { useBudgetPlan } from './useWorkspacePlan'

type Retry = { spec: Spec; source: Run; stamp: string }
type Props = {
  retry: Retry
  setRetry: (value?: Retry) => void
  checkedSpec: Spec
  routeStamp: string
  budgetSupported: boolean
  budgetPlan: ReturnType<typeof useBudgetPlan>
  budgetStatus: ReactNode
  clients: Client[]
  catalog?: Catalog
  run: (spec: Spec, source: Run, pins?: Record<string, string>) => void
}

export function RetryBudget({
  retry,
  checkedSpec,
  setRetry,
  routeStamp,
  budgetSupported,
  budgetPlan,
  budgetStatus,
  clients,
  catalog,
  run,
}: Props) {
  const reservations = useReservations(
    checkedSpec,
    clients,
    retry.source.apiCalls,
    undefined,
    budgetPlan,
    retry.spec,
  )
  const offlineRoutes = !checkedSpec.demo
    ? budgetSteps(checkedSpec).filter(
        (s) =>
          !routeAvailable(
            s,
            clients.find((c) => c.id === s.provider),
          ),
      )
    : []
  return (
    <Modal title={t('确认续跑预算', 'Confirm a new budget')} close={() => setRetry(undefined)}>
      <p>
        {t(
          '上次调用可能已计费。下方额度只计算这次续跑，清空后将不再限制。',
          'Previous calls may already have been charged. These limits apply only to the new run. Clearing them removes the caps.',
        )}
      </p>
      {retry.source.budget && <BudgetReport summary={retry.source.budget} />}
      <BudgetControls
        steps={budgetSteps(checkedSpec)}
        items={reservations.rates ?? catalog?.items}
        value={retry.spec.limits}
        onChange={(limits) => setRetry({ ...retry, spec: { ...retry.spec, limits } })}
      />
      {budgetStatus}
      <ConnectionBudget
        spec={checkedSpec}
        plan={reservations}
        reservedUsd={budgetPlan.plan?.budget.reservedUsd}
        trim={(spec) => setRetry({ ...retry, spec })}
      />
      <RelayLimitPreview
        spec={checkedSpec}
        budget={budgetPlan.plan?.budget}
        items={catalog?.items}
        policies={reservations.policies}
        clients={clients}
      />
      {!!offlineRoutes.length && (
        <p className="error" role="alert">
          {t('请调整额度或重新连接以下模型。', 'Adjust the budget or reconnect these models.')}{' '}
          {offlineRoutes.map(display).join(t('、', ', '))}
        </p>
      )}
      <div className="actions confirm-actions">
        <button className="outline" onClick={() => setRetry(undefined)}>
          {t('取消', 'Cancel')}
        </button>
        <button
          className="primary"
          disabled={
            (!retry.spec.demo && retry.stamp !== routeStamp) ||
            !budgetSupported ||
            budgetPlan.blocked ||
            reservations.blocked ||
            !!offlineRoutes.length
          }
          onClick={() => void reservations.approve((pins) => run(retry.spec, retry.source, pins))}
        >
          {t('批准并继续', 'Approve and resume')}
        </button>
      </div>
      {!retry.spec.demo && retry.stamp !== routeStamp && (
        <p role="alert">
          {t('连接已更改。请取消并重新核对。', 'Connection changed. Cancel and review again.')}
        </p>
      )}
      {!budgetSupported && (
        <p role="alert">{t('请更新本地服务后再继续。', 'Update the local service to resume.')}</p>
      )}
    </Modal>
  )
}
