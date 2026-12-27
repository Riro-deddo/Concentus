import { useState } from 'react'
import { ChevronDown, Wallet } from 'lucide-react'
import { language, t } from './i18n'
import { display, type Client, type Spec } from './data'
import {
  relayOutputLimit,
  validateLimits,
  validateRoutes,
  type BudgetLimits,
  type BudgetSummary,
} from '../shared/budget-controls.mjs'
import './budget-controls.css'

type Route = { provider: string; model: string }
type Rate = { router: string; inputPrice: number | null; outputPrice: number | null; context: number | null }
type Props = {
  value?: BudgetLimits
  steps?: readonly Route[]
  items?: readonly Rate[]
  disabled?: boolean
  onChange?: (value: BudgetLimits | undefined) => void
}
const money = (value: number) =>
  Number.isFinite(value) ? '$' + Number(value.toPrecision(10)) : t('未知', 'Unknown')
const names: Record<string, string> = {
  codex: 'Codex',
  agy: 'Antigravity',
  claude: 'Claude Code',
  gemini: 'Gemini CLI',
  qwencli: 'Qwen Code',
}

function billing(steps: readonly Route[], items: readonly Rate[]) {
  const lines = new Set<string>()
  for (const { provider, model } of steps) {
    if (provider === 'ollama') lines.add(t('本地 Ollama · 无云端模型费', 'Local Ollama · No cloud model fee'))
    else if (provider === 'openrouter') {
      const item = items.find((row) => row.router === model)
      lines.add(
        'OpenRouter · ' +
          model +
          ' · ' +
          (item?.inputPrice != null && item?.outputPrice != null
            ? t(
                '每百万 Token 输入 ' + money(item.inputPrice) + '，输出 ' + money(item.outputPrice),
                'Per million tokens, ' + money(item.inputPrice) + ' in / ' + money(item.outputPrice) + ' out',
              )
            : t('价格未知', 'Price unknown')),
      )
    } else if (Object.hasOwn(names, provider))
      lines.add(names[provider] + t(' · 按订阅或 API 计费，金额未知', ' · Plan or API, cost unknown'))
    else if (provider.endsWith('Web') || provider === 'museManual')
      lines.add(t('网页版 · 由网站管理用量', 'Website · Usage managed by the site'))
    else if (provider === 'openwebui' || provider === 'pangu')
      lines.add(provider + t(' · 按账号或上游计费，金额未知', ' · Account or upstream billing, cost unknown'))
    else lines.add(provider + t(' · 按 API 用量计费，金额未知', ' · Metered API, cost unknown'))
  }
  return Array.from(lines)
}

function LimitField({
  label,
  amount,
  decimal,
  disabled,
  change,
}: {
  label: string
  amount?: number
  decimal?: boolean
  disabled: boolean
  change: (value?: number) => void
}) {
  // Preserve partial decimals while editing. Malformed input blocks a run
  // instead of becoming a blank (unlimited) field.
  const [draft, setDraft] = useState('')
  const parse = (text: string) =>
    !text
      ? undefined
      : (decimal ? /^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/ : /^\d+$/).test(text)
        ? Number(text)
        : NaN
  const current = Object.is(parse(draft), amount) ? draft : String(amount ?? '')
  return (
    <label>
      {label}
      <input
        type="text"
        inputMode={decimal ? 'decimal' : 'numeric'}
        placeholder={t('不限', 'No limit')}
        disabled={disabled}
        value={current}
        aria-invalid={Number.isNaN(amount)}
        onChange={(event) => {
          const text = event.currentTarget.value
          setDraft(text)
          change(parse(text))
        }}
      />
    </label>
  )
}

export function BudgetControls({ value, steps = [], items = [], disabled = false, onChange }: Props) {
  const [expanded, setExpanded] = useState(!!value)
  const rows = billing(steps, items)
  const fields = [
    ['calls', t('最多调用次数', 'Max calls')],
    ['outputTokens', t('每次输出 Token', 'Output tokens per call')],
    ['usd', t('任务总额 (USD)', 'Task total (USD)')],
  ] as const
  let issue
  try {
    validateRoutes(validateLimits(value, language()), steps, language())
  } catch (error) {
    issue = (error as Error).message
  }
  const short = [
    value?.calls != null && value.calls + t(' 次', value.calls === 1 ? ' call' : ' calls'),
    value?.outputTokens != null && value.outputTokens + t(' Token/次', ' tokens/call'),
    value?.usd != null && money(value.usd),
  ]
    .filter(Boolean)
    .join(' · ')
  function set(key: keyof BudgetLimits, amount?: number) {
    const next = { ...value }
    if (amount === undefined) delete next[key]
    else next[key] = amount
    onChange?.(Object.keys(next).length ? next : undefined)
  }
  return (
    <div className="budget-control">
      <details open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary>
          <Wallet aria-hidden="true" />
          <strong>{t('任务预算', 'Task budget')}</strong>
          <span>{issue ? t('请检查', 'Check limits') : short || t('未设置', 'No limits set')}</span>
          <ChevronDown className="budget-chevron" aria-hidden="true" />
        </summary>
        <div className="budget-inputs">
          {fields.map(([key, label]) => (
            <LimitField
              key={key}
              label={label}
              amount={value?.[key]}
              decimal={key === 'usd'}
              disabled={disabled || !onChange}
              change={(amount) => set(key, amount)}
            />
          ))}
        </div>
        <div className="budget-notes">
          {rows.map((line) => (
            <div key={line}>{line}</div>
          ))}
          <div>
            {t(
              '留空表示不限。调用按本次任务发给各模型的请求计数，含失败和中断。',
              'Leave fields blank for no limit. Each model request in this run counts, including failed and interrupted requests.',
            )}
          </div>
          {steps.some((step) => step.provider === 'openrouter') && (
            <div>
              {t(
                '美元上限按官方文本报价、完整输入窗口和输出上限预留。未指定输出时默认 4096，接力沿用每棒上限。实际费用以服务商账单为准。',
                'The USD cap reserves the full input window and capped output at verified text rates. Output defaults to 4,096 tokens or the relay limit. Check the provider bill for final charges.',
              )}
            </div>
          )}
        </div>
      </details>
      {issue ? (
        <div className="budget-warning" role="alert">
          {issue}
        </div>
      ) : (
        !expanded &&
        rows.length > 0 && (
          <div className="budget-brief">
            {rows.length === 1
              ? rows[0]
              : t('涉及多种模型，展开查看各渠道计费方式。', 'Multiple models. Expand for billing by route.')}
          </div>
        )
      )}
    </div>
  )
}

