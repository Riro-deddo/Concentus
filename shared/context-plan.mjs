import { localTag } from './model-id.mjs'

// File controls are scoped to a project. Bind overrides to a route, never to
// the position a different model happens to occupy after editing the team.
export const contextKey = ({ provider, model }) => provider + '|' + model
export const localMember = ({ provider, model }) => provider === 'ollama' && localTag(model)

export function normalizeContext(value, paths, steps) {
  const selected = new Set(paths)
  const indices = new Map(steps.map((m, i) => [contextKey(m), i]))
  const keep = (items) => items?.filter((path) => selected.has(path)) ?? []
  const localOnly = keep(value.localOnly)
  const excluded = keep(value.excluded)
  const assignments = Object.entries(value.assignments ?? {})
    .filter(([path]) => value.mode === 'smart' && selected.has(path) && !excluded.includes(path))
    .map(([path, ids]) => {
      const mapped = ids.map((i) => (value.memberKeys ? indices.get(value.memberKeys[i]) : i))
      return [path, mapped.filter((i) => Number.isInteger(i) && i >= 0 && i < steps.length)]
    })
  return {
    mode: value.mode,
    ...(localOnly.length && { localOnly }),
    ...(excluded.length && { excluded }),
    ...(assignments.length && { assignments: Object.fromEntries(assignments) }),
  }
}

function category(path) {
  if (/(?:^|[./_-])(?:tests?|spec|__tests__)(?:[./_-]|$)/i.test(path)) return 'test'
  if (/(?:^|\/)docs?\/|\.(?:mdx?|rst|txt)$/i.test(path)) return 'doc'
  if (/\.(?:[jt]sx|html?|s?css|sass|less|vue|svelte|astro|svg)$/i.test(path)) return 'ui'
  if (
    /(?:^|[./_-])(?:api|schema|server|backend|routes?|db|database|types?)(?:[./_-]|$)|\.(?:sql|graphql)$/i.test(
      path,
    )
  )
    return 'api'
  if (/\.(?:toml|ya?ml|jsonc?|gradle|ini)$/i.test(path)) return 'config'
  return 'code'
}
const intent = {
  test: /测试|用例|回归|边界|\b(?:tests?|testing|specs?|regression|edge cases?)\b/i,
  ui: /界面|页面|前端|样式|布局|\b(?:ui|layout|frontend|css|style|design)\b/i,
  doc: /文档|说明书|使用指南|\b(?:docs?|documentation|readme)\b/i,
  api: /接口|数据|后端|服务端|兼容|\b(?:api|database|schema|interfaces?|server|backend)\b/i,
  config: /配置|依赖|部署|\b(?:config|deploy|dependencies|build)\b/i,
  code: /实现|修改|修复|定位|\b(?:fix|implement|core|cause|change)\b/i,
}
const stem = (path) => path.replace(/\.[^./]+$/, '')
function mentions(task, path) {
  const name = path.split('/').at(-1)
  return task.includes(path) || task.includes(name)
}

// Resolve direct references exclusively against the selected snapshot. No
// import is executed and no additional path is ever opened or discovered.
function dependencies(files) {
  const targets = new Map()
  for (const { path } of files) {
    for (const id of [path, stem(path), stem(path).replace(/\/index$/, '')]) {
      if (targets.has(id) && targets.get(id) !== path) targets.set(id, null)
      else targets.set(id, path)
    }
  }
  return new Map(
    files.map(({ path, content }) => {
      const linked = new Set()
      const imports = /(?:\bfrom|\bimport|\brequire|@import|#include)\s*\(?\s*['"]([^'"\r\n]{1,240})['"]/g
      for (const [, target] of content.matchAll(imports)) {
        const parts = target.startsWith('.') ? path.split('/').slice(0, -1) : []
        for (const segment of target.split('/')) {
          if (segment === '..') parts.pop()
          else if (segment && segment !== '.') parts.push(segment)
        }
        const key = parts.join('/')
        const dependency = targets.get(key) ?? targets.get(stem(key))
        if (dependency && dependency !== path) linked.add(dependency)
      }
      if (/\.pyi?$/i.test(path)) {
        for (const [, target] of content.matchAll(/^\s*(?:from|import)\s+([\w.]{1,240})/gm)) {
          const name = target.replace(/^\./, '').replaceAll('.', '/')
          const dependency =
            targets.get(name) ?? targets.get([...path.split('/').slice(0, -1), name].join('/'))
          if (dependency && dependency !== path) linked.add(dependency)
        }
      }
      return [path, linked]
    }),
  )
}

export function allocateContext({ prompt, steps, speed, context }, files, tasks) {
  const paths = files.map((f) => f.path)
  if (context?.mode !== 'smart' || steps.length === 1) return steps.map(() => paths)
  const rules = context.assignments ?? {}
  const members = tasks.map((task, index) => ({ index, task, paths: new Set(), load: 0 }))
  const available = []
  const add = (member, file) => {
    member.paths.add(file.path)
    member.load += 1 + Math.log2(1 + file.content.length / 1024)
  }
  const explicit = (path) => Object.hasOwn(rules, path)
  for (const file of files) {
    if (explicit(file.path)) {
      for (const i of rules[file.path]) add(members[i], file)
      continue
    }
    const kind = category(file.path)
    const focused = mentions(prompt, file.path) || intent[kind].test(prompt)
    const scores = tasks.map(
      (task) =>
        (mentions(task, file.path) ? 100 : 0) +
        (intent[kind].test(task) ? 12 : 0) +
        (kind !== 'test' && intent.test.test(task) ? -3 : 0) +
        (focused && kind === 'code' && intent.code.test(task) ? 3 : 0),
    )
    available.push({ file, scores, priority: Math.max(...scores) + Number(focused) })
  }
  // Assign explicit file mentions first. Balance equally relevant files by
  // size and stable team order, independent of previous model response times.
  available.sort((a, b) => b.priority - a.priority)
  for (const { file, scores } of available) {
    const score = (m) => scores[m.index] - Math.min(30, m.load)
    const owner = members.reduce((a, b) => (score(b) > score(a) ? b : a))
    add(owner, file)
  }
  // Even a member assigned only tests may need the implementation if the
  // project contains no test file. Never override an explicit recipient list.
  if (available.length)
    for (const m of members) {
      if (m.paths.size) continue
      const best = available.reduce((a, b) => (b.scores[m.index] > a.scores[m.index] ? b : a))
      add(m, best.file)
    }
  if (speed !== 'fast') {
    const edges = dependencies(files)
    for (const member of members) {
      for (let hop = 0; hop < (speed === 'deep' ? 2 : 1); hop++) {
        for (const path of [...member.paths])
          for (const dependency of edges.get(path)) if (!explicit(dependency)) member.paths.add(dependency)
      }
    }
  }
  return members.map((m) => paths.filter((path) => m.paths.has(path)))
}
