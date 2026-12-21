const agree = '<concentus-agree/>'
const pass = '<concentus-pass/>'

export const replyPolicy = [
  '先检查全部记录。只有发现新依据、遗漏、反例或具体改进时才发言，不能换句话重复原有观点。',
  '只有当记录中的建议可以合并为同一方案、你全部赞同、所有问题均已解决且没有任何补充时，才只输出 ' +
    agree +
    '。',
  '如果没有新的观点但仍有保留，只输出 ' + pass + '。不要在正文中附带标记。',
].join('\n')

const controls = /<concentus-(?:agree|pass)\s*\/?>/gi

// A provider may split a control across chunks or append one to public text.
// Hold only a possible control suffix; the final result is authoritative.
export function publicStream(emit) {
  let held = ''
  return (delta) => {
    const text = held + delta
    const open = text.lastIndexOf('<')
    const suffix = open >= 0 ? text.slice(open).toLowerCase() : ''
    held =
      suffix &&
      (agree.startsWith(suffix) || pass.startsWith(suffix) || /^<concentus-(agree|pass)\s*\/?$/.test(suffix))
        ? text.slice(open)
        : ''
    const visible = text.slice(0, text.length - held.length).replace(controls, '')
    if (visible) emit(visible)
  }
}

// This is a conservative backstop for literal echoes. Retain meaningful signs,
// numbers, case and internal punctuation, especially in code or calculations.
function contentKey(text) {
  return text
    .normalize('NFKC')
    .trim()
    .replace(/^回应\s*#\s*\d+[\s,:、。]*/u, '')
    .replace(/\s+/gu, ' ')
    .replace(/[。.!！]+$/u, '')
    .trim()
}

export function livePolicy(team, count, prompt) {
  const budget = team.callBudget
  // Reserve every proposal, the opening and the final review before allowing
  // any paid responses. Reservations are never returned for failed attempts.
  let used = count + 2
  const published = new Set()
  const approvals = new Set()
  return {
    get remaining() {
      return budget - used
    },
    reserve() {
      used++
    },
    get unanimous() {
      return approvals.size === count
    },
    needsConfirmation(speaker, revision) {
      // Only the latest author may have no new peer to answer. Ask them once
      // to confirm after everyone else has approved, never poll a quiet voter.
      return (
        speaker.last?.sequence === revision &&
        speaker.seen < revision &&
        approvals.size === count - 1 &&
        !approvals.has(speaker.id)
      )
    },
    // Silence, an error or similar text never counts as a vote. Only an explicit
    // response to this exact complete transcript can confirm it.
    filter(speaker, answer, current) {
      const body = answer.text.trim()
      answer.text = answer.text.replace(controls, '')
      const key = contentKey(answer.text)
      let note
      if (body === agree && current && !prompt.includes(agree)) {
        approvals.add(speaker.id)
        note = '已确认当前方案。'
      } else if (
        body === pass ||
        /^(?:同意|赞同|无异议|无补充|没有新观点|暂无补充|同上|[Aa]greed?)$/u.test(key)
      ) {
        note = '暂无新观点。'
      } else if (body === agree || /^<concentus-(?:agree|pass)/i.test(answer.text)) {
        note = '未确认最新完整方案。'
      } else if (!key || published.has(key)) {
        note = '已略过重复观点。'
      } else {
        published.add(key)
        approvals.clear()
        return 'publish'
      }
      answer.finish({ status: 'skipped', note })
      return key && published.has(key) ? 'duplicate' : 'silent'
    },
    summary(exhausted, review) {
      const reason = this.unanimous
        ? '全体已达成共识。'
        : !review
          ? '没有有效提案。'
          : !this.remaining
            ? '已达到调用预算。'
            : exhausted
              ? '已达到每人回应上限。'
              : '没有新的观点。'
      return reason + '共调用 ' + (review ? used : used - 1) + ' / ' + budget + ' 次。'
    },
  }
}
