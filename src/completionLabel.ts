import { t } from './i18n'
import type { Run } from './data'
import { skippedAfterQuietRound } from '../shared/team-checkpoint.mjs'

export function completionLabel(run: Run) {
  if (run.resumedBy) return t('已续跑', 'Resumed')
  if (run.interrupted) return t('未完成', 'Interrupted')
  const results = run.results
  const done = results.filter((r) => r.status === 'done').length
  const final = results.findIndex((r) => r.final && r.status === 'done')
  if (run.tokenLimit && final >= 0) return t('第 ', 'Step ') + (final + 1) + t(' 棒完成', ' completed')
  if (results.some((r) => r.status === 'stopped')) return t('已停止', 'Stopped')
  if (run.team?.live && final >= 0) {
    // An unused response slot with no new peer message is a normal end of discussion.
    const missing = results.some((r) => r.status === 'error' || (r.status === 'skipped' && !r.note))
    return missing
      ? t('已检验 · 部分发言缺失', 'Reviewed · Some replies missing')
      : t('已完成检验', 'Review complete')
  }
  if (run.team?.rounds && final >= 0 && done < results.length)
    return run.team.independent && results.every((r) => r.status === 'done' || skippedAfterQuietRound(r))
      ? t('已完成检验', 'Review complete')
      : t('已检验 · 部分发言缺失', 'Reviewed · Some replies missing')
  if (run.team && final >= 0)
    return done === results.length
      ? t('已完成检验', 'Review complete')
      : t('部分报告缺失', 'Some reports missing')
  if (run.team || run.tokenLimit) return t('未完成', 'Incomplete')
  return done + ' / ' + results.length + t(' 完成', ' complete')
}
