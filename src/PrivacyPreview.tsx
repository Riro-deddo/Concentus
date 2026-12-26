import { useLayoutEffect, useState, type ReactNode } from 'react'
import { scanPrivacy, type PrivacyRisk } from '../shared/privacy-review.mjs'
import { isCloud, isWeb, sources, type Provider } from './data'
import { t } from './i18n'
import { useDecision, type Decision } from './PrivacyDecision'
import './privacy-preview.css'

export type PrivacyField = {
  label: string
  recipient?: string
  text: string
  provider?: string
  risks?: PrivacyRisk[]
}

type Props = {
  providers: string[]
  decision?: Decision | null
  fields: PrivacyField[]
  note?: string
  children?: ReactNode
  onChecked?: (ok: boolean) => void
  edit?: () => void
}

function providerName(id: string) {
  return Object.hasOwn(sources, id) ? sources[id as Provider].name : t('其他连接', 'Other connection')
}

function route(id: Provider) {
  if (isCloud(id)) return t('模型 API', 'Model API')
  if (isWeb(id)) return t('手动发送', 'Manual submission')
  if (id === 'ollama') return t('本机模型', 'Local model')
  if (id === 'openwebui') return t('本机账号，可能转发至云端', 'Local account, may forward to the cloud')
  if (id === 'pangu') return t('云端账号', 'Cloud account')
  return t('客户端，可能联网', 'Client, may use the cloud')
}

export function riskLabel(risk: PrivacyRisk) {
  return {
    path: t('本机路径', 'Local path'),
    network: t('局域网地址', 'Local network address'),
    timezone: t('时区或 UTC 偏移', 'Time zone or UTC offset'),
    identity: t('代理标识', 'Proxy identifier'),
    credential: t('疑似凭据', 'Possible credential'),
  }[risk]
}

// Only fixed source labels and known provider names enter a notice. Remove
// suspect fields in full, including multiline secrets and escaped JSON.
function reviewFields({ providers, fields, decision }: Props) {
  return fields
    .filter((f) => (!f.provider || providers.includes(f.provider)) && (f.text || f.risks?.length))
    .map(({ label, text, provider, risks, recipient }) => {
      const found = new Set([...scanPrivacy(text), ...(risks ?? [])])
      if (decision?.hidden.has(text) && !decision.failed) found.add('credential')
      return {
        title: label + (provider ? ' · ' + providerName(provider) : ''),
        recipient,
        text:
          !decision ||
          decision.identity.has(text) ||
          found.has('identity') ||
          found.has('credential') ||
          decision.hidden.has(text)
            ? undefined
            : text,
        warning: [
          ...[...found].map(riskLabel),
          ...(decision?.identity.has(text) ? [t('含代理标识', 'Contains a proxy identifier')] : []),
        ].join(t('、', ', ')),
      }
    })
}

export function PrivacyPreview(props: Props) {
  const [open, setOpen] = useState(false)
  const { edit, note, children } = props
  const providers = [...new Set(props.providers)]
  const check = useDecision(
    props.fields.filter((f) => !f.provider || providers.includes(f.provider)).map((f) => f.text),
    props.decision,
  )
  const relevant = props.fields.filter((f) => !f.provider || providers.includes(f.provider))
  const ok =
    !relevant.some((f) => f.risks?.includes('credential')) &&
    (!relevant.some((f) => f.text) || (!!check && !check.failed && !check.hidden.size))
  const checked = props.onChecked
  useLayoutEffect(() => {
    checked?.(ok)
    return () => checked?.(false)
  }, [checked, ok])
  if (!providers.length) return null
  const fields = reviewFields({ ...props, decision: check })
  const warnings = new Set(fields.filter((f) => f.warning).map((f) => f.title + ' · ' + f.warning))
  return (
    <section className="privacy-preview">
      {props.decision === undefined && props.onChecked && !ok && (
        <p className="error" role="status">
          {check?.failed ? (
            <>
              {t('本机检查未完成，已暂停发送。', 'Local check incomplete. Sending paused.')}
              <button type="button" className="text retry-privacy" onClick={check.retry}>
                {t('重新检查', 'Retry check')}
              </button>
            </>
          ) : check || !relevant.some((f) => f.text) ? (
            t('检测到疑似凭据，请修改后重试。', 'Possible credential. Edit and try again.')
          ) : (
            t('正在本机检查…', 'Checking locally…')
          )}
        </p>
      )}
      {warnings.size > 0 && (
        <div className="privacy-warning" role="status">
          {t(
            '可能包含敏感信息，请在发送前核对。',
            'Check for possible sensitive information before sending.',
          )}
          <div>
            {[...warnings].map((notice) => (
              <small key={notice}>{notice}</small>
            ))}
          </div>
          {edit && (
            <button className="text" type="button" onClick={edit}>
              {t('返回编辑', 'Back to edit')}
            </button>
          )}
        </div>
      )}
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          {t('发送预览', 'Send preview')} · {providers.length}
          {t(' 个连接', providers.length === 1 ? ' connection' : ' connections')}
        </summary>
        {open && (
          <div className="privacy-content">
            <ul>
              {providers.map((id) => (
                <li key={id}>
                  <b>{providerName(id)}</b> · {route(id as Provider)}
                </li>
              ))}
            </ul>
            <small>
              {t(
                '以下是本次可用的原文。执行时可能按步骤添加指令。',
                'Review the source text below. Each step may add instructions.',
              )}
            </small>
            {note && <small>{note}</small>}
            <small>
              {t(
                '检测到凭据时停止自动发送。路径、地址和时区仅提醒，未移除的内容仍会发送。规则可能漏报或误报。',
                'Detected credentials stop automatic delivery. Paths, addresses and time zones are warnings. Unchanged content is sent. Checks may miss secrets or flag examples.',
              )}
            </small>
            <div className="privacy-fields">
              {fields.map(({ title, text, warning, recipient }, index) => (
                <div key={index}>
                  <b>{recipient || title}</b>
                  {warning && <small className="privacy-warning">{warning}</small>}
                  {text === undefined ? (
                    <small>
                      {!check || check.failed
                        ? t('待本机检查，内容已隐藏。', 'Content hidden pending local checks.')
                        : t(
                            '疑似含凭据或代理标识，已隐藏此项。',
                            'Possible credential or proxy identifier. Field hidden.',
                          )}
                    </small>
                  ) : (
                    text && <pre dir="auto">{text}</pre>
                  )}
                </div>
              ))}
            </div>
            {children}
          </div>
        )}
      </details>
    </section>
  )
}
