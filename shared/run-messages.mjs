// These notes also appear in saved runs. Match only system-generated labels,
// never task descriptions, assignments or model replies.
export const notices = {
  noCriteria: ['主模型未能给出评判标准。', 'The lead did not return review criteria.'],
  noPeers: [
    '有效答案不足两份，已跳过互评。',
    'Fewer than two answers were available. Peer review was skipped.',
  ],
  incompleteReview: [
    '部分答案或评语缺失，已使用现有材料检验。',
    'Some answers or reviews were missing. The final review used the available material.',
  ],
  roundSkipped: [
    '上一轮有效发言不足两份，跳过后续讨论。',
    'Fewer than two participants replied in the last round. Skipping the remaining rounds.',
  ],
  noPrevious: [
    '该参与者上一轮没有有效发言。',
    'This participant did not provide a valid reply in the previous round.',
  ],
  noContribution: ['该参与者未返回有效发言。', 'This participant did not provide a valid contribution.'],
  nothingNew: ['没有新的发言需要回应。', 'No new messages to respond to.'],
  interrupted: ['部分参与者中途未能继续发言。', 'Some participants could not continue the discussion.'],
  shortMessages: ['较长的发言仅传递首尾节选。', 'Only the beginning and end of long messages were shared.'],
  noPlan: ['主模型未能下达任务。', 'The lead model could not assign tasks.'],
  fallbackAngles: [
    '主模型返回的格式无效，已采用默认讨论方向。',
    'The lead model returned an invalid plan. Using the default discussion topics.',
  ],
  fallbackTasks: [
    '主模型返回的分工格式无效，已使用本地默认分工。',
    'The lead model returned invalid assignments. Using the default tasks.',
  ],
  noReports: ['没有可供检验的有效报告。', 'No valid reports to review.'],
  fewParticipants: [
    '有效发言不足两份，已提前结束讨论。',
    'The discussion ended early because fewer than two participants responded.',
  ],
  missingReplies: ['部分讨论发言缺失。', 'Some discussion replies were missing.'],
  shortReports: ['长报告仅传递首尾节选。', 'Only the beginning and end of long reports were shared.'],
  shortPlan: ['较长的分工仅共享节选。', 'Only excerpts of long assignments were shared.'],
  handoffFailed: ['上一棒未能交接。', 'The previous step could not hand off the task.'],
  complete: ['任务已完成，无需接力。', 'Task complete. No handoff needed.'],
  progress: ['进度 · ', 'Progress · '],
  next: ['\n待办 · ', '\nNext · '],
  cutoff: [
    '模型触及 Token 上限，正文被截断。',
    'The model reached its token limit and the text was cut off.',
  ],
  emptyCutoff: [
    '模型触及 Token 上限，未返回新正文。',
    'The model reached its token limit without returning new text.',
  ],
  exhausted: [
    '所有接力模型均已触及或接近上限，任务尚未完成。',
    'All relay models reached or approached their token limits. The task is unfinished.',
  ],
  shortHandoff: [
    '\n累计正文过长，仅向下一棒传递首尾节选。',
    '\nThe text was too long. Only the beginning and end were passed to the next model.',
  ],
  callFailed: ['模型调用失败。', 'The model call failed.'],
  truncated: ['模型回复被截断。', 'The model response was cut off.'],
  empty: ['模型没有返回文本。', 'The model returned no text.'],
  confirmed: ['已确认当前方案。', 'Confirmed the current plan.'],
  pass: ['暂无新观点。', 'Nothing to add.'],
  outdated: ['未确认最新完整方案。', 'The latest complete plan was not confirmed.'],
  duplicate: ['已略过重复观点。', 'Skipped a repeated point.'],
  priorTurn: ['上次调用没有可恢复的正文。', 'No text from the previous call.'],
  agreement: ['全体已达成共识。', 'All participants reached consensus.'],
  noProposals: ['没有有效提案。', 'No valid proposals.'],
  budget: ['已达到调用预算。', 'Call budget reached.'],
  replyLimit: ['已达到每人回应上限。', 'All participants reached their reply limit.'],
  quiet: ['没有新的观点。', 'No new points.'],
  noChanges: ['本轮没有新增观点，提前进入检验。', 'This round added no new points. Proceeding to review.'],
  differentQuotes: [
    '首答引文不同，未单独交叉核查，交由终审核实。',
    'Opening quotations differ. No separate cross-check was made. Verify them in the final review.',
  ],
  reviewReserved: [
    '已为终审保留额度，跳过预算不足的可选核查。未核实的分歧仍需审阅。',
    'Review reserved. Optional checks beyond the remaining budget were skipped. Unverified differences still need review.',
  ],
  matchingCitations: [
    '首行结论相同且各有可定位的引文，直接交由检验。这不代表事实已核实。',
    'Opening conclusions match and each has a traceable quotation. Proceeding to review. This does not establish accuracy.',
  ],
  checksUsed: [
    '已用完针对性审查机会，剩余疑点交由检验。',
    'Focused check slots used. Remaining concerns go to review.',
  ],
  checkFailed: ['未收到审查结果，转入检验。', 'No check result received. Proceeding to review.'],
  noNewConcern: ['未收到新的明确疑点，转入检验。', 'No new explicit concern reported. Proceeding to review.'],
  concernsRaised: [
    '发言中有明确疑点，交由检验，未计作全体共识。',
    'Contributions raised concerns for review. No unanimous agreement recorded.',
  ],
  reviewRestored: [
    '沿用已有讨论，只重试最终检验。',
    'Restored the discussion. Retrying only the final review.',
  ],
}

