import { notices } from './run-messages.mjs'
import { translator } from './language.mjs'

const agree = '<concentus-agree/>'
const pass = '<concentus-pass/>'

export function replyPolicy(t) {
  return [
    t(
      '先检查全部记录。只有发现新依据、遗漏、反例或具体改进时才发言，不能换句话重复原有观点。',
      'Read the full discussion first. Speak only if you can offer new evidence, an omission, a counterexample or a specific improvement. Avoid restating earlier points.',
    ),
    t(
      `只有当记录中的建议可以合并为同一方案、你全部赞同、所有问题均已解决且没有任何补充时，才只输出 ${agree}。`,
      `Return only ${agree} if the suggestions form a coherent plan, you endorse it in full, all questions are resolved and you have nothing to add.`,
    ),
    t(
      `如果没有新的观点但仍有保留，只输出 ${pass}。不要在正文中附带标记。`,
      `If you have no new ideas but still have reservations, return only ${pass}. Do not include either marker in a normal reply.`,
    ),
  ].join('\n')
}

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

// Keep literal whitespace, indentation, symbols and Unicode distinctions.
// Ignore only line endings, the reply header and simple prose sentence endings.
export function contentKey(text) {
  const key = text
    .replace(/\r\n/g, '\n')
    .replace(/^(?:回应|reply(?: to)?)[ \t]*#[ \t]*\d+[ \t]*[,:，：、。—]?[ \t]*\n?/iu, '')
  return key.replace(/^(\p{Script=Han}{2,}|[a-z]+(?: [a-z]+)+)[。.!！]$/iu, '$1')
}

// Only whole, unqualified filler phrases are quiet. An objection, question
// mark or new evidence after an apparent agreement must remain visible.
export function quietReply(key) {
  if (key.length > 120) return false
  const phrase = key.trim().replace(/[。.!！]+$/u, '')
  return (
    /^(?:同意|赞同|无异议|同上|(?:i )?agree|agreed|no objections?|same here)$/iu.test(phrase) ||
    /^(?:(?:同意|赞同|无异议)[，,。 ]+)?(?:无|暂无|没有)(?:任何|其他|其它|更多|新的?)?(?:补充|观点|意见|建议|内容)$/u.test(
      phrase,
    ) ||
    /^(?:(?:(?:i )?agree|agreed|no objections?)[., ]+)?(?:nothing (?:else |more )?to add|no (?:new|further|additional) (?:ideas?|points?|comments?|suggestions?))$/iu.test(
      phrase,
    )
  )
}

export function livePolicy(team, count, prompt, language) {
  const t = translator(language)
  // Auto's local opening occupies slot zero in stored runs and checkpoints,
  // but is neither a call nor part of the user-visible budget.
  const local = team.auto ? 1 : 0
  const budget = team.callBudget - local
  // Reserve every proposal, the opening and the final review before allowing
  // any paid responses. Reservations are never returned for failed attempts.
  let used = count + 2 - local
  const published = new Map()
  const approvals = new Set()
  return {
    get remaining() {
      return budget - used
    },
    reserve() {
      used++
    },
    restore(text, sequence) {
      // A resumed transcript can suppress literal echoes, never cast votes.
      published.set(contentKey(text), sequence)
    },
    get unanimous() {
      return approvals.size === count
    },
    get hasVotes() {
      return approvals.size > 0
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
    filter(speaker, answer, current, sequence, opening = false) {
      const body = answer.text.trim()
      answer.text = answer.text.replace(controls, '')
      const key = contentKey(answer.text)
      let note
      if (body === agree && current && !prompt.includes(agree)) {
        approvals.add(speaker.id)
        note = t(...notices.confirmed)
      } else if (body === pass || (!(team.independent && opening) && quietReply(key))) {
        note = t(...notices.pass)
      } else if (body === agree || /^<concentus-(?:agree|pass)/i.test(answer.text)) {
        note = t(...notices.outdated)
      } else if (!key.trim()) {
        note = t(...notices.pass)
      } else if (published.has(key) && !(team.independent && opening)) {
        answer.finish({ status: 'skipped', note: t(...notices.duplicate), duplicateOf: published.get(key) })
        return 'duplicate'
      } else {
        published.set(key, sequence)
        approvals.clear()
        return 'publish'
      }
      answer.finish({ status: 'skipped', note })
      return 'silent'
    },
    summary(exhausted, review, resumed = false, stopped = '') {
      const reason = this.unanimous
        ? t(...notices.agreement)
        : !review
          ? t(...notices.noProposals)
          : !this.remaining
            ? t(...notices.budget)
            : stopped || (exhausted ? t(...notices.replyLimit) : t(...notices.quiet))
      const calls = review ? used : used - 1
      if (resumed)
        return (
          reason +
          t(
            `已占用 ${calls} / ${budget} 个讨论步骤（含沿用）。`,
            ` Occupied ${calls} of ${budget} discussion slots including reused steps.`,
          )
        )
      return (
        reason +
        t(`已占用 ${calls} / ${budget} 个讨论步骤。`, ` Occupied ${calls} of ${budget} discussion slots.`)
      )
    },
  }
}
