import { autoDescription, autoPlan } from '../shared/auto-plan.mjs'
import { routingContext } from './modelProfiles'
import { t } from './i18n'
import { currentMode, executionModes } from './ModeSelect'
import { onDemand } from './onDemand'
import type { Draft } from './Composer'
import type { Slot } from './data'

const AdvancedRoles = onDemand(() => import('./TaskControls').then((m) => m.AdvancedRoles))

export function Roles({
  draft,
  steps,
  patch,
  choose,
}: {
  draft: Draft
  steps: Slot[]
  patch: (change: Partial<Draft>) => void
  choose: () => void
}) {
  const mode = currentMode(draft)
  if (mode === 'auto') {
    const plan = autoPlan(draft, routingContext(draft))
    return (
      <small className="mode-description" aria-live="polite">
        {draft.prompt.trim() && steps.length
          ? autoDescription(plan, t)
          : t(
              '根据任务和本机记录从候选中选择，发送前可核对。',
              'Uses the task and local performance to choose among your candidates.',
            )}
      </small>
    )
  }
  if (mode === 'single' || mode === 'compare') {
    const hint = executionModes().find(([key]) => key === mode)![3]
    return (
      <small className="mode-description" aria-live="polite">
        {hint}
      </small>
    )
  }
  if (steps.length < 2)
    return (
      <button className="text" onClick={choose}>
        {t('请选择至少两个模型', 'Choose at least two models')}
      </button>
    )
  return <AdvancedRoles draft={draft} steps={steps} patch={patch} choose={choose} />
}
