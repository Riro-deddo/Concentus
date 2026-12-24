import { translator } from '../shared/language.mjs'

const key = (step) => step.provider + '|' + step.model

// Per-service, bounded latency estimates. Never keep file names, tasks or answers.
export function createTimings() {
  const times = new Map()
  return {
    record(step, ms) {
      const id = key(step)
      const old = times.get(id)
      times.delete(id)
      if (times.size >= 256) times.delete(times.keys().next().value)
      times.set(id, old == null ? ms : old * 0.7 + ms * 0.3)
    },
    get: (step) => times.get(key(step)),
  }
}

function assignedByUser(prompt, count) {
  const assignments = new Map()
  // Only explicit numeric member labels in the user's own task can bind work.
  // Don't split code, file contents or another model's response into instructions.
  const prose = prompt.replace(/^`{3}[^\n]*\n[\s\S]*?^(?:`{3})[ \t]*\r?$/gm, '')
  const parts = prose.split(/(?:^|[。；;\n]|(?<=\.)[ \t]+)[ \t]*(?:成员|member)\s*#(\d{1,4})\s*[:：\-]?\s*/i)
  for (let i = 1; i < parts.length; i += 2) {
    const index = Number(parts[i]) - 1
    const text = parts[i + 1].split(/(?:。|\n|\. )\s*(?:最后|最终|finally|in summary)/i)[0].trim()
    if (index >= 0 && index < count && text && text.length <= 1000) assignments.set(index, text)
  }
  return assignments
}

export function routeWork({ prompt, team, language, mode, context }, steps, timings) {
  const t = translator(language)
  const assigned = assignedByUser(prompt, steps.length)
  const members = steps.map((step, i) => {
    const latency = timings.get(step)
    const coding = /coder|codex|code[-_./]|qwencli/i.test(step.model + ' ' + step.provider)
    return { i, latency, coding }
  })
  // Give slower routes a head start when concurrency is constrained. Use known
  // speed and coding specialization to distribute only still-unassigned work.
  const order = [...members].sort((a, b) => (b.latency ?? 0) - (a.latency ?? 0)).map((m) => m.i)
  // A previewed assignment must not change if another task finishes between
  // preview and execution. Latency still affects the order in the queue.
  const score = (m) =>
    (m.i === team.lead ? 1 : 0) +
    (m.coding ? 1 : 0) -
    (context ? 0 : Math.log2(1 + (m.latency ?? 10_000) / 10_000))
  const free = members.filter((m) => !assigned.has(m.i)).sort((a, b) => score(b) - score(a))
  const roles =
    mode === 'read'
      ? [
          t('依据所选文件定位问题，说明原因。', 'Identify the issue and root cause in the selected files.'),
          t('独立核对结论的边界条件与反例。', 'Independently check boundary conditions and counterexamples.'),
          t('评估可行方案的依赖与风险。', 'Assess dependencies and risks of possible solutions.'),
        ]
      : [
          t('实现主要修改，给出必要的代码。', 'Implement the core change with precise code.'),
          t(
            '只负责测试与边界用例。除非任务要求，不新增文件。',
            'Focus on tests and edge cases. Add files only when requested.',
          ),
          t(
            '检查接口、兼容性和错误处理，给出具体修正。',
            'Check interfaces, compatibility and error handling. Propose concrete corrections.',
          ),
          t(
            '核对数据流和性能，给出最小修正。',
            'Check data flow and performance and propose minimal corrections.',
          ),
        ]
  // Only fill missing roles first when the user has already named some contributors.
  const reserved = new Set()
  if (mode !== 'read') {
    for (const task of assigned.values()) {
      if (/实现|修复|implement|fix\b/i.test(task)) reserved.add(0)
      if (/测试|用例|\btests?\b/i.test(task)) reserved.add(1)
    }
  }
  const available = roles.filter((_, i) => !reserved.has(i))
  for (const [rank, m] of free.entries()) assigned.set(m.i, available[rank % available.length])
  return { order, tasks: members.map(({ i }) => assigned.get(i)) }
}
