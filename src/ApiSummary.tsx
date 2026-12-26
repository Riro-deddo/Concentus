import { useState } from 'react'
import { display, isCloud, type Client, type Spec, type Step, sources } from './data'
import { t } from './i18n'
import { PrivacyPreview, type PrivacyField } from './PrivacyPreview'
import { cascading, hasInputs } from './materialDraft'
import type { Decision } from './PrivacyDecision'
import './materials.css'

type Props = {
  clients: Client[]
  steps: Step[]
  prior?: Record<string, number>
  spec: Spec
  context?: PrivacyField[]
  edit?: () => void
  decision?: Decision | null
  onChecked?: (ok: boolean) => void
  temporary?: boolean
}

// The caller supplies the remaining routes, including any approved backup.
// A historical step sharing a provider ID must not leak its directed text.
export function outboundFields({ spec, steps, context }: Pick<Props, 'spec' | 'steps' | 'context'>) {
  const fields: PrivacyField[] = [
    {
      label: spec.thread ? t('任务与对话上下文', 'Task and conversation') : t('任务正文', 'Task text'),
      text: spec.prompt,
    },
  ]
  if (spec.sharedMaterial) fields.push({ label: t('共享资料', 'Shared material'), text: spec.sharedMaterial })
  for (const [i, step] of steps.entries()) {
    const { provider, material, instruction } = step
    const slot = spec.steps.indexOf(step)
    const number = ' #' + (slot < 0 ? i + 1 : slot + 1)
    if (material)
      fields.push({ label: t('定向资料', 'Directed material') + number, provider, text: material })
    if (spec.mode === 'relay' && !spec.tokenLimit && instruction)
      fields.push({ label: t('步骤指令', 'Step instructions') + number, provider, text: instruction })
  }
  return [...fields, ...(context ?? [])]
}

export function ApiSummary(props: Props) {
  const [expanded, setExpanded] = useState(false)
  const { clients, steps, prior, spec, edit } = props
  if (spec.demo || !steps.length) return null
  const active = { ...spec, steps }
  const providers = steps.map((step) => step.provider)
  const note =
    spec.team || spec.mode === 'relay'
      ? t(
          '任务与共享资料供所有参与者使用。后续步骤可能引用先前的发言或交接，长文可能节选。',
          'Participants receive the task and shared material. Later steps may quote replies or handoffs, sometimes in excerpts.',
        )
      : steps.length > spec.steps.length
        ? t(
            '仅在本地校验失败时，复核模型才会收到原题和可能追加的纠错提示。首答不会转发。',
            'Only if a local check fails can the reviewer receive the question and a possible correction hint. The first reply stays local.',
          )
        : steps.length > 1
          ? t(
              '每个参与者会收到任务与共享资料。独立对比不会转发其他模型的回答。',
              'Each participant receives the task and shared material. Independent comparisons keep answers separate.',
            )
          : undefined
  return (
    <>
      <ConnectionDetails clients={clients} steps={steps} prior={prior} />
      <details className="recipient-summary" onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary>
          {t('接收范围', 'Recipients')} · {steps.length}
        </summary>
        {expanded &&
          steps.map((step, i) => {
            const fallback = i >= spec.steps.length && !!spec.automatic
            const directed = !!step.material
            return (
              <div key={i}>
                <b>{display(step)}</b>
                <small>
                  {[
                    fallback ? t('仅校验失败后复核', 'Fallback review only') : t('任务正文', 'Task'),
                    spec.thread && t('对话上文', 'Previous turns'),
                    !fallback && spec.sharedMaterial && t('共享资料', 'Shared material'),
                    directed && t('定向资料', 'Directed material'),
                    !!props.context?.length && t('续跑上下文见预览', 'See preview for reused context'),
                    (spec.team || spec.mode === 'relay') && t('可能含其他回复', 'May include peer replies'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
            )
          })}
      </details>
      {hasInputs(active) && (
        <section className="material-summary">
          <b>{t('附件与引用', 'Attachments & references')}</b>
          <small>
            {t(
              props.temporary
                ? '临时任务不写入对话历史和断点。请核对资料接收范围。'
                : '展开「发送预览」核对文字与接收范围。共享文字会保存在本机任务历史和断点中。',
              props.temporary
                ? 'This temporary task creates no chat history or checkpoint. Check material recipients.'
                : 'Open Send preview to check text and recipients. Shared text is saved in local history and checkpoints.',
            )}
          </small>
          {cascading(active) && (
            <small className="material-risk">
              {t(
                '定向资料直接发给指定模型。其他参与者可能在分工、发言或交接中看到引文。',
                'Directed material goes to its assigned model. Assignments, replies or handoffs can quote it to others.',
              )}
            </small>
          )}
        </section>
      )}
      <PrivacyPreview
        providers={providers}
        fields={outboundFields(props)}
        note={note}
        edit={edit}
        onChecked={props.onChecked}
        decision={props.decision}
      />
    </>
  )
}

// No proxy addresses, credentials or unrelated account metadata.
function ConnectionDetails({ clients, steps, prior }: Pick<Props, 'clients' | 'steps' | 'prior'>) {
  const details = clients.filter(
    (c) => isCloud(c.id) && c.apiStatus && steps.some((s) => s.provider === c.id),
  )
  if (!details.length) return null
  return (
    <section className="material-summary api-summary">
      {details.map((c) => {
        const { enabled, maxCalls, maxOutput, accountLabel } = c.apiStatus!
        const used = prior?.[c.id] ?? 0
        return (
          <div key={c.id}>
            <b>{sources[c.id].name}</b>
            {accountLabel && /^[a-f0-9]{6}$/i.test(accountLabel) && (
              <span>
                {t(' · 会话账号 #', ' · Session account #')}
                {accountLabel}
              </span>
            )}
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
    </section>
  )
}
