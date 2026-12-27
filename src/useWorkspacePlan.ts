import { useEffect, useRef, useState } from 'react'
import { api, type Spec } from './data'
import { language, t } from './i18n'
import type { ContextPlan } from '../shared/context-plan.mjs'
import type { PrivacyRisk } from '../shared/privacy-review.mjs'
import {
  budgetSteps,
  validateLimits,
  validateRoutes,
  type BudgetSummary,
} from '../shared/budget-controls.mjs'

export type WorkspaceExport = { path: string; kind: 'history' | 'isolated' | 'diagnostics' | 'task' }
type Preview = {
  retryReview?: { token: string; completed: number; budget: BudgetSummary; expiresAt?: number }
  retryUnavailable?: string
  exports?: WorkspaceExport[]
  stamp: string
  context: ContextPlan
  budget: BudgetSummary
  fileRisks?: { path: string; risks: PrivacyRisk[] }[]
}

// Compare the complete request so a stale response can never enable Run for
// another project, another lineup, or a changed file-sharing decision.
export function useWorkspacePlan(input?: object) {
  const result = usePlan<Preview>('workspace', input && { ...input, action: 'preview', language: language() })
  const expiry = result.plan?.retryReview?.expiresAt
  useEffect(() => {
    if (!expiry) return
    const timer = window.setTimeout(result.retry, Math.max(0, expiry - Date.now()) + 100)
    return () => window.clearTimeout(timer)
  }, [expiry])
  return result
}

export function useBudgetPlan(spec?: Spec | null, apiPrior?: Record<string, number>) {
  let invalid = false
  if (spec?.limits) {
    try {
      validateRoutes(validateLimits(spec.limits, spec.language), budgetSteps(spec), spec.language)
    } catch {
      invalid = true
    }
  }
  // Keep the local display copy of the thread out of all server requests.
  const { thread, materialCounts, ...body } = spec ?? {}
  const preview = usePlan<{
    budget: BudgetSummary
    stamp: string
    policies?: import('./ConnectionBudget').Policy[]
  }>('budget-preview', !invalid && spec?.limits ? { ...body, apiPrior } : undefined)
  return { ...preview, blocked: !!spec?.limits && (!preview.plan || preview.verifying) }
}

function usePlan<T extends { stamp: string }>(endpoint: string, input?: object) {
  const [result, setResult] = useState<{ key: string; plan?: T; error?: string }>()
  const [revision, refresh] = useState(0)
  const key = input && JSON.stringify(input)
  const verification = useRef<AbortController | null>(null)
  const [verifying, setVerifying] = useState(false)
  useEffect(() => {
    setVerifying(false)
    return () => {
      verification.current?.abort()
      verification.current = null
    }
  }, [key, revision])
  useEffect(() => {
    if (!key) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await api(endpoint, JSON.parse(key), controller.signal)
        const plan = await response.json()
        if (plan.error) throw Error(plan.error)
        if (!plan.stamp || (endpoint === 'workspace' && !plan.context) || !plan.budget)
          throw Error(t('请重启新版服务。', 'Restart the updated service.'))
        if (!controller.signal.aborted) setResult({ key, plan })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: (error as Error).message })
      }
    }, 250)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [key, revision, endpoint])
  const current = key && key === result?.key ? result : undefined
  return {
    revision,
    verifying,
    async verify() {
      if (!key || !current?.plan || verification.current) return false
      const controller = new AbortController()
      verification.current = controller
      setVerifying(true)
      try {
        const response = await api(endpoint, JSON.parse(key), controller.signal)
        const refreshed = await response.json()
        if (controller.signal.aborted) return false
        if (refreshed.error) throw Error(refreshed.error)
        if (!refreshed.budget || refreshed.stamp !== current.plan.stamp)
          throw Error(
            t(
              '模型报价或输出上限已变化。请重新检查预算后确认，本次未发送任务。',
              'Model prices or output limits changed. Recheck the budget before approving. No task was sent.',
            ),
          )
        return true
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: (error as Error).message })
        return false
      } finally {
        if (verification.current === controller) {
          verification.current = null
          setVerifying(false)
        }
      }
    },
    plan: current?.plan,
    error: current?.error,
    checking: !!key && !current,
    retry: () => {
      setResult(undefined)
      refresh((n) => n + 1)
    },
  }
}
