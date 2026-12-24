import { translator } from './language.mjs'

function counters() {
  return { steps: 0, inputTokens: 0n, outputTokens: 0n, inputs: 0, outputs: 0 }
}

function valid(n) {
  return Number.isSafeInteger(n) && n >= 0
}

function record(counts, result) {
  counts.steps++
  if (valid(result.inputTokens)) {
    counts.inputs++
    counts.inputTokens += BigInt(result.inputTokens)
  }
  if (valid(result.outputTokens)) {
    counts.outputs++
    counts.outputTokens += BigInt(result.outputTokens)
  }
}

// Rows are in dispatch order, even if a transcript is shown in completion order.
// An explicit pass, vote or duplicate can consume tokens without producing text.
// A reserved slot that the scheduler never dispatched must not affect coverage.
export function usageReport(run, rows, display, language) {
  if (run.demo) return
  const groups = new Map()
  const total = counters()
  const incomplete = counters()
  for (const [index, result] of run.results.entries()) {
    const step = rows[index]
    if (!step || !result || result.carried || result.attempted === false) continue
    if (result.status === 'skipped' || result.status === 'stopped') {
      if (!result.attempted && !valid(result.inputTokens) && !valid(result.outputTokens)) continue
    } else if (result.status !== 'done' && result.status !== 'error') continue
    const key = JSON.stringify([step.provider, step.model])
    if (!groups.has(key)) groups.set(key, { name: display(step), ...counters() })
    record(groups.get(key), result)
    record(total, result)
    if (result.status === 'error' || result.status === 'stopped') record(incomplete, result)
  }
  if (!total.inputs && !total.outputs) return

  const t = translator(language)
  const number = new Intl.NumberFormat(t('zh-CN', 'en-US'))
  function row({ name, steps, inputs, outputs, inputTokens, outputTokens }) {
    function count(tokens, reports) {
      if (!reports) return '—'
      const value = number.format(tokens)
      return reports === steps ? value : value + ' (' + reports + '/' + steps + ')'
    }
    return [name, number.format(steps), count(inputTokens, inputs), count(outputTokens, outputs)]
  }
  const partial = total.inputs < total.steps || total.outputs < total.steps
  const [, failedCount, failedInput, failedOutput] = row(incomplete)
  return {
    title: t('Token 用量', 'Token usage'),
    columns: [
      t('渠道与模型', 'Provider and model'),
      t('步骤', 'Steps'),
      t('输入', 'Input'),
      t('输出', 'Output'),
    ],
    groups: Array.from(groups.values(), row),
    total: row({ name: t('合计', 'Total'), ...total }),
    help:
      t('只统计已结束步骤中渠道返回的用量。', 'Only token counts reported for finished steps are included.') +
      (partial
        ? t(
            '破折号表示未提供，括号内为报告该项的步骤数与总步骤数。',
            ' A dash means unavailable. Fractions show how many steps reported each count.',
          )
        : '') +
      (incomplete.steps
        ? t(
            '其中失败或中断 ' +
              failedCount +
              ' 步，输入 ' +
              failedInput +
              '，输出 ' +
              failedOutput +
              '。未回报用量的请求也可能已计费。',
            ' Failed or interrupted steps · ' +
              failedCount +
              '. Input · ' +
              failedInput +
              '. Output · ' +
              failedOutput +
              '. Calls without reported usage may still be billed.',
          )
        : ''),
  }
}

function cell(value) {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\|`*_\[\]]/g, '\\$&')
}

export function usageTableMarkdown(report) {
  if (!report) return ''
  const line = (cells) => '| ' + cells.map(cell).join(' | ') + ' |'
  return [
    '## ' + report.title,
    '',
    line(report.columns),
    '| --- | ---: | ---: | ---: |',
    ...report.groups.map(line),
    line(report.total),
    '',
    report.help,
  ].join('\n')
}
