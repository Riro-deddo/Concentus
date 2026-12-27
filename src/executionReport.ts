import { policyLabels } from './catalog'
import { answerAssessment, question, finalAnswer, reviewDecision } from '../shared/conversation.mjs'
import type { Scope } from './ExportScope'
import { usageMarkdown } from './UsageSummary'
import { traceMarkdown } from './ReviewTrace'
import { taskMarker } from '../shared/export-kind.mjs'
import {
  called,
  cumulativeTotals,
  discussionTotals,
  runTotals,
  type ExecutionTotals,
} from '../shared/execution-log.mjs'
import { systemText, t } from './i18n'
import {
  brand,
  display,
  exportStage,
  fallback,
  isWeb,
  runRows,
  runTitle,
  stateNames,
  type Run,
  type Step,
  type Result,
} from './data'

const usd = (amount: number) => '$' + Number(amount.toPrecision(10))

// Keep the local checklist identical on screen and in the full export. The
// answer-only export continues to contain only text approved for reuse.
export function localChecks(run: Run, row: Result) {
  if (
    run.demo ||
    row.status !== 'done' ||
    row.privacyRemoved ||
    (!row.final && (run.team || run.mode === 'relay'))
  )
    return []
  const labels = {
    json: 'JSON',
    line: t('单行', 'Single line'),
    length: t('长度', 'Length'),
    arithmetic: t('算式', 'Arithmetic'),
  }
  const verdict = answerAssessment(run, row)
  const states = {
    failed: t('本地校验未通过', 'Local checks failed'),
    unverified: t('未核验', 'Unverified'),
    passed:
      verdict.failed.length || verdict.unverified.length
        ? t('已通过的项目', 'Passed items')
        : t('本地校验通过', 'Local checks passed'),
  }
  return (['failed', 'unverified', 'passed'] as const).flatMap((status) => {
    const keys = verdict[status]
    return keys.length
      ? [{ status, text: states[status] + ' · ' + keys.map((k) => labels[k]).join(' / ') }]
      : []
  })
}
function describeTotals(total: ExecutionTotals) {
  return [
    total.partial && !total.attempts
      ? t('调用次数待核对', 'Call count unconfirmed')
      : (total.partial ? t('至少 ', 'At least ') : '') +
        total.attempts +
        t(' 次尝试', total.attempts === 1 ? ' attempt' : ' attempts'),
    total.reportedUsd > 0 && t('服务商回报 ', 'Reported ') + usd(total.reportedUsd),
    total.estimatedUsd > 0 && t('另估算 ', 'Estimated separately ') + usd(total.estimatedUsd),
    total.unknown > 0 && total.unknown + t(' 次费用未知', ' with unknown cost'),
  ]
    .filter(Boolean)
    .join(' · ')
}

