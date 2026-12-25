import { validModel } from './model-id.mjs'
import web from './web.json' with { type: 'json' }

// Profiles are local aggregates. A measurement describes an actual model call,
// never a cached row, an unfilled slot or the automatic local planning step.
const kinds = new Set(['writing', 'structured', 'math', 'code', 'analysis', 'general'])
const maxRows = 256
const maxAttempts = 1024
const maxMs = 3_600_000

export function taskKind(prompt) {
  if (
    /^(?:请|帮我|please\s+)*(?:用(?:英|中|日|法|德)文)?(?:翻译|译成|润色|改写|缩写|translate\b|proofread\b|rephrase\b|rewrite\b)/i.test(
      prompt.trim(),
    )
  )
    return 'writing'
  if (/\b(?:jsonl?|csv|tsv|xml|yaml)\b|提取字段|结构化|抽取信息|\bstructured output\b/i.test(prompt))
    return 'structured'
  if (
    /代码|编程|修复|调试|排查|回滚|架构|数据库|\b(?:code|programming|function|debug|rollback|architecture|database)\b/i.test(
      prompt,
    )
  )
    return 'code'
  if (
    /算式|计算|方程|数学|算术|核算|求和|总计|百分比|\b(?:arithmetic|calculate|compute|math|equation|sum)\b|\d\s*[+×÷*/=]\s*\d/i.test(
      prompt,
    )
  )
    return 'math'
  if (
    /分析|对比|比较|评[估审]|审[查核阅]|权衡|讨论|方案|风险|\b(?:analy[sz]e|analysis|compare|review|assess|debate|risks?)\b/i.test(
      prompt,
    )
  )
    return 'analysis'
  if (/撰写|写一|总结|概括|文案|翻译|润色|\b(?:write|summari[sz]e|translate|proofread)\b/i.test(prompt))
    return 'writing'
  return 'general'
}

function identity(ref) {
  const { provider, model } = ref ?? {}
  return typeof provider === 'string' &&
    /^[a-z][a-z0-9_-]{0,63}$/i.test(provider) &&
    typeof model === 'string' &&
    (!model || validModel.test(model))
    ? provider + '|' + model.toLowerCase()
    : ''
}

const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max

export function cleanProfiles(value) {
  if (!Array.isArray(value)) return []
  const result = []
  const seen = new Set()
  for (const row of value.slice(0, maxRows)) {
    const id = identity(row)
    if (!id || !kinds.has(row.kind)) continue
    const key = id + '|' + row.kind
    const { provider, model, kind, attempts, successes, checks, passed, plans, planned, timed, totalMs } = row
    if (
      seen.has(key) ||
      !count(attempts, maxAttempts) ||
      !attempts ||
      !count(successes, attempts) ||
      !count(checks, successes) ||
      !count(passed, checks) ||
      !count(plans, attempts) ||
      !count(planned, Math.min(successes, plans)) ||
      !count(timed, successes) ||
      !count(totalMs, timed * maxMs)
    )
      continue
    seen.add(key)
    result.push({
      provider,
      model,
      kind,
      attempts,
      successes,
      checks,
      passed,
      plans,
      planned,
      timed,
      totalMs,
    })
  }
  return result
}

export function recordPerformance(profiles, ref, prompt, sample) {
  const rows = cleanProfiles(profiles)
  const id = identity(ref)
  if (!id || typeof sample?.ok !== 'boolean') return rows
  const kind = taskKind(prompt)
  const index = rows.findIndex((row) => row.kind === kind && identity(row) === id)
  const row =
    index < 0
      ? {
          provider: ref.provider,
          model: ref.model,
          kind,
          attempts: 0,
          successes: 0,
          checks: 0,
          passed: 0,
          plans: 0,
          planned: 0,
          timed: 0,
          totalMs: 0,
        }
      : rows.splice(index, 1)[0]
  // Give recent results more weight once a bucket is full. Keep the mean
  // duration intact even if the count of timed requests was odd.
  if (row.attempts === maxAttempts) {
    const mean = row.timed ? row.totalMs / row.timed : 0
    for (const key of ['attempts', 'successes', 'checks', 'passed', 'plans', 'planned', 'timed'])
      row[key] = Math.floor(row[key] / 2)
    row.totalMs = Math.round(mean * row.timed)
  }
  row.attempts++
  if (sample.ok) {
    row.successes++
    if (typeof sample.passed === 'boolean') {
      row.checks++
      if (sample.passed) row.passed++
    }
    if (Number.isFinite(sample.elapsedMs) && sample.elapsedMs >= 0) {
      row.timed++
      row.totalMs += Math.min(maxMs, Math.round(sample.elapsedMs))
    }
  }
  if (typeof sample.planned === 'boolean') {
    row.plans++
    if (sample.ok && sample.planned) row.planned++
  }
  return [row, ...rows.slice(0, maxRows - 1)]
}

// A size tag is a weak cold-start signal only. Do not rank vendors or infer
// capacity from version numbers or context-window lengths.
function smallModel(model) {
  const tag = /(?:^|[-_:/])(\d{1,4}(?:\.\d{1,3})?)([bm])(?:$|[-_:/\.])/i.exec(model)
  return !!tag && Number(tag[1]) <= (tag[2].toLowerCase() === 'b' ? 3 : 3000)
}

export function rankModels(prompt, ids, context, planning = false) {
  const kind = taskKind(prompt)
  const history = new Map()
  for (const row of cleanProfiles(context?.profiles)) {
    const id = identity(row)
    const aggregate = history.get(id) ?? { plans: 0, planned: 0 }
    // Valid delegation is a separate skill, transferable across categories.
    aggregate.plans += row.plans
    aggregate.planned += row.planned
    if (row.kind === kind) aggregate.task = row
    history.set(id, aggregate)
  }
  return ids
    .map((id) => {
      const ref = Object.hasOwn(context?.models ?? {}, id) ? context.models[id] : undefined
      const key = identity(ref)
      if (!key) return { id, key, score: 0, backup: false }
      const { plans = 0, planned = 0, task = {} } = history.get(key) ?? {}
      const { attempts = 0, successes = 0, checks = 0, passed = 0, timed = 0, totalMs = 0 } = task
      // Four neutral observations prevent one exceptionally quick answer from
      // outweighing quality. A response with no applicable check earns no pass.
      const reliability = (successes + 3) / (attempts + 4) - 0.75
      const quality = (passed + 3) / (checks + 4) - 0.75
      const delegation = (planned + 3) / (plans + 4) - 0.75
      const speed = timed ? (timed / (timed + 4)) * (10_000 / (10_000 + totalMs / timed) - 0.5) : 0
      const small = smallModel(ref.model)
      const prior = small ? -0.14 * (4 / (4 + (planning ? plans : checks))) : 0
      const score =
        prior +
        0.45 * reliability +
        0.05 * speed +
        (planning ? 0.95 * delegation + 0.2 * quality : 0.8 * quality)
      const backup =
        !Object.hasOwn(web, ref.provider) &&
        (!small || (checks >= 4 && passed / checks >= 0.9)) &&
        (attempts < 2 || successes / attempts >= 0.5) &&
        (!checks || passed / checks >= 0.5)
      return { id, key, score, backup }
    })
    .sort((a, b) => b.score - a.score)
}
