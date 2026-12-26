import { locale, t } from './i18n'
import routes from '../shared/routes.json'
import { type Provider, type Client, isCloud, fromList, clientsByProvider } from './data'

export type Item = {
  uid: string
  name: string
  slug: string
  effort: string
  score: number | null
  provider: Provider | null
  creator?: string
  model: string
  router: string
  canonical: string
  rank: number | null
  inputPrice: number | null
  outputPrice: number | null
  context: number | null
  outputLimit: number | null
  created: number
  expires: string | null
  retired: boolean
  open: boolean
}
export type Catalog = {
  networkRevision?: string
  policyBlocked?: boolean
  policyReview?: string
  auto: boolean
  offline: boolean
  accounts: boolean
  keyType: 'env' | 'session' | null
  syncing: boolean
  iconSync?: {
    localOnly?: boolean
    enabled: boolean
    active: boolean
    revision: string
    cached: number
    pending: number
    issue: string
  }
  directoryAt: string | null
  checkedAt: string | null
  nextAt: string | null
  ratingsAt: string | null
  version: string | null
  source: 'builtin' | 'openrouter' | 'github'
  changes: { added: number; removed: number; prices: number } | null
  issues: string[]
  items: Item[]
}

const empty = {
  effort: '',
  score: null,
  rank: null,
  inputPrice: null,
  outputPrice: null,
  context: null,
  outputLimit: null,
  created: 0,
  expires: null,
  retired: false,
  open: false,
  canonical: '',
}
export const builtins: Item[] = routes.models.map((r) => ({
  ...empty,
  ...r,
  uid: 'aa:' + r.slug,
  provider: r.provider as Provider,
}))

// A new public offer can use a direct route only once that exact vendor ID
// is confirmed by the user's own provider. Never infer an ID from a title.
const publishers = new Map<string, Provider>([
  ['openai', 'openai'],
  ['anthropic', 'anthropic'],
  ['google', 'google'],
  ['x-ai', 'xai'],
  ['mistralai', 'mistral'],
  ['moonshotai', 'moonshot'],
  ['deepseek', 'deepseek'],
  ['subquadratic', 'subq'],
  ['meta', 'meta'],
  ['tencent', 'hunyuan'],
])
export function withAccounts(base: Item[], clients: Client[]) {
  const existing = new Set(base.map((m) => m.provider + '|' + m.model))
  const items = base.map((m) => {
    if (m.provider !== 'openrouter' || m.retired || m.router.includes(':')) return m
    const [publisher, model] = m.router.split('/')
    const provider = publishers.get(publisher)
    if (!provider || !model || existing.has(provider + '|' + model)) return m
    if (
      !clients.some(
        (c) =>
          (c.id === provider && (c.accountModels?.includes(model) || c.verifiedModels?.includes(model))) ||
          (clientsByProvider[provider]?.includes(c.id) && c.verifiedModels?.includes(model)),
      )
    )
      return m
    return { ...m, provider, model }
  })
  const ids = new Set(items.map((m) => m.provider + '|' + m.model))
  for (const m of items) if (m.router) ids.add('openrouter|' + m.router)
  // Add vendor entries before their CLI counterparts to avoid duplicate
  // rows for the same exact model while keeping distinct access routes.
  for (const c of [...clients].sort((a, b) => Number(isCloud(b.id)) - Number(isCloud(a.id)))) {
    const extra = [
      ...(c.accountModels ?? (fromList(c.id) || isCloud(c.id) ? c.models : [])),
      ...(c.verifiedModels ?? []),
      ...(c.deniedModels ?? []),
    ]
    for (const model of extra) {
      const key = c.id + '|' + model
      if (!model || ids.has(key)) continue
      if (
        Object.entries(clientsByProvider).some(
          ([vendor, cli]) => cli?.includes(c.id) && ids.has(vendor + '|' + model),
        )
      )
        continue
      ids.add(key)
      items.push({
        ...empty,
        uid: 'account:' + key,
        slug: '',
        provider: c.id,
        name: model,
        model,
        router: c.id === 'openrouter' ? model : '',
      })
    }
  }
  return items
}
export const policyLabels = {
  get fixed() {
    return t('固定版本', 'Pinned')
  },
  get latest() {
    return t('跟随最新', 'Latest version')
  },
  get smart() {
    return t('智能优选', 'Smart pick')
  },
  get value() {
    return t('性价比优先', 'Best value')
  },
  get domestic() {
    return t('国内优先', 'Prefer China-based providers')
  },
}
export function shortDate(date?: string | null) {
  return date
    ? new Date(date).toLocaleString(locale(), {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : t('暂无记录', 'No data yet')
}
export function inactive(m: Item, today: string) {
  return m.retired || !!(m.expires && m.expires <= today)
}
