import { useEffect, useState } from 'react'
import { t } from './i18n'
import type { Spec } from './data'
import { scanPrivacy } from '../shared/privacy-review.mjs'
import { blockedFields, sanitizedCopy } from './privacyGate'
import { recordPrivacyEvent } from './privacyEvents'

export type Decision = { text: string[]; hidden: Set<string>; failed?: boolean }

export function useDecision(texts: string[], provided?: Decision | null) {
  const [result, set] = useState<Decision>()
  const key = JSON.stringify(texts)
  useEffect(() => {
    if (provided !== undefined || !texts.length) return
    const controller = new AbortController()
    const text: string[] = JSON.parse(key)
    blockedFields(text, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])).then(
      (flags) => {
        if (!controller.signal.aborted) set({ text, hidden: new Set(text.filter((_, i) => flags[i])) })
      },
      () => {
        if (!controller.signal.aborted) set({ text, hidden: new Set(text), failed: true })
      },
    )
    return () => controller.abort()
  }, [key, provided !== undefined])
  if (provided !== undefined) return provided ?? undefined
  if (result && JSON.stringify(result.text) === key) return result
}

export function PrivacyDecision({
  review,
  decision,
  replace,
  temporary,
  onEditing,
}: {
  review: Spec
  decision?: Decision
  replace: (s: Spec) => void
  temporary?: boolean
  onEditing: (v: boolean) => void
}) {
  const [copy, setCopy] = useState<Spec>()
  useEffect(() => {
    onEditing(!!copy)
  }, [!!copy, onEditing])
  const blocked = !!decision?.hidden.size
  const risks = decision?.text.some((text) => scanPrivacy(text).length > 0)
  useEffect(() => {
    if (!temporary && decision && !decision.failed && (blocked || risks))
      recordPrivacyEvent(blocked ? 'blocked' : 'warning')
  }, [decision, temporary])
  if (!decision) return <small role="status">{t('正在本机检查…', 'Checking locally…')}</small>
  if (decision.failed)
    return (
      <p className="error" role="alert">
        {t(
          '本机检查未完成，已暂停发送。请关闭后重试。',
          'Local check incomplete. Sending paused. Close and retry.',
        )}
      </p>
    )
  if (!risks && !blocked) return null
  return (
    <div className="privacy-decision">
      <b role="status">
        {blocked
          ? t('已在本机拦截 · 请编辑或使用脱敏副本', 'Blocked locally · Edit or use a redacted copy')
          : t('提醒 · 确认后仍会发送原文', 'Warning · Confirming sends the original text')}
      </b>
      {!copy ? (
        <button
          type="button"
          className="outline redact-copy"
          onClick={() => setCopy(sanitizedCopy(review, decision.hidden))}
        >
          {t('生成脱敏副本', 'Make a redacted copy')}
        </button>
      ) : (
        <>
          <small>
            {t(
              '含凭据的字段整项移除，其他风险按行移除。请补全任务并核对资料。此副本独立发送，不保留原对话关联。',
              'Fields containing credentials and lines with other risks are removed. Check the task and materials. This copy starts a separate conversation.',
            )}
          </small>
          <textarea
            rows={3}
            aria-label={t('脱敏后的任务', 'Redacted task')}
            value={copy.prompt}
            onChange={(e) => setCopy({ ...copy, prompt: e.target.value })}
          />
          {[copy.sharedMaterial, ...copy.steps.map((s) => s.material)].filter(Boolean).map((text, i) => (
            <pre key={i}>{text}</pre>
          ))}
          <div>
            <button type="button" className="text" onClick={() => setCopy(undefined)}>
              {t('放弃副本', 'Discard copy')}
            </button>
            <button
              type="button"
              className="outline use-redacted"
              disabled={!copy.prompt.replace(/\[已移除\]|\[Removed\]/g, '').trim()}
              onClick={() => {
                if (!temporary) recordPrivacyEvent('redacted')
                setCopy(undefined)
                replace(copy)
              }}
            >
              {t('使用副本并重新检查', 'Use copy and recheck')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
