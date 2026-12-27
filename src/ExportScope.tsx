import { useState } from 'react'
import { finalAnswer } from '../shared/conversation.mjs'
import { display } from './data'
import { t } from './i18n'
import type { Run } from './data'
import './export-scope.css'

export type Scope = 'full' | 'answer'

// Bind a wider choice to one result. A new temporary result starts narrow.
export function useExportScope(run?: Run, narrow = true) {
  const [choice, set] = useState<{ id: string; scope: Scope }>()
  const scope = run && choice?.id === run.id ? choice.scope : narrow ? 'answer' : 'full'
  const blocked =
    !!run && scope === 'answer' && (run.results.some((r) => r.privacyRemoved) || !finalAnswer(run, display))
  const notice = blocked
    ? t(
        '暂无可导出的最终回答。要保留分步内容，请选择完整记录。',
        'No final answer is available. Select Full record to include intermediate steps.',
      )
    : scope === 'full'
      ? t(
          '包含任务、上文、分步回答、用量与协作依据（如有）',
          'Includes task, history, steps, usage and review evidence when present',
        )
      : t(
          '仅导出回答正文，不附加问题和历史。回答本身可能含引文。',
          'Only the answer text, without the prompt or history. Answers can contain quotations.',
        )
  const control = run && (
    <select
      className="export-scope"
      title={notice}
      aria-label={t('导出范围', 'Export scope')}
      aria-description={notice}
      value={scope}
      onChange={(e) => set({ id: run.id, scope: e.target.value === 'full' ? 'full' : 'answer' })}
    >
      <option value="answer">
        {blocked ? t('暂无最终回答', 'No final answer') : t('仅回答', 'Answers only')}
      </option>
      <option value="full">{t('完整记录（含上文）', 'Full record with history')}</option>
    </select>
  )
  return { scope, control, notice, blocked }
}
