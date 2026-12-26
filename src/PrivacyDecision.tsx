import { useEffect, useLayoutEffect, useState } from 'react'
import { t } from './i18n'
import type { Spec } from './data'
import { scanPrivacy } from '../shared/privacy-review.mjs'
import { maxPrompt } from '../shared/conversation.mjs'
import { usePrivacyRevision } from './privacySession'
import { inspectFields, sanitizedCopy } from './privacyGate'
import { recordPrivacyEvent } from './privacyEvents'

export type Decision = {
  text: string[]
  hidden: Set<string>
  identity: Set<string>
  retry?: () => void
  failed?: boolean
}

export function useDecision(texts: string[], provided?: Decision | null) {
  const [result, set] = useState<Decision & { key: string }>()
  const [generation, bump] = useState(0)
  const stamp = usePrivacyRevision()
  const key = JSON.stringify([texts, stamp, generation])
  useEffect(() => {
    if (provided !== undefined || !texts.length) return
    const controller = new AbortController()
    const [text]: [string[]] = JSON.parse(key)
    inspectFields(text, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])).then(
      ({ blocked: flags, identity }) => {
        if (!controller.signal.aborted)
          set({
            key,
            text,
            identity: new Set(text.filter((_, i) => identity[i])),
            hidden: new Set(text.filter((_, i) => flags[i])),
          })
      },
      () => {
        if (!controller.signal.aborted)
          set({
            key,
            text,
            identity: new Set(),
            hidden: new Set(text),
            failed: true,
            retry: () => bump((v) => v + 1),
          })
      },
    )
    return () => controller.abort()
  }, [key, provided !== undefined])
  if (provided !== undefined) return provided ?? undefined
  if (result && result.key === key) return result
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
  useLayoutEffect(() => {
    onEditing(!!copy)
  }, [!!copy, onEditing])
  const blocked = !!decision?.hidden.size
  const risks = !!decision?.identity.size || decision?.text.some((text) => scanPrivacy(text).length > 0)
  useEffect(() => {
    if (!temporary && decision && !decision.failed && (blocked || risks))
      recordPrivacyEvent(blocked ? 'blocked' : 'warning')
  }, [decision, temporary])
  if (!decision) return <small role="status">{t('正在本机检查…', 'Checking locally…')}</small>
  if (decision.failed)
    return (
      <p className="error" role="alert">
        {t('本机检查未完成，已暂停发送。', 'Local check incomplete. Sending paused.')}
        <button type="button" className="text retry-privacy" onClick={decision.retry}>
          {t('重新检查', 'Retry check')}
        </button>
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
          onClick={() => setCopy(sanitizedCopy(review, new Set([...decision.hidden, ...decision.identity])))}
        >
          {t('生成脱敏副本', 'Make a redacted copy')}
        </button>
      ) : (
        <>
          <small>
            {t(
              '仅保留本次问题和资料，移除上文、含凭据或代理标识的字段和其他风险行。请补全任务并核对资料。',
              'Only this question and its materials carry over. Prior turns, fields with credentials or proxy identifiers and other risky lines are removed. Check the copy.',
            )}
          </small>
          <textarea
            rows={3}
            aria-label={t('脱敏后的任务', 'Redacted task')}
            value={copy.prompt}
            onChange={(e) => setCopy({ ...copy, prompt: e.target.value })}
          />
          {copy.prompt.trim().length > maxPrompt && (
            <small role="alert">
              {t('请缩短副本至 ', 'Shorten this copy to ')}
              {maxPrompt}
              {t(' 字以内。', ' characters or fewer.')}
            </small>
          )}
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
              disabled={
                copy.prompt.trim().length > maxPrompt ||
                !copy.prompt.replace(/\[已移除\]|\[Removed\]/g, '').trim()
              }
              onClick={() => {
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
