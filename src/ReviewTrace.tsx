import { ChevronRight } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { evidenceReport, statementPosition, type Citation, type Evidence, type Stage } from '../shared/evidence.mjs'
import { display, exportStage, type Run } from './data'
import { t } from './i18n'
import './review-trace.css'

function labels() {
  return {
    adopt: t('已采纳', 'Adopted'),
    dispute: t('有分歧', 'Disputed'),
    open: t('待核实', 'Unverified'),
  }
}
function title() {
  return t('协作依据', 'Review evidence')
}
function help(report: Evidence) {
  if (report.stages.length && !report.items.length)
    return t(
      '检验模型没有提供可追溯的取舍记录，无法据此判断共识。下方只展示发言中明确标出的修订、疑点和匹配的资料文字，仍需独立核实。',
      'No attributable reviewer decisions. Agreement remains unknown. The timeline shows explicit revisions, open issues and matching material. Check these independently.',
    )
  return report.stages.length
    ? t(
        '引文与本次发言逐字匹配。资料数统计能定位到附件正文或题内标明资料的不同文本。相同说法、链接和文字匹配都不能证明来源独立或结论正确。分歧和修订由模型提出，仍需核实。',
        'Quotes match the transcript. Material counts reflect distinct attachment texts and explicitly labelled passages in the task. Agreement, links and text matches cannot establish source independence or accuracy. Disputes and revisions are model assessments.',
      )
    : t(
        '取舍由检验模型说明。引文已匹配发言原文，事实和测试结果仍需独立核实。',
        'The reviewer explains its choices. Quotes match the transcript. Facts and test results still need independent verification.',
      )
}

function metrics(report: Evidence, run: Run) {
  if (!report.stages.length) return []
  return [
    t('独立初稿 ', 'Independent drafts ') + report.drafts + ' / ' + run.steps.length,
    t('不同模型配置 ', 'Distinct model configurations ') + report.routes,
    report.unknownSources
      ? t('部分资料边界不明，来源数未知', 'Some attachment boundaries are missing. Source count unknown.')
      : t('匹配资料 ', 'Matched materials ') + report.sources,
    t('匹配片段 ', 'Distinct matched passages ') + report.passages,
    ...(report.promptIds ?? []).map((id) => t('题内资料 #', 'In-task material #') + id),
  ]
}
function stageTitle(stage: Stage) {
  switch (stage.type) {
    case 'draft':
      return t('独立作答', 'Independent drafts')
    case 'blind':
      return t('匿名互评', 'Blind review')
    case 'round':
      return t('第 ', 'Round ') + stage.number + t(' 轮', '')
    case 'review':
      return t('最终检验', 'Final review')
    case 'quiet':
      return t('未产生公开发言的尝试', 'Attempts without a public reply') + ' · ' + stage.count
    case 'live':
      return (
        t('实时发言 #', 'Live message #') +
        stage.number +
        (stage.seen === undefined ? '' : t(' · 已读至 #', ' · Read through #') + stage.seen)
      )
  }
}
function emptyStage(stage: Stage) {
  if (stage.type === 'quiet') return t('未计入共识。', 'No consensus inferred.')
  if (!stage.count) return t('未记录可引用的发言。', 'No citable contributions recorded.')
  if (stage.type === 'draft') return t('后续讨论以这些初稿为起点。', 'These drafts form the starting point.')
  return t('没有可追溯的修订。', 'No traceable revision.')
}
function stageHeading() {
  return t('逐轮变化', 'Changes by round')
}
function sourceTitle(run: Run, index: number) {
  const step = run.results[index].final ? run.team!.reviewer : (index - 1) % run.steps.length
  return exportStage(run, index) + ' · ' + display(run.steps[step])
}
function material(ids: number[]) {
  return t('匹配资料 ', 'Matched material ') + ids.map((id) => '#' + id).join(', ')
}

// Screen and Markdown consume the same already-attributed passages.
type Passage = { label: string; text: string; indices: number[]; opposite?: string }
function claims(item: Citation, run: Run) {
  const parts: Passage[] = []
  const drafts = item.origins.filter((index) => index <= run.steps.length).length
  const label = run.team?.independent
    ? [
        t('匹配初稿 ', 'Matching drafts ') + drafts,
        item.matches.length
          ? t('同一发言中匹配的资料 ', 'Materials in matching contributions ') + item.matches.length
          : t('未匹配资料', 'No material match'),
      ].join(' · ')
    : ''
  parts.push({ label, text: item.quote, indices: item.origins, opposite: item.counter })
  if (item.counter)
    parts.push({
      label: item.uncertainAttribution
        ? t('对照引文 · 双方归属未定', 'Contrasting passage · Attribution uncertain')
        : t('另一方原文', 'Opposing passage'),
      text: item.counter,
      opposite: item.quote,
      indices: item.counterOrigins,
    })
  for (const ref of item.references) {
    if (ref.text === item.quote && ref.indices.length === item.origins.length)
      parts[0].label += ' · #' + ref.id
    else parts.push({ label: material([ref.id]), text: ref.text, indices: ref.indices })
  }
  return parts
}
function changes(stage: Stage) {
  const parts: Passage[] = []
  for (const change of stage.changes) {
    parts.push({ label: t('原主张', 'Before'), text: change.before, indices: change.beforeOrigins })
    if (change.quote)
      parts.push({
        label: t('触发引文', 'Prompting passage'),
        text: change.quote,
        indices: change.triggerOrigins,
      })
    parts.push({ label: t('修订', 'After'), text: change.after, indices: [change.afterIndex] })
    parts.push({ label: t('模型给出的原因', 'Model’s reason'), text: change.reason, indices: [] })
  }
  for (const note of stage.notes)
    parts.push({ label: t('当时未决', 'Open at this point'), text: note.text, indices: [note.index] })
  for (const excerpt of stage.excerpts)
    parts.push({ label: material([excerpt.id]), text: excerpt.text, indices: [excerpt.index] })
  return parts
}

