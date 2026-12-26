import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowLeftRight, ChevronDown, ChevronUp, ChevronsUpDown, Equal, Hash } from 'lucide-react'
import { alignAnswers } from './alignAnswers'
import { readingRows, highlights, type Row } from './diffHighlights'
import { display, type Step } from './data'
import { ModelLogo } from './ModelLogo'
import { Modal } from './ui'
import { t } from './i18n'
import './answer-diff.css'

type Answer = { step: Step; label: string; text: string }
type Mode = 'changes' | 'all' | 'source'
type Side = 'left' | 'right'

const Passage = memo(function Passage({ row, side, numeric }: { row: Row; side: Side; numeric: boolean }) {
  const text = row[side]
  if (!text.trim())
    return (
      <span className="diff-empty">
        {text ? t('空行', 'Blank line') : t('无对应内容', 'No matching passage')}
      </span>
    )
  const plain = (value: string) => value.replace(/^#{1,6}[ \t]+|\*\*|\s/gm, '')
  if (row.kind === 'changed' && plain(row.left) === plain(row.right)) {
    return (
      <code>{text.replace(/ /g, '·').replace(/\t/g, '⇥').replace(/\r/g, '␍').replace(/\n/g, '↵\n')}</code>
    )
  }
  const marks = highlights(row, side, numeric)
  // Match offsets against the untouched answer. Format simple headings and
  // emphasis only. The source tab retains every character and line ending.
  let next = 0
  function slice(start: number, end: number) {
    const nodes: ReactNode[] = []
    while (next < marks.length && marks[next].start < end) {
      const span = marks[next]
      if (span.start > start) nodes.push(text.slice(start, span.start))
      if (span.end > start) {
        nodes.push(
          <mark data-short={span.end - span.start <= 8 || undefined} key={'mark' + next + '-' + start}>
            {text.slice(Math.max(start, span.start), Math.min(end, span.end))}
          </mark>,
        )
        start = span.end
      }
      if (span.end > end) break
      next++
    }
    if (start < end) nodes.push(text.slice(start, end))
    return nodes
  }
  if (/^(?: {4}| {0,3}(?:\x60{3}|~{3}))/m.test(text)) return <code>{slice(0, text.length)}</code>
  if (text.length > 6000 || (text.match(/\*\*|^#/gm)?.length ?? 0) > 80) return <>{slice(0, text.length)}</>
  const content: ReactNode[] = []
  let start = 0
  for (const match of text.matchAll(/^#{1,6}[ \t]+([^\r\n]+)|\*\*([^*\r\n]+)\*\*/gm)) {
    const end = match.index + match[0].length
    const innerEnd = match[1] ? end : end - 2
    content.push(
      ...slice(start, match.index),
      <strong key={'s' + end}>{slice(innerEnd - (match[1] || match[2]).length, innerEnd)}</strong>,
    )
    start = end
  }
  content.push(...slice(start, text.trimEnd().length))
  return <>{content}</>
})

function MatchingText({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="diff-matching">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronsUpDown aria-hidden />
        {open ? t('收起相同内容', 'Collapse identical text') : t('展开相同内容', 'Show identical text')}
      </button>
      {open && <div>{text}</div>}
    </div>
  )
}

function Cell({ side, children }: { side: Side; children: ReactNode }) {
  return (
    <div
      className={'diff-cell diff-' + side}
      role="group"
      aria-label={side === 'left' ? t('回答 A', 'Answer A') : t('回答 B', 'Answer B')}
    >
      <span className="diff-letter" aria-hidden>
        {side === 'left' ? 'A' : 'B'}
      </span>
      <div>{children}</div>
    </div>
  )
}

function Reading({
  rows,
  selected,
  select,
  mode,
}: {
  rows: Row[]
  selected?: Row
  select: (row: Row) => void
  mode: Mode
}) {
  const feed = useRef<HTMLDivElement>(null)
  const [onlyNumbers, filter] = useState(false)
  const numericRows = rows.filter((r) => r.numbersChanged)
  const visible = onlyNumbers ? numericRows : rows
  const changes = visible.filter((r) => r.kind !== 'same')
  const total = changes.length
  const cursor = selected ? Math.max(0, changes.indexOf(selected)) : 0
  const numericCount = numericRows.length
  const numberLabel = t('只看数字变化', 'Numbers only')
  // Scroll only inside the comparison when restoring the selected change
  // after expanding identical text, filtering figures or reading the source.
  useLayoutEffect(() => {
    const pane = feed.current
    const target = pane?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!target || !pane) return
    const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top
    if (top < 0 || top + target.offsetHeight > pane.clientHeight) pane.scrollTop += top
  }, [selected, onlyNumbers, mode])
  function jump(delta: number) {
    select(changes[(cursor + delta + total) % total])
  }
  function navigate(e: KeyboardEvent) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    jump(e.key === 'ArrowDown' ? 1 : -1)
  }
  let n = -1
  return (
    <>
      <div
        className="diff-feed"
        ref={feed}
        role="region"
        aria-label={t('对照内容', 'Aligned text')}
        tabIndex={0}
        onKeyDown={navigate}
      >
        {visible.map((row, i) => {
          const same = row.kind === 'same'
          if (same && mode === 'changes') return <MatchingText key={i} text={row.left} />
          if (!same) n++
          return (
            <div
              key={i}
              className="diff-row"
              data-kind={row.kind}
              data-change={same ? undefined : n}
              aria-current={(!same && n === cursor) || undefined}
            >
              {!same && (
                <span className="diff-index" aria-hidden>
                  {n + 1}
                </span>
              )}
              <Cell side="left">
                <Passage row={row} side="left" numeric={onlyNumbers} />
              </Cell>
              <Cell side="right">
                <Passage row={row} side="right" numeric={onlyNumbers} />
              </Cell>
            </div>
          )
        })}
      </div>
      <div className="diff-actions" onKeyDown={navigate}>
        {numericCount > 0 && (
          <button
            type="button"
            className="diff-numbers"
            aria-pressed={onlyNumbers}
            aria-label={numberLabel}
            onClick={() => {
              filter(!onlyNumbers)
              select(!onlyNumbers && !changes[cursor].numbersChanged ? numericRows[0] : changes[cursor])
            }}
          >
            <Hash aria-hidden />
            {numberLabel} <span>{numericCount}</span>
          </button>
        )}
        <div className="diff-nav">
          <span role="status">
            {t('第 ' + (cursor + 1) + ' / ' + total + ' 处差异', 'Change ' + (cursor + 1) + ' of ' + total)}
          </span>
          {([false, true] as const).map((forward) => {
            const label = forward ? t('下一处差异', 'Next change') : t('上一处差异', 'Previous change')
            const Icon = forward ? ChevronDown : ChevronUp
            return (
              <button
                key={label}
                type="button"
                disabled={total < 2}
                aria-keyshortcuts={forward ? 'Alt+ArrowDown' : 'Alt+ArrowUp'}
                aria-label={label}
                title={label + (forward ? ' (Alt + ↓)' : ' (Alt + ↑)')}
                onClick={() => jump(forward ? 1 : -1)}
              >
                <Icon aria-hidden />
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

function Comparison({
  left,
  right,
  mode,
  changeMode,
}: {
  left: string
  right: string
  mode: Mode
  changeMode: (mode: Mode) => void
}) {
  const result = useMemo(() => {
    const comparison = alignAnswers(left, right)
    return comparison.kind === 'ready'
      ? { kind: 'ready' as const, rows: readingRows(comparison.rows) }
      : comparison
  }, [left, right])
  const [selected, select] = useState<Row>()
  const source = mode === 'source' || result.kind !== 'ready'
  return (
    <>
      {result.kind === 'ready' && (
        <div className="diff-modes" role="group" aria-label={t('显示方式', 'View')}>
          {(
            [
              ['changes', t('只看差异', 'Changes')],
              ['all', t('全部内容', 'Full text')],
              ['source', t('原文', 'Originals')],
            ] as const
          ).map(([key, label]) => (
            <button type="button" key={key} aria-pressed={mode === key} onClick={() => changeMode(key)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {!source && result.kind === 'ready' ? (
        <Reading key={mode} rows={result.rows} mode={mode} selected={selected} select={select} />
      ) : (
        <>
          {result.kind !== 'ready' && (
            <div className="diff-note" role="status">
              {result.kind === 'same' ? (
                <>
                  <Equal aria-hidden />
                  {t('两份回答完全相同', 'The answers are identical')}
                </>
              ) : result.kind === 'too-long' ? (
                t('回答较长，已显示完整原文。', 'Long answers are shown in their original form.')
              ) : (
                t(
                  '两份回答的结构差异较大，已保留原文顺序。',
                  'These answers have different structures. Both are shown in their original order.',
                )
              )}
            </div>
          )}
          <div
            className="diff-feed diff-source"
            tabIndex={0}
            role="region"
            aria-label={t('回答原文', 'Original answers')}
          >
            <Cell side="left">
              <pre>{left}</pre>
            </Cell>
            <Cell side="right">
              <pre>{right}</pre>
            </Cell>
          </div>
        </>
      )}
    </>
  )
}

export function AnswerDiff({ answers, close }: { answers: Answer[]; close: () => void }) {
  const [[first, second], select] = useState([0, 1])
  const [mode, changeMode] = useState<Mode>('changes')
  if (answers.length < 2) return null
  const base = answers[first] ? first : 0
  const comparison = answers[second] && second !== base ? second : base === 0 ? 1 : 0
  const swap = t('交换回答', 'Swap answers')
  function picker(isBase: boolean) {
    const selected = isBase ? base : comparison
    const answer = answers[selected]
    const label = isBase ? t('基准回答', 'Base answer') : t('对比回答', 'Comparison answer')
    const name = display(answer.step)
    return (
      <label className={isBase ? 'diff-left' : 'diff-right'} title={answer.label}>
        <span className="diff-letter" aria-hidden>
          {isBase ? 'A' : 'B'}
        </span>
        <ModelLogo model={answer.step} />
        <span className="diff-model">
          {answers.some((a, i) => i !== selected && display(a.step) === name) ? answer.label : name}
        </span>
        <ChevronDown aria-hidden />
        <select
          aria-label={label}
          value={selected}
          onChange={(event) => {
            const index = Number(event.target.value)
            if (index === (isBase ? comparison : base)) select([comparison, base])
            else select(isBase ? [index, comparison] : [base, index])
          }}
        >
          {answers.map(({ label }, i) => (
            <option value={i} key={i}>
              {label}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <Modal title={t('回答对比', 'Compare answers')} close={close}>
      <div className="answer-diff">
        <div className="diff-pair">
          {picker(true)}
          <button type="button" aria-label={swap} title={swap} onClick={() => select([comparison, base])}>
            <ArrowLeftRight aria-hidden />
          </button>
          {picker(false)}
        </div>
        <Comparison
          key={base + '-' + comparison}
          left={answers[base].text}
          right={answers[comparison].text}
          mode={mode}
          changeMode={changeMode}
        />
      </div>
    </Modal>
  )
}
