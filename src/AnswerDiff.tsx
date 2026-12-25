import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Minus, Plus } from 'lucide-react'
import { diffAnswers } from './diffText'
import { t } from './i18n'
import './answer-diff.css'

type Answer = { label: string; text: string }

function Difference({ base, comparison }: { base: string; comparison: string }) {
  const result = useMemo(() => diffAnswers(base, comparison), [base, comparison])
  if (!('parts' in result)) {
    return (
      <small role="status">
        {result.kind === 'same'
          ? t('两份回答的原文完全相同。', 'The two answers are identical.')
          : result.kind === 'too-long'
            ? t(
                '回答过长，请并排查看原文。',
                'These answers are too long to highlight. Read them side by side.',
              )
            : t(
                '两份回答差异较大，无法逐行对齐。请并排查看原文。',
                'The answers differ too much to align. Read them side by side.',
              )}
      </small>
    )
  }
  return (
    <>
      {result.kind === 'lines' && (
        <small role="status">{t('已按整行标出差异。', 'Changes are highlighted by line.')}</small>
      )}
      <pre aria-label={t('原文差异', 'Text differences')}>
        {result.parts.map(({ value, added, removed }, i) => {
          if (!added && !removed) return value
          const Mark = added ? 'ins' : 'del'
          return (
            <Mark
              key={i}
              data-replacement={(added && result.parts[i - 1]?.removed) || undefined}
              data-break={/^[\r\n]+$/.test(value) || undefined}
            >
              {value}
            </Mark>
          )
        })}
      </pre>
    </>
  )
}

export function AnswerDiff({ answers }: { answers: Answer[] }) {
  const [[first, second], select] = useState([0, 1])
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // The comparison may be much taller than the chat viewport.
    panel.current?.scrollIntoView({ block: 'start' })
  }, [])
  if (answers.length < 2) {
    return <small role="status">{t('需要两份已完成的回答。', 'Two completed answers are needed.')}</small>
  }
  const base = answers[first] ? first : 0
  const comparison = answers[second] && second !== base ? second : base === 0 ? 1 : 0
  const swap = t('交换回答', 'Swap answers')
  function picker(isBase: boolean) {
    const selected = isBase ? base : comparison
    const label = isBase ? t('基准回答', 'Base answer') : t('对比回答', 'Comparison answer')
    return (
      <label className={isBase ? 'diff-base' : 'diff-comparison'}>
        {isBase ? <Minus aria-hidden /> : <Plus aria-hidden />}
        <select
          aria-label={label}
          title={label + ' · ' + answers[selected].label}
          value={selected}
          onChange={(event) => {
            const index = Number(event.target.value)
            if (index === (isBase ? comparison : base)) select([comparison, base])
            else select(isBase ? [index, comparison] : [base, index])
          }}
        >
          {answers.map(({ label }, index) => (
            <option value={index} key={index}>
              {label}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <div className="answer-diff" ref={panel}>
      <div className="diff-pair">
        {picker(true)}
        <button
          type="button"
          className="icon"
          aria-label={swap}
          title={swap}
          onClick={() => select([comparison, base])}
        >
          <ArrowLeftRight />
        </button>
        {picker(false)}
      </div>
      <Difference base={answers[base].text} comparison={answers[comparison].text} />
    </div>
  )
}
