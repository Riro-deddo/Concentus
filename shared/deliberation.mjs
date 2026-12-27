import { contentKey } from './discussion-stop.mjs'
export { noNewPoints } from './discussion-stop.mjs'
import { originalTask } from './relay.mjs'

export function publicationRules(t) {
  return t(
    '发言可能与其他参与者共享。正文和审阅记录均只使用「资料 1」等通用编号，不披露原文件名、路径、个人标识、密钥或私密原文。仅在用户允许共享且确有必要时引用非敏感片段，否则省略引文。',
    'Other participants may see your response. In both answers and review records use generic labels such as “Material 1”. Never disclose original filenames, paths, private identifiers, secrets or private excerpts. Quote only relevant, non-sensitive passages the user has authorized for sharing. Otherwise omit quotations.',
  )
}

// This is deliberately a closed interface. No plan, author, peer response or
// model-generated criterion belongs in an independent first draft.
export function independentPrompt(prompt, t) {
  return [
    originalTask(prompt, t),
    t(
      '独立首答。请自行完成原始任务，不透露身份。格式允许时，首行写出具体结论，再简述可核查的依据。若引用资料，请注明通用编号，另起一行写「依据：“附件原文”」，逐字摘录连续 12 至 180 字。若有影响结论的疑点，另起一行写「未决：具体问题」。不要编造依据、来源或测试结果。创作或严格限定格式的任务优先直接交付成果。',
      'Independent draft. Complete the original task without identifying yourself. Where the format allows, give your specific conclusion on the first line and concise, checkable support below. If citing supplied material, use a generic label and add a line ‘Evidence: “exact excerpt from attachment”’ quoting 12–180 consecutive characters verbatim. Flag material uncertainty on its own line as “Open issue: specific concern”. Never invent evidence, sources or test results. Prioritize the requested deliverable for creative or strict-format tasks.',
    ),
    publicationRules(t),
  ].join('\n\n')
}

export function critique(t, challenge = false) {
  return [
    challenge &&
      t(
        '反例审查。优先检查这份主张最可能失效的情形，特别检查一致意见是否依赖同一未经检验的前提。若有疑点，提出能区分不同结论的检验办法，不为反对而反对。',
        'Counterexample check. Test where this claim is most likely to fail, especially if agreement rests on one unchecked premise. If in doubt, propose a test that distinguishes the alternatives. Avoid manufactured objections.',
      ),
    t(
      '把开场建议仅当作待核查的角度。只记录能影响结论的变化和可核查的依据。修正时写「修订：原主张 → 新主张 · 原因」，有实质疑点时另起一行写「未决：具体问题」。不得编造检验结果。',
      'Treat opening suggestions as potential checks only. Report material changes and checkable evidence. For a correction write “Revision: previous claim → new claim · why”. Flag material uncertainties on their own line as “Open issue: specific concern”. Never invent test results.',
    ),
    publicationRules(t),
  ]
    .filter(Boolean)
    .join('\n')
}

export function finalCheck(t) {
  return (
    t(
      '开场建议只供核查，不能决定结论。即使首答趋同，也要主动寻找能推翻结论的反例，核对少数意见和每项未决问题。同一来源被重复引用只能算一份依据。区分建议进行的检验和确实完成的检验，无充分依据时保留不确定性。',
      'Use opening suggestions as checks only. Even when drafts match, seek a counterexample, examine minority views and address every open issue. Repeated citations to the same source count only once. Distinguish proposed tests from completed checks. Preserve uncertainty where support is insufficient.',
    ) +
    '\n' +
    publicationRules(t)
  )
}

// These signals only prioritize a check or withhold an unqualified vote.
// No text heuristic can establish either truth or agreement.
export function emptyIssue(line) {
  // Only discard an entire empty declaration. “暂无依据…” and “None of
  // the sources…” remain concerns, even when preceded by the same label.
  return /^(?:未决\s*[:：]\s*(?:暂时?|目前)?(?:无|没有)(?:未决(?:问题|事项)?)?|(?:暂时?|目前)?(?:无|没有)未决(?:问题|事项)|(?:open issues?\s*[:：]\s*)?(?:i have |there are )?no (?:open|unresolved) (?:issues?|questions?)|open issues?\s*[:：]\s*(?:none|n\/a))\s*[。.!！]?$/iu.test(
    line.trim(),
  )
}

export function hasConcern(report) {
  const text = report
    .split('\n')
    .filter((line) => !emptyIssue(line))
    .join('\n')
  return /未决|尚未解决|待核实|无法核实|仍有保留|存疑|证据不足|依据不足|不同意|不赞同|反对|有分歧|不确定|\b(?:open issues?|unresolved|unverified|uncertain|unsure|disagree|dispute|insufficient evidence|cannot (?:verify|confirm)|not convinced|i object|object to|(?:do not|don['’]t) agree)\b/iu.test(
    text,
  )
}

function citesInput(text, prompt, sharedMaterial) {
  // Bound work on a reply containing thousands of tiny quotation marks.
  const quotes = /["“「]([^"“”「」\r\n]{12,180})["”」]/gu
  let checked = 0
  for (const [, quote] of text.matchAll(quotes)) {
    if (quote.trim().length >= 12 && (prompt.includes(quote) || sharedMaterial?.includes(quote))) return true
    if (++checked === 8) break
  }
  return false
}

// An identical title above two different recommendations is not a reason
// to skip checks. Ignore only lines consisting entirely of a citation.
function body(report) {
  return report
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !emptyIssue(line) && !/^(?:(?:依据|evidence)[:：] *)?["“「][^"“”「」]{12,180}["”」]$/iu.test(line))
    .join('\n')
}

export function focusDrafts(drafts, prompt, sharedMaterial) {
  const concern = drafts.find((m) => hasConcern(m.report))
  if (concern) return { target: concern.id }
  const claims = drafts.map(({ report }) => contentKey(report.trim().split('\n', 1)[0].trim()))
  const counts = new Map()
  for (const claim of claims) counts.set(claim, (counts.get(claim) ?? 0) + 1)
  if (counts.size > 1) {
    const minority = Math.min(...counts.values())
    return { target: drafts[claims.findIndex((key) => counts.get(key) === minority)].id }
  }
  const unsupported = drafts.find((m) => m.shortened || !citesInput(m.report, prompt, sharedMaterial))
  if (unsupported) return { target: unsupported.id }
  const first = body(drafts[0].report)
  const different = drafts.find((m) => body(m.report) !== first)
  if (different) return { target: different.id }
  // Identical headings do not establish that two different times, amounts
  // or conditions in the cited lines agree. Leave that decision to review.
  const evidence = (report) =>
    report
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && !emptyIssue(line))
      .join('\n')
  const firstEvidence = evidence(drafts[0].report)
  const other = drafts.find((draft) => evidence(draft.report) !== firstEvidence)
  return other ? { target: other.id, differentQuotes: true } : { matchingCitations: true }
}