function trigger(run: Run, i: number) {
  const { results, steps, team } = run
  const row = results[i]
  if (row.carried) return t('从断点恢复已保存的结果。', 'Restored the saved result from a checkpoint.')
  if (row.status === 'skipped' && !row.attempted) return row.note ? systemText(row.note) : ''
  if (run.mode === 'relay' && run.tokenLimit && i > 0) {
    const previous = results[i - 1]
    if (previous.handover)
      return t(
        '上一棒主动交接，继续未完成的部分。',
        'The previous model requested a handoff to finish the draft.',
      )
    if (previous.continued)
      return t(
        '上一棒输出被截断，从断点续写。',
        'The previous output was cut off. Continue from the last text.',
      )
  }
  if (run.mode === 'single' && (run.automatic ? i === 1 : run.reviewInput && i === 0)) {
    const labels = {
      json: t('JSON 格式', 'JSON syntax'),
      line: t('单行输出', 'single line'),
      length: t('长度限制', 'length limit'),
      arithmetic: t('算式', 'arithmetic'),
    }
    const checks = run.correctionChecks?.map((k) => labels[k]).join(' / ')
    return (
      (checks ? t('首答未通过', 'First answer failed') + ' · ' + checks + ' · ' : '') +
      (run.reviewInput === 'original'
        ? t(
            '独立复核。原题接近长度上限，仅使用完整原题，未附加纠错提示。',
            'Independent review. The question was near the length limit, so only the full question was used, without a correction hint.',
          )
        : run.reviewInput === 'guided'
          ? t(
              '独立复核，仅发送原题和系统纠错提示。',
              'Independent review with only the question and a system correction hint.',
            )
          : t('独立复核。', 'Independent review.'))
    )
  }
  if (team) {
    if (i === results.length - 1)
      return t('按分工检验各方结果并汇总。', 'Check the participants’ work and synthesize the answer.')
    if (!i)
      return team.blind
        ? t('先确定匿名互评标准。', 'Set criteria for blind review.')
        : run.selection?.[team.lead]?.autoLead
          ? t(
              '按本地分工记录和候选顺序自动选主模型。',
              'Lead selected using local delegation history and candidate order.',
            )
          : t('由选定的主模型安排任务。', 'The selected lead plans the task.')
    if (i > steps.length)
      return team.blind
        ? t('匿名检查其他模型的答案。', 'Review the other answers anonymously.')
        : row.replyTo
          ? t('回应参与者 #', 'Respond to participant #') + row.replyTo
          : t('检查其他观点，寻找新证据或反例。', 'Check other views for new evidence or counterexamples.')
    if (team.independent || team.blind)
      return t('先独立作答，再交换观点。', 'Draft independently before sharing.')
    return t('按主模型分工完成子任务。', 'Complete the assigned part of the task.')
  }
  if (run.automatic)
    return t('自动模式选用一个模型直接作答。', 'Auto selected one model for a direct answer.')
  if (run.mode === 'parallel')
    return t('独立回答同一问题，供并排对比。', 'Answer independently for comparison.')
  if (run.mode === 'relay')
    return i
      ? t('按指定顺序改写。', 'Revise in the selected order.')
      : t('从接力队列的第一个模型开始。', 'Start with the first model in the relay.')
  return t('由所选模型作答。', 'Answer with the selected model.')
}

export function explainStep(run: Run, i: number, step: Step) {
  const r = run.results[i]
  const dispatch = r.carried
    ? t('已沿用，未发送', 'Reused, not sent')
    : isWeb(step.provider)
      ? t('手动网页步骤', 'Manual web step')
      : r.attempted === true
        ? t('已发起调用', 'Dispatched')
        : r.status === 'error' && r.attempted === false
          ? t('调用前拦截', 'Blocked before dispatch')
          : r.status === 'waiting'
            ? t('等待调度', 'Queued')
            : r.status === 'running'
              ? t('执行中', 'Running')
              : r.attempted === false || r.status === 'skipped'
                ? t('未发送', 'Not sent')
                : t('无独立发送记录', 'Dispatch unconfirmed')
  const first = run.team ? i > 0 && i <= run.steps.length : true
  const choice = first && !r.carried ? run.selection?.[run.team ? i - 1 : i] : undefined
  const detail = [dispatch]
  if (choice?.recipient) detail.push(t('指定附件接收人', 'Required file recipient'))
  if (choice?.policy && choice.policy !== 'fixed') detail.push(policyLabels[choice.policy])
  if (choice?.rank) {
    detail.push(t('候选排序第 ', 'Candidate rank ') + choice.rank)
    if (choice.tied) detail.push(t('同分按候选顺序', 'Ties follow candidate order'))
  }
  const reason = trigger(run, i)
  if (reason) detail.push(reason)
  return detail.join(' · ')
}

