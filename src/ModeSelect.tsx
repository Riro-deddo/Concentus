import { Columns2, MessagesSquare, Star, Network, WandSparkles } from 'lucide-react'
import { t } from './i18n'
import type { Draft } from './Composer'

type Selection = Pick<Draft, 'mode' | 'compare' | 'auto'>

export function executionModes() {
  return [
    ['single', t('单模型', 'Single'), Star, t('交给一个模型独立完成', 'One model handles the task.')],
    [
      'parallel',
      t('并行协作', 'Team'),
      MessagesSquare,
      t('各自提案，互相讨论，由指定模型检验汇总', 'Discuss proposals, then review the result.'),
    ],
    [
      'compare',
      t('并行对比', 'Compare'),
      Columns2,
      t('同一任务分别作答，保留各自的结果', 'Compare independent answers.'),
    ],
    [
      'relay',
      t('模型接力', 'Relay'),
      Network,
      t('接近每棒 Token 预算且未完成时再交接', 'Hand off unfinished work near the token limit.'),
    ],
    [
      'auto',
      t('自动', 'Auto'),
      WandSparkles,
      t('按任务难度从已选模型中安排人选', 'Choose from selected models by task complexity.'),
    ],
  ] as const
}

export function currentMode(draft: Selection) {
  if (draft.auto) return 'auto'
  return draft.mode === 'parallel' && draft.compare ? 'compare' : draft.mode
}

export function ModeSelect({
  draft,
  change,
  compact = false,
}: {
  draft: Selection
  change: (next: ReturnType<typeof executionModes>[number][0]) => void
  compact?: boolean
}) {
  const current = currentMode(draft)
  return (
    <div
      className={compact ? 'combo-modes' : 'mode-switch'}
      role="group"
      aria-label={t('执行模式', 'Run mode')}
    >
      {executionModes().map(([id, label, Icon, description]) => (
        <button
          key={id}
          type="button"
          title={description}
          aria-pressed={current === id}
          onClick={() => {
            if (current !== id) change(id)
          }}
        >
          <Icon aria-hidden />
          {label}
        </button>
      ))}
    </div>
  )
}
