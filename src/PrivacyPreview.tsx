import { useState, type ReactNode } from 'react'
import { scanPrivacy, type PrivacyRisk } from '../shared/privacy-review.mjs'
import { isCloud, isWeb, sources, type Provider } from './data'
import { t } from './i18n'
import './privacy-preview.css'

export type PrivacyField = {
  label: string
  text: string
  provider?: string
  risks?: PrivacyRisk[]
}

type Props = {
  providers: string[]
  fields: PrivacyField[]
  note?: string
  children?: ReactNode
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
    credential: t('疑似凭据', 'Possible credential'),
  }[risk]
}

// Only fixed source labels and known provider names enter a notice. Remove
// suspect fields in full, including multiline secrets and escaped JSON.
function reviewFields({ providers, fields }: Props) {
  return fields
    .filter((f) => (!f.provider || providers.includes(f.provider)) && (f.text || f.risks?.length))
    .map(({ label, text, provider, risks }) => {
      const found = new Set([...scanPrivacy(text), ...(risks ?? [])])
      return {
        title: label + (provider ? ' · ' + providerName(provider) : ''),
        text: found.has('credential') ? undefined : text,
        warning: [...found].map(riskLabel).join(t('、', ', ')),
      }
    })
}

export function PrivacyPreview(props: Props) {
  const [open, setOpen] = useState(false)
  const { edit, note, children } = props
  const providers = [...new Set(props.providers)]
  if (!providers.length) return null
  const fields = reviewFields(props)
  const warnings = new Set(fields.filter((f) => f.warning).map((f) => f.title + ' · ' + f.warning))
  return (
    <section className="privacy-preview">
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
                '本机检查可能漏报或误报。预览会隐藏疑似凭据，发送仍用原文。仅模型 API 会在调用前拦截检测到的凭据。',
                'Local checks can miss secrets or flag examples. Masking only affects the preview. Calls use the original text. Only model APIs block detected credentials before sending.',
              )}
            </small>
            <div className="privacy-fields">
              {fields.map(({ title, text, warning }, index) => (
                <div key={index}>
                  <b>{title}</b>
                  {warning && <small className="privacy-warning">{warning}</small>}
                  {text === undefined ? (
                    <small>
                      {t('疑似含凭据，已隐藏此项。', 'Field hidden because it may contain a credential.')}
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
