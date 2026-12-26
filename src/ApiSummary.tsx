import { type Client, type Step, sources } from './data'
import { t } from './i18n'

// Only summarize the connections selected for this request. Never display
// proxy addresses, credentials or unrelated account metadata in the transcript.
export function ApiSummary({
  clients,
  steps,
  prior,
  prompt,
  edit,
}: {
  clients: Client[]
  steps: Step[]
  prior?: Record<string, number>
  prompt?: string
  edit?: () => void
}) {
  const selected = clients.filter((c) => c.apiStatus && steps.some((s) => s.provider === c.id))
  if (!selected.length) return null
  const paths = prompt?.split(
    /((?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:Users|home|private|var|mnt|tmp)\/)[^\r\n<>"|，。；]{1,240})/g,
  )
  const hasPaths = paths && paths.length > 1
  const details = selected.filter(
    (c) =>
      c.apiStatus?.enabled || c.apiStatus?.maxCalls || c.apiStatus?.maxOutput || prior || selected.length > 1,
  )
  if (!details.length && !hasPaths) return null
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
      {hasPaths && (
        <>
          <details>
            <summary>
              {t('任务中可能含有本机路径，展开检查', 'Possible local paths in your task. Inspect text')}
            </summary>
            <pre>{paths.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</pre>
          </details>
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
