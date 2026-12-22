import type { Run, Step } from '../src/data'
import type { Language } from './language.mjs'

type UsageRow = [string, string, string, string]
type UsageReport = {
  title: string
  columns: UsageRow
  groups: UsageRow[]
  total: UsageRow
  help: string
}

export function usageReport(
  run: Run,
  rows: Step[],
  display: (step: Step) => string,
  language: Language,
): UsageReport | undefined

export function usageTableMarkdown(report: UsageReport | undefined): string