export function executionSummary(run: Run) {
  const current = runTotals(run, runRows(run))
  const all = cumulativeTotals(current, run.prior)
  const reused = run.results.filter((row, i) => row.carried && (!run.team?.auto || i > 0)).length
  const discussion = run.team?.callBudget && discussionTotals(run)
  return [
    t('本次自动调用 · ', 'This run · ') + describeTotals(current),
    run.automatic &&
      run.routing &&
      (run.routing === 'complex'
        ? t('复杂任务', 'Complex task')
        : run.routing === 'review'
          ? t('需要交叉检查', 'Cross-check needed')
          : t('直接任务', 'Direct task')) +
        ' · ' +
        t(
          '按同类任务的本地校验、成功率与速度排序，记录不足时参考模型规模。',
          'Ranked using local checks, reliability and speed on similar tasks. Model size helps when records are sparse.',
        ),
    discussion &&
      t(
        `本次讨论 · 有效发言 ${discussion.published} · 未补充 ${discussion.passed} · 未发送 ${discussion.blocked}`,
        `Discussion · Published ${discussion.published} · Passed ${discussion.passed} · Not sent ${discussion.blocked}`,
      ),
    reused > 0 && t('沿用 ', 'Reused ') + reused + t(' 步，本次未调用', ' steps without a new call'),
    (run.prior || all.partial) && t('历次累计 · ', 'Across runs · ') + describeTotals(all),
    all.partial &&
      t('部分调用未能确认，请核对服务商记录。', 'Some calls are unconfirmed. Check the provider records.'),
  ].filter((v): v is string => typeof v === 'string')
}
export function executionStep(run: Run, step: Step, row: Result) {
  const attempted = called(run, row, step)
  const duration = row.elapsedMs
  const time =
    !attempted || duration === undefined
      ? '—'
      : duration < 1000
        ? duration + ' ms'
        : Number((duration / 1000).toFixed(2)) + ' s'
  const cost = !attempted
    ? '—'
    : row.reportedUsd !== undefined
      ? t('回报 ', 'Reported ') + usd(row.reportedUsd)
      : row.estimatedUsd !== undefined
        ? t('估算 ', 'Estimated ') + usd(row.estimatedUsd)
        : step.provider === 'ollama'
          ? t('本地 $0', 'Local $0')
          : t('未知', 'Unknown')
  const state = row.carried
    ? t('沿用', 'Reused')
    : isWeb(step.provider)
      ? t('手动 · ', 'Manual · ') + stateNames[row.status]
      : row.status === 'error' && !attempted
        ? t('未发送', 'Not sent')
        : stateNames[row.status]
  return { state, time, cost }
}
export function discussionLimit(run: Run) {
  const policy = run.team?.callBudget
  if (!policy) return undefined
  const local = run.team?.auto ? 1 : 0
  const prior = run.results.filter((r, i) => i >= local && r.carried).length
  return Math.min(policy - local, prior + (run.limits?.calls ?? Infinity))
}