function Original({ part, index, run }: { part: Passage; index: number; run: Run }) {
  const quote = part.text
  const original = run.results[index].output!
  const start = statementPosition(original, quote, part.opposite)
  const container = useRef<HTMLPreElement>(null)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    const area = container.current
    const match = area?.querySelector('mark')
    if (area && match) area.scrollTop = match.offsetTop - area.clientHeight / 3
  }, [expanded])
  if (start < 0) return null
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={15} aria-hidden />
        {sourceTitle(run, index)}
        <span>{expanded ? t('收起原文', 'Hide original') : t('查看原文', 'View original')}</span>
      </summary>
      {expanded && (
        <pre tabIndex={0} ref={container}>
          {original.slice(0, start)}
          <mark>{quote}</mark>
          {original.slice(start + quote.length)}
        </pre>
      )}
    </details>
  )
}

function Passages({ parts, run }: { parts: Passage[]; run: Run }) {
  return parts.map((part, i) => (
    <div className="trace-passage" key={i}>
      {part.label && <span>{part.label}</span>}
      <blockquote>{part.text}</blockquote>
      {part.indices.map((index) => (
        <Original key={index} part={part} run={run} index={index} />
      ))}
    </div>
  ))
}

export function ReviewTrace({ run }: { run: Run }) {
  const report = useMemo(() => evidenceReport(run), [run])
  if (!report) return null
  const { items, stages } = report
  return (
    <details className="review-trace">
      <summary>
        <ChevronRight size={16} aria-hidden />
        <strong>{title()}</strong>
        {(['adopt', 'dispute', 'open'] as const).map((kind) => {
          const count = items.filter((i) => i.kind === kind).length
          return count ? (
            <span key={kind}>
              {labels()[kind]} {count}
            </span>
          ) : null
        })}
        {stages.length > 0 && (
          <span>
            {t('修订 ', 'Revisions ')}
            {stages.reduce((n, s) => n + s.changes.length, 0)}
          </span>
        )}
      </summary>
      {stages.length > 0 && (
        <div className="trace-metrics">
          {metrics(report, run).map((value) => (
            <span key={value}>{value}</span>
          ))}
        </div>
      )}
      <small>{help(report)}</small>
      {items.map((item, i) => (
        <div key={i} className="trace-entry">
          <div>
            <b data-kind={item.kind}>{labels()[item.kind]}</b> {item.reason}
          </div>
          <Passages parts={claims(item, run)} run={run} />
        </div>
      ))}
      {stages.length > 0 && (
        <div className="trace-timeline">
          <strong>{stageHeading()}</strong>
          <ol>
            {stages.map((stage, i) => (
              <li key={i}>
                <b>{stageTitle(stage)}</b>
                {!stage.changes.length && <span>{emptyStage(stage)}</span>}
                <Passages parts={changes(stage)} run={run} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </details>
  )
}

// Model text stays literal in Markdown, including embedded HTML and links.
function literal(text: string) {
  return text.replace(/[\\\x60*_[\]<>#|!~]/g, '\\$&').replace(/[\r\n]+/g, ' ')
}
export function traceMarkdown(run: Run) {
  const report = evidenceReport(run)
  if (!report) return ''
  const { items, stages } = report
  function passage(part: Passage) {
    return [
      part.label,
      '> ' + literal(part.text),
      part.indices
        .map((index) => {
          const label = literal(sourceTitle(run, index))
          return run.results[index].final ? label : '[' + label + '](#source-' + index + ')'
        })
        .join(' · '),
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  return [
    '### ' + title(),
    metrics(report, run).join(' · '),
    help(report),
    ...items.flatMap((item) => [
      '**' + labels()[item.kind] + '** · ' + literal(item.reason),
      ...claims(item, run).map(passage),
    ]),
    stages.length > 0 && '#### ' + stageHeading(),
    ...stages.flatMap((stage) => [
      '**' + stageTitle(stage) + '**',
      !stage.changes.length && emptyStage(stage),
      ...changes(stage).map(passage),
    ]),
  ]
    .filter(Boolean)
    .join('\n\n')
}