const fixed = Object.values(notices).filter(
  (p) => p !== notices.progress && p !== notices.next && p !== notices.shortHandoff,
)

export function runMessage(value, language) {
  if (!value) return value
  const from = language === 'en' ? 0 : 1
  const to = 1 - from
  if (value.startsWith(notices.progress[from])) {
    // Only translate structural labels. Handoff text belongs to the model.
    return (
      notices.progress[to] +
      value
        .slice(notices.progress[from].length)
        .replace(notices.next[from], notices.next[to])
        .replace(notices.shortHandoff[from], notices.shortHandoff[to])
    )
  }
  const fragments = []
  let remaining = value
  while (remaining) {
    const found = fixed.find((pair) => remaining.startsWith(pair[from]))
    if (found) {
      fragments.push(found[to])
      remaining = remaining.slice(found[from].length).trimStart()
      continue
    }
    const slots = remaining.match(
      from === 0
        ? /^已占用 (\d+) \/ (\d+) 个讨论步骤(（含沿用）)?。/
        : /^Occupied (\d+) of (\d+) discussion slots( including reused steps)?\./,
    )
    if (slots) {
      fragments.push(
        to === 1
          ? `Occupied ${slots[1]} of ${slots[2]} discussion slots${slots[3] ? ' including reused steps' : ''}.`
          : `已占用 ${slots[1]} / ${slots[2]} 个讨论步骤${slots[3] ? '（含沿用）' : ''}。`,
      )
      remaining = remaining.slice(slots[0].length).trimStart()
      continue
    }
    const cap = remaining.match(
      from === 0
        ? /^按回应轮次，可执行上限 (\d+) 次。/
        : /^Effective limit (\d+) calls under the reply cap\./,
    )
    if (cap) {
      fragments.push(
        to === 1
          ? `Effective limit ${cap[1]} calls under the reply cap.`
          : `按回应轮次，可执行上限 ${cap[1]} 次。`,
      )
      remaining = remaining.slice(cap[0].length).trimStart()
      continue
    }
    const usage = remaining.match(from === 0 ? /^共调用 (\d+) \/ (\d+) 次。/ : /^Used (\d+) of (\d+) calls\./)
    if (usage) {
      fragments.push(
        to === 1 ? `Used ${usage[1]} of ${usage[2]} calls.` : `共调用 ${usage[1]} / ${usage[2]} 次。`,
      )
      remaining = remaining.slice(usage[0].length).trimStart()
      continue
    }
    const absent = remaining.match(
      from === 0 ? /^未收到第 ([\d、]+) 位参与者的提案。/ : /^No proposal from #([\d, #]+)\./,
    )
    if (absent) {
      fragments.push(
        to === 1
          ? 'No proposal from #' + absent[1].replaceAll('、', ', #') + '.'
          : '未收到第 ' + absent[1].replaceAll(', #', '、') + ' 位参与者的提案。',
      )
      remaining = remaining.slice(absent[0].length).trimStart()
      continue
    }
    const missing = remaining.match(
      from === 0
        ? /^缺少第 ([\d、]+) (份提案|项报告)，已根据其余成果检验。/
        : /^The review used the available (proposals|reports)\. No response from #([\d, #]+)\./,
    )
    if (missing) {
      fragments.push(
        to === 1
          ? 'The review used the available ' +
              (missing[2] === '份提案' ? 'proposals' : 'reports') +
              '. No response from #' +
              missing[1].replaceAll('、', ', #') +
              '.'
          : '缺少第 ' +
              missing[2].replaceAll(', #', '、') +
              ' ' +
              (missing[1] === 'proposals' ? '份提案' : '项报告') +
              '，已根据其余成果检验。',
      )
      remaining = remaining.slice(missing[0].length).trimStart()
      continue
    }
    return value
  }
  return fragments.join(to === 1 ? ' ' : '')
}
