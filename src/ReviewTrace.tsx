import { ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { verifiedTrace, type TraceEntry } from '../shared/review-trace.mjs'
import { display, exportStage, runRows, type Run } from './data'
import { t } from './i18n'
import './review-trace.css'

function evidence(run: Run) {
  const last = run.results.at(-1)
  if (!run.team || !last?.final || last.status !== 'done') return []
  return verifiedTrace(last.trace, run.results)
}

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
function help() {
  return t(
    '取舍由检验模型说明。引文已匹配发言原文，事实和测试结果仍需独立核实。',
    'The reviewer explains its choices. Quotes match the transcript. Facts and test results still need independent verification.',
  )
}

function Source({ item, run }: { item: TraceEntry; run: Run }) {
  const original = run.results[item.index].output!
  const start = original.indexOf(item.quote)
  const container = useRef<HTMLPreElement>(null)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    const area = container.current
    const match = area?.querySelector('mark')
    if (area && match) area.scrollTop = match.offsetTop - area.clientHeight / 3
  }, [expanded])
  const source = run.steps[(item.index - 1) % run.steps.length]
  return (
    <div className="trace-entry">
      <div>
        <b data-kind={item.kind}>{labels()[item.kind]}</b> {item.reason}
      </div>
      <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary>
          <ChevronRight size={15} aria-hidden />
          {exportStage(run, item.index)} · {display(source)}
          <span>{expanded ? t('收起原文', 'Hide original') : t('查看原文', 'View original')}</span>
        </summary>
        {expanded && (
          <pre tabIndex={0} ref={container}>
            {original.slice(0, start)}
            <mark>{item.quote}</mark>
            {original.slice(start + item.quote.length)}
          </pre>
        )}
      </details>
      {!expanded && <blockquote>{item.quote}</blockquote>}
    </div>
  )
}

export function ReviewTrace({ run }: { run: Run }) {
  const items = evidence(run)
  if (!items.length) return null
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
      </summary>
      {items.map((item) => (
        <Source key={item.quote} item={item} run={run} />
      ))}
      <small>{help()}</small>
    </details>
  )
}

// Model text stays literal in Markdown, including embedded HTML and links.
function literal(text: string) {
  return text.replace(/[\\\x60*_[\]<>#|!~]/g, '\\$&').replace(/[\r\n]+/g, ' ')
}

export function traceMarkdown(run: Run) {
  const items = evidence(run)
  if (!items.length) return ''
  const rows = runRows(run)
  return [
    '### ' + title(),
    help(),
    ...items.map(
      ({ kind, reason, index, quote }) =>
        '**' +
        labels()[kind] +
        '** · ' +
        literal(reason) +
        '\n\n> ' +
        literal(quote) +
        '\n\n[' +
        literal(exportStage(run, index) + ' · ' + display(rows[index])) +
        '](#source-' +
        index +
        ')',
    ),
  ].join('\n\n')
}
