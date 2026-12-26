import { isCloud, type Client, type Spec, type Step, sources } from './data'
import { t } from './i18n'

// Scan only outbound fields. Keep fixed labels, never the matching text,
// file names, user-supplied model IDs, or credentials.
const localPath =
  /(?:^|[^a-z0-9_])(?:[a-z]:[\\/]|\\\\[^\s\\]+\\|file:\/\/|~\/|\/(?:Users|Volumes|home|private|var|mnt|tmp|etc|root|opt|usr)\/)/i
const localHost =
  /\blocalhost\b|(?:^|[^\da-f:])(?:::1|(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[a-f\d:]{0,33}:[a-f\d]{1,4})(?![\da-f:])/i
const localV4 =
  /(?:^|[^\d.])((?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.(?:\d{1,3}\.){1,2}\d{1,3})(?!\d|\.\d)/g

function localNetwork(text: string) {
  if (localHost.test(text)) return true
  for (const [, address] of text.matchAll(localV4)) {
    const parts = address.split('.')
    if (parts.length === 4 && parts.every((part) => Number(part) <= 255)) return true
  }
  return false
}

function warnings(spec: Spec, steps: Step[], context?: string[]) {
  const found = new Map<string, Set<string>>()
  function inspect(source: string, text?: string) {
    if (!text) return
    const kinds = found.get(source) ?? new Set<string>()
    if (localPath.test(text)) kinds.add(t('本机路径', 'Local path'))
    if (localNetwork(text)) kinds.add(t('局域网地址', 'Local network address'))
    if (kinds.size) found.set(source, kinds)
  }
  inspect(
    spec.thread ? t('任务与对话上下文', 'Task and conversation') : t('任务正文', 'Task text'),
    spec.prompt,
  )
  inspect(t('共享资料', 'Shared material'), spec.sharedMaterial)
  for (const s of steps) {
    if (!isCloud(s.provider)) continue
    const recipient = ' · ' + sources[s.provider].name
    inspect(t('定向资料', 'Directed material') + recipient, s.material)
    if (spec.mode === 'relay' && !spec.tokenLimit)
      inspect(t('步骤指令', 'Step instructions') + recipient, s.instruction)
  }
  for (const text of context ?? []) inspect(t('续跑上下文', 'Resume context'), text)
  return [...found].map(([source, kinds]) => source + ' · ' + [...kinds].join(t('、', ', ')))
}

// Only summarize the connections selected for this request. Never display
// proxy addresses, credentials or unrelated account metadata in the transcript.
export function ApiSummary({
  clients,
  steps,
  prior,
  spec,
  context,
  edit,
}: {
  clients: Client[]
  steps: Step[]
  prior?: Record<string, number>
  spec: Spec
  context?: string[]
  edit?: () => void
}) {
  if (spec.demo || !steps.some((s) => isCloud(s.provider))) return null
  const selected = clients.filter((c) => c.apiStatus && steps.some((s) => s.provider === c.id))
  const notices = warnings(spec, steps, context)
  const details = selected.filter(
    (c) =>
      c.apiStatus?.enabled || c.apiStatus?.maxCalls || c.apiStatus?.maxOutput || prior || selected.length > 1,
  )
  if (!details.length && !notices.length) return null
  return (
    <section className="material-summary api-summary">
      {details.map((c) => {
        const { enabled, maxCalls, maxOutput } = c.apiStatus!
        const used = prior?.[c.id] ?? 0
        return (
          <div key={c.id}>
            <b>{sources[c.id].name}</b>
            {' · '}
            {enabled ? t('自定义代理', 'Custom proxy') : t('沿用当前网络', 'Current network')}
            <small>
              {[
                maxCalls &&
                  (prior
                    ? t(
                        '剩余 ' + Math.max(0, maxCalls - used) + ' 次',
                        'Remaining calls · ' + Math.max(0, maxCalls - used),
                      )
                    : t('每个任务最多 ' + maxCalls + ' 次', 'Up to ' + maxCalls + ' calls per task')),
                maxOutput &&
                  t('单次最多输出 ' + maxOutput + ' Token', 'Up to ' + maxOutput + ' output tokens per call'),
                c.id !== 'openrouter' && t('费用未知', 'Cost unknown'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
        )
      })}
      {notices.length > 0 && (
        <>
          <p className="material-risk" role="status">
            {t(
              '发往 API 的内容可能含有本机信息，请核对后再发送。',
              'Check for local information before sending to an API.',
            )}
            {notices.map((notice) => (
              <small key={notice}>{notice}</small>
            ))}
          </p>
          {edit && (
            <button className="text" type="button" onClick={edit}>
              {t('返回编辑', 'Back to edit')}
            </button>
          )}
        </>
      )}
    </section>
  )
}
