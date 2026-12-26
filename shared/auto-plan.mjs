import { checkInstructions } from './answer-checks.mjs'
import { rankModels } from './model-performance.mjs'
import web from './web.json' with { type: 'json' }

// Local, deterministic and deliberately conservative. Never inspect a private
// attachment's contents or contact a model to decide who should see it.
function difficulty(prompt) {
  // Classify the requested work, not literal output or a list of actions the
  // user declined. Keep explicit analysis requests outside quotes intact.
  const text = prompt
    .trim()
    .replace(/“[^“”]*”|‘[^‘’]*’|「[^「」]*」|"[^"\n]*"|'[^'\n]*'|\x60[^\x60\n]*\x60/g, ' ')
    .replace(
      /(?:不需要|无需|不必|不要|不用)(?:(?:分析|审查|审核|评估|验证|核实|比较|讨论|对比)(?:或|和|及|、)?)+/g,
      '',
    )
    .replace(
      /\b(?:no need to|do not|don't|without)\s+(?:analy[sz]e|analysis|review|compare|discuss|verify|discussion)(?:\s+(?:or|and)\s+(?:analy[sz]e|analysis|review|compare|discuss|verify|discussion))*\b/gi,
      '',
    )
  if (
    /^(?:请|帮我|please\s+)*(?:用(?:英|中|日|法|德)文)?(?:(?:将|把)[^，。！？；\n]{0,500}(?:翻译|译成|译为)|翻译|译成|润色|改错|纠正错别字|改写|缩写|translate\b|proofread\b|rephrase\b|rewrite\b)/i.test(
      text,
    ) &&
    !/(?:并且?|然后|同时|再|[，。！？；\n]|and\s+|then\s+)\s*(?:请|再)?(?:分析|审查|评估|比较|验证|analy[sz]e|review|assess|compare|verify)/i.test(
      text,
    )
  )
    return 'direct'
  if (
    /安全审[计查]|生产环境|数据迁移|数据库迁移|回滚|上线风险|权限设计|威胁建模|架构设计|设计.{0,16}架构|故障排查|根因|医疗决策|投资决策|\b(?:security (?:audit|review)|production|migration|rollback|threat model|root cause|architecture|diagnos(?:e|is))\b/i.test(
      text,
    )
  )
    return 'complex'
  const analysis =
    /分析|对比|比较|取舍|权衡|评[估审]|审[查核阅]|辩论|论证|优缺点|方案|核实|验证|风险|证据|可行性|可靠性|集思广益|讨论|规划|设计|\b(?:analy[sz]e|analysis|compar\w*|trade[ -]?offs?|advise|evaluate|assess|review|debate|risks?|evidence|verify|plan|design|alternatives|brainstorm)\b/i.test(
      text,
    )
  const compound = /[;；\n][^;；\n]*[;；\n]|(?:并且|然后|同时|以及|and then|in addition)/i.test(text)
  if (analysis && (compound || text.length > 1200)) return 'complex'
  return analysis || compound || text.length > 1200 ? 'review' : 'direct'
}

export function pickLead({ prompt, selected, lead, blind }, context) {
  if (lead && selected.includes(lead)) return lead
  if (blind) return selected[0]
  return context ? rankModels(prompt, selected, context, true)[0]?.id : selected[0]
}

export function autoPlan({ prompt, selected, materials = [], turns, demo }, context) {
  const level = difficulty(prompt)
  const target = level === 'direct' ? 1 : level === 'review' ? 2 : 3
  // Honour explicit recipients even on a short request. allocateMaterials
  // rejects a stale recipient instead of retargeting it to the next model.
  const assigned = new Set(materials.map((m) => m.to).filter((id) => id && id !== '*'))
  const pool = [...new Set(selected)]
  const required = new Set(pool.filter((id) => assigned.has(id)))
  const pinned = required.size
  const ranked = context && rankModels(prompt, pool, context)
  for (const id of ranked ? ranked.map((row) => row.id) : pool) {
    if (required.size >= target) break
    required.add(id)
  }
  const ids = pool.filter((id) => required.has(id))
  const n = ids.length
  let backup
  if (ranked && n > 1) {
    // The engine reviews with the final slot. Keep existing order on ties,
    // and always move the whole slot so material follows its intended owner.
    const best = ranked.find((row) => required.has(row.id))
    const current = ranked.find((row) => row.id === ids.at(-1))
    if (best.score > current.score) ids.push(...ids.splice(ids.indexOf(best.id), 1))
  } else if (
    ranked &&
    n === 1 &&
    level === 'direct' &&
    !materials.length &&
    !turns?.length &&
    !demo &&
    checkInstructions(prompt).length
  ) {
    const first = ranked[0]
    if (first.key && !Object.hasOwn(web, context.models[first.id].provider))
      backup = ranked.find((row) => row.key !== first.key && row.backup && row.score >= first.score - 0.1)?.id
  }
  const base = n > 1 ? n + 1 : n
  const extra = n < 2 || level === 'direct' ? 0 : level === 'review' ? 2 : 3
  return {
    level,
    selected: ids,
    limited: n < target,
    pinned,
    base,
    maxCalls: base + (backup ? 1 : Math.min(n, extra)),
    ...(backup && { backup }),
  }
}

export function autoDescription(plan, t) {
  const { level, selected, limited, pinned, base, maxCalls } = plan
  const reason =
    level === 'direct'
      ? t('直接作答', 'Direct task')
      : level === 'review'
        ? t('需要交叉核对', 'Cross-check')
        : t('复杂或高风险任务', 'Complex or high-impact task')
  const count = selected.length
  const calls = base === maxCalls ? String(base) : base + '–' + maxCalls
  return [
    reason,
    limited && t('候选不足，按已选数量执行', 'Limited by your selection'),
    pinned > 0 && t('保留指定收件人', 'Named recipients included'),
    plan.backup && t('校验失败时可追加复核', 'An extra review is available if checks fail'),
    t(count + ' 个模型', count + (count === 1 ? ' model' : ' models')),
    t(calls + ' 次调用', calls + (maxCalls === 1 ? ' call' : ' calls')),
  ]
    .filter(Boolean)
    .join(' · ')
}
