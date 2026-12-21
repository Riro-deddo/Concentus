import routes from '../shared/routes.json' with { type: 'json' }
import cloud from '../shared/cloud.json' with { type: 'json' }

const empty = {
  name: '',
  slug: '',
  effort: '',
  router: '',
  model: '',
  canonical: '',
  context: null,
  outputLimit: null,
  inputPrice: null,
  outputPrice: null,
  created: 0,
  expires: null,
  score: null,
  open: false,
  retired: false,
  rank: null,
}
const baseId = (id) => id.replace(/:(free|tee)$/, '')
function routeRow(route, entry, retired) {
  const { id, ...info } = entry ?? {}
  return {
    ...empty,
    ...info,
    ...route,
    uid: route.slug ? 'aa:' + route.slug : 'or:' + id,
    retired,
  }
}

export function assemble(directory, analysis, today) {
  const entries = directory?.models ?? []
  const live = new Map(entries.map((m) => [m.id, m]))
  const removed = new Map((directory?.removed ?? []).map((m) => [m.id, m]))
  const result = []
  const bySlug = new Map()
  const known = new Set()
  const direct = new Set()
  function add(row) {
    result.push(row)
    if (row.slug) bySlug.set(row.slug, row)
    if (row.router) known.add(row.router)
    if (row.model) direct.add(row.provider + '|' + row.model)
  }
  for (const route of routes.models) {
    const entry = live.get(route.router)
    const retired = !!route.router && !!directory && !entry
    add(routeRow(route, entry ?? removed.get(route.router), retired))
  }
  for (const entry of [...entries, ...removed.values()]) {
    const id = entry.id
    if (known.has(id)) continue
    add(routeRow({ name: entry.name, provider: 'openrouter', router: id, model: id }, entry, !live.has(id)))
  }
  for (const [provider, source] of Object.entries(cloud)) {
    for (const model of source.models) {
      if (direct.has(provider + '|' + model)) continue
      add({ ...empty, uid: 'api:' + provider + ':' + model, name: model, provider, model })
    }
  }

  // A score is never enough to authorize a new destination. Only exact, unambiguous
  // IDs may link a newly scored model to the existing OpenRouter adapter.
  let scored = []
  if (analysis) {
    const candidates = new Map()
    for (const row of result) {
      row.score = null
      if (!row.router || row.retired || row.slug || row.router.includes(':')) continue
      const id = row.router.split('/')[1].toLowerCase()
      if (!candidates.has(id)) candidates.set(id, [])
      candidates.get(id).push(row)
    }
    for (const item of analysis.models) {
      let match = bySlug.get(item.slug)
      if (!match) {
        const possible = candidates.get(item.slug)
        const only = possible?.length === 1 ? possible[0] : null
        if (only && only.name.split(': ').at(-1).toLowerCase() === item.name.toLowerCase()) match = only
      }
      if (!match) {
        match = { ...empty, uid: 'aa:' + item.slug, provider: null }
        add(match)
      }
      Object.assign(match, item)
      scored.push(match)
    }
  } else {
    const variants = new Set()
    scored = result
      .filter((r) => r.score != null && !r.retired && (!r.expires || r.expires > today))
      .sort(
        (a, b) =>
          Number(a.router.includes(':')) - Number(b.router.includes(':')) || a.router.localeCompare(b.router),
      )
      .filter((row) => {
        const identity = baseId(row.canonical || row.router)
        if (variants.has(identity)) return false
        variants.add(identity)
        return true
      })
  }
  scored
    .sort((a, b) => b.score - a.score)
    .forEach((r, i) => {
      r.rank = i + 1
    })
  return result.sort(
    (a, b) =>
      (a.rank ?? Infinity) - (b.rank ?? Infinity) || b.created - a.created || a.name.localeCompare(b.name),
  )
}

// Keep recently removed rows visible for a month. A missing router version
// never disables the independent vendor API, nor rewrites a saved task.
export function nextDirectory(previous, models, source, at, now) {
  if (models.length < 50 || models.length < (previous?.models.length ?? 0) * 0.75)
    throw Error('目录数据不完整')
  const prior = new Map(previous?.models.map((m) => [m.id, m]))
  const ids = new Set(models.map((m) => m.id))
  const removed = (previous?.removed ?? []).filter((m) => !ids.has(m.id) && now - m.removedAt < 30 * 86400000)
  const missing = [...prior.values()].filter((m) => !ids.has(m.id))
  removed.push(...missing.map((m) => ({ ...m, removedAt: now })))
  const oldScores = previous?.models.filter((m) => m.score != null).length ?? 0
  const count = models.filter((m) => m.score != null).length
  const keep = oldScores > 0 && count < Math.max(30, oldScores * 0.75)
  const changes = {
    added: previous ? models.filter((m) => !prior.has(m.id)).length : 0,
    removed: missing.length,
    prices: models.filter((m) => {
      const p = prior.get(m.id)
      return p && (m.inputPrice !== p.inputPrice || m.outputPrice !== p.outputPrice)
    }).length,
  }
  if (keep) {
    models = models.map((m) => {
      const p = prior.get(m.id)
      return { ...m, score: p?.canonical === m.canonical ? p.score : null }
    })
  }
  return { source, at, changes, models, removed, ratingsAt: keep ? previous.ratingsAt : count ? at : null }
}