export async function exportRun(run: Run, scope: Scope = 'full') {
  if (scope === 'answer') {
    const answer = !run.results.some((r) => r.privacyRemoved) && finalAnswer(run, display)
    if (!answer) throw Error('No answer available')
    return saveMarkdown(run, [taskMarker, answer].join('\n\n'))
  }
  const usage = usageMarkdown(run)
  const trace = traceMarkdown(run)
  const rows = runRows(run)
  // Unused reply slots share the same stop reason as the review. Keep actual
  // votes, failed calls and the final row, without exporting placeholder turns.
  const indices = rows.flatMap((_, i) => {
    const item = run.results[i]
    return run.team?.callBudget &&
      i > run.steps.length &&
      i < rows.length - 1 &&
      !item.attempted &&
      (item.status === 'skipped' || item.status === 'stopped')
      ? []
      : [i]
  })
  if (run.team?.live) {
    const order = (i: number) =>
      !i ? 0 : i === rows.length - 1 ? Infinity : (run.results[i].sequence ?? rows.length)
    indices.sort((a, b) => order(a) - order(b))
  }
  const items = indices.map((i) => {
    const s = rows[i]
    const r = run.results[i]
    const stage = exportStage(run, i)
    const record = executionStep(run, s, r)
    const role = run.mode === 'relay' && !run.tokenLimit ? s.instruction || fallback(i, run.steps.length) : ''
    return [
      trace && i > 0 && !r.final && '<a id="source-' + i + '"></a>',
      '## ' + stage + (run.team?.auto && !i ? '' : ' · ' + display(s)),
      !run.demo &&
        [record.state, t('耗时 ', 'Elapsed ') + record.time, t('费用 ', 'Cost ') + record.cost].join(' · '),
      !run.demo && !(run.team?.auto && !i) && explainStep(run, i, s),
      role,
      r.assignment,
      r.note && systemText(r.note),
      r.carried && t('沿用已保存的正文，本次未调用。', 'Restored from a saved step. No new call.'),
      r.inputTokens !== undefined && t('输入 Token 数 ', 'Input tokens · ') + r.inputTokens,
      r.outputTokens !== undefined && t('输出 Token 数 ', 'Output tokens · ') + r.outputTokens,
      r.effectiveTokenLimit !== undefined &&
        !run.demo &&
        !r.carried &&
        (r.limitApplied ? t('输出上限 ', 'Output limit · ') : t('提示预算 ', 'Requested limit · ')) +
          r.effectiveTokenLimit +
          t(' Token', ' tokens'),
      r.final && t('### 最终答复', '### Final answer'),
      r.output,
      ...localChecks(run, r).map((check) => check.text),
      r.final && trace,
      r.error && systemText(r.error),
      !r.output && !r.error && stateNames[r.status],
    ]
      .filter(Boolean)
      .join('\n\n')
  })
  const md =
    '# ' +
    brand +
    ' · ' +
    runTitle(run) +
    (run.demo ? t(' · 离线演练', ' · Offline demo') : '') +
    '\n\n' +
    [
      taskMarker,
      ...(run.thread?.turns ?? []).flatMap((turn) => [
        t('## 先前提问', '## Earlier question') + '\n\n' + turn.question,
        t('## 先前回答', '## Earlier answer') + '\n\n' + turn.answer,
      ]),
      question(run),
      reviewDecision(run) === 'pending' &&
        t(
          '复核结果未通过本地验收，尚未采用。',
          'Review did not pass local checks and has not been accepted.',
        ),
      reviewDecision(run) === 'accepted' &&
        t('用户已明确采用未通过本地验收的复核稿。', 'User accepted this review despite local check results.'),
      run.team?.callBudget && t('总调用预算 ', 'Call budget · ') + discussionLimit(run) + t(' 次', ' calls'),
      run.tokenLimit && t('每棒申请预算 ', 'Requested per step · ') + run.tokenLimit + t(' Token', ' tokens'),
      !run.demo && '## ' + t('执行记录', 'Execution log'),
      !run.demo && executionSummary(run).join('\n\n'),
      run.limits?.calls !== undefined && t('本次调用上限 ', 'Call limit this run · ') + run.limits.calls,
      run.limits?.outputTokens !== undefined &&
        t('每次输出上限 ', 'Output tokens per call · ') + run.limits.outputTokens,
      run.limits?.usd !== undefined && t('本次金额上限 ', 'USD limit this run · ') + usd(run.limits.usd),
      run.budget?.reservedUsd !== undefined &&
        run.limits?.usd !== undefined &&
        t('已预留 ', 'Reserved ') + usd(run.budget.reservedUsd),
      usage,
      ...items,
    ]
      .filter(Boolean)
      .join('\n\n')
  return saveMarkdown(run, md)
}

export async function exportDraftText(value: string) {
  if (!value.trim()) throw Error('Empty draft')
  return saveMarkdown({ time: Date.now() }, [taskMarker, value].join('\n\n'))
}

async function saveMarkdown(run: Pick<Run, 'time'>, md: string) {
  const { checkExport } = await import('./retainedPrivacy')
  await checkExport([md])
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }))
  a.download = brand + '-' + run.time + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
