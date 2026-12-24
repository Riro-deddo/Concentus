import { useEffect, useState } from 'react'
import { api, type Spec } from './data'
import { language, t } from './i18n'
import type { ContextPlan } from '../shared/context-plan.mjs'
import { validateLimits, validateRoutes, type BudgetSummary } from '../shared/budget-controls.mjs'

type Preview = { stamp: string; context: ContextPlan; budget: BudgetSummary }

// Compare the complete request so a stale response can never enable Run for
// another project, another lineup, or a changed file-sharing decision.
export function useWorkspacePlan(input?: object) {
  return usePlan<Preview>('workspace', input && { ...input, action: 'preview', language: language() })
}

export function useBudgetPlan(spec?: Spec | null) {
  let invalid = false
  if (spec?.limits) {
    try {
      validateRoutes(
        validateLimits(spec.limits, spec.language),
        spec.steps.slice(spec.resume?.length ?? 0),
        spec.language,
      )
    } catch {
      invalid = true
    }
  }
  // Keep the local display copy of the thread out of all server requests.
  const { thread, ...body } = spec ?? {}
  const preview = usePlan<{ budget: BudgetSummary }>(
    'budget-preview',
    !invalid && spec?.limits ? body : undefined,
  )
  return { ...preview, blocked: !!spec?.limits && !preview.plan }
}

function usePlan<T>(endpoint: string, input?: object) {
  const [result, setResult] = useState<{ key: string; plan?: T; error?: string }>()
  const [revision, refresh] = useState(0)
  const key = input && JSON.stringify(input)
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
        if ((endpoint === 'workspace' && (!plan.stamp || !plan.context)) || !plan.budget)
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
    plan: current?.plan,
    error: current?.error,
    checking: !!key && !current,
    retry: () => {
      setResult(undefined)
      refresh((n) => n + 1)
    },
  }
}