type RelayPreviewProps = {
  clients?: Client[]
  policies?: { outputLimit?: number }[]
  spec?: Spec | null
  budget?: BudgetSummary
  items?: readonly { router: string; outputLimit: number | null; context: number | null }[]
}

export function RelayLimitPreview({ spec, budget, items = [], policies, clients }: RelayPreviewProps) {
  if (!spec?.tokenLimit || spec.mode !== 'relay' || spec.demo) return null
  const offset = spec.resume?.length ?? 0
  const requested = Math.min(spec.tokenLimit, spec.limits?.outputTokens ?? Infinity)
  if (!Number.isSafeInteger(requested) || requested < 256) return null
  const limits = spec.steps.slice(offset).map((step, i) => {
    const rate = step.provider === 'openrouter' ? items.find((item) => item.router === step.model) : undefined
    const connection = clients?.find((c) => c.id === step.provider)?.apiStatus?.maxOutput ?? Infinity
    return {
      step,
      limit:
        budget?.relayLimits?.[i] ??
        policies?.[offset + i]?.outputLimit ??
        relayOutputLimit(Math.min(connection, requested), rate),
    }
  })
  if (!limits.some(({ limit }) => limit < requested)) return null
  return (
    <div className="relay-limit-preview">
      <strong>
        {budget?.relayLimits || policies
          ? t('每棒输出预算', 'Output budget by step')
          : t('按本机模型库预计', 'Estimated from the local catalog')}
      </strong>
      {limits.map(({ step, limit }, i) => (
        <div key={i}>
          <span>
            {offset + i + 1} · {display(step)}
          </span>
          <span>
            {limit} {t('Token', 'tokens')} · {t('约 ', 'handoff near ')}
            {Math.floor(limit * 0.85)}
            {t(' 时交接', '')}
          </span>
        </div>
      ))}
    </div>
  )
}

export function BudgetReport({
  summary,
  limits,
  cumulative,
}: {
  summary?: BudgetSummary
  limits?: BudgetLimits
  cumulative?: boolean
}) {
  if (!summary) return null
  const { calls, reportedUsd, estimatedUsd, reservedUsd, exposureUsd, unpricedCalls } = summary
  return (
    <div className="budget-report">
      <strong>
        {cumulative ? t('累计调用 ', 'Cumulative calls · ') : t('本次调用 ', 'Calls this run · ')}
        {calls}
      </strong>
      {limits?.calls !== undefined && (
        <span>
          {t('剩余调用 ', 'Calls left · ')}
          {Math.max(0, limits.calls - calls)}
        </span>
      )}
      {reservedUsd > 0 && (
        <span>
          {t('已预留 ', 'Reserved ')}
          {money(reservedUsd)}
        </span>
      )}
      {limits?.usd !== undefined && (
        <span>
          {t('可再预留 ', 'Available to reserve · ')}
          {money(Math.max(0, Math.round((limits.usd - (exposureUsd ?? reservedUsd)) * 1e9) / 1e9))}
        </span>
      )}
      {exposureUsd !== undefined && exposureUsd > reservedUsd && (
        <span className="budget-warning" role="alert">
          {t(
            '部分费用高于预留，已扣减可用预算。请核对服务商账单。',
            'Some costs exceeded their reservation. The available budget was reduced. Check the provider bill.',
          )}
        </span>
      )}
      {reportedUsd != null && (
        <span>
          {t('服务商回报 ', 'Provider reported ')}
          {money(reportedUsd)}
        </span>
      )}
      {estimatedUsd != null && (
        <span>
          {t('另估算 ', 'Estimated separately ')}
          {money(estimatedUsd)}
        </span>
      )}
      {unpricedCalls > 0 && (
        <span>
          {t(
            unpricedCalls + ' 次费用未知',
            unpricedCalls + (unpricedCalls === 1 ? ' call' : ' calls') + ' with unknown cost',
          )}
        </span>
      )}
      {calls > 0 && !unpricedCalls && !reservedUsd && reportedUsd == null && estimatedUsd == null && (
        <span>{t('云端模型费 $0', 'Cloud model fees $0')}</span>
      )}
    </div>
  )
}
