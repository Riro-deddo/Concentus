import { ChevronRight } from 'lucide-react'
import type { AnswerOption, threadPrompt } from '../shared/conversation.mjs'
import { t } from './i18n'

type Props = {
  separate?: boolean
  share: (shared: boolean) => void
  options: AnswerOption[]
  selection?: number[]
  context: ReturnType<typeof threadPrompt>
  change: (selection?: number[]) => void
}

export function FollowUpContext({ options, selection, context, change, separate, share }: Props) {
  const ids = new Set(selection ?? options.map((option) => option.id))
  const previews = new Map(context.answers.map((answer) => [answer.id, answer.text]))
  function toggle(id: number) {
    if (ids.has(id)) ids.delete(id)
    else ids.add(id)
    change(ids.size === options.length ? undefined : [...ids])
  }
  return (
    <section className="follow-context" aria-label={t('引用回答', 'Answer selection')}>
      <details>
        <summary>
          <ChevronRight />
          {t('引用回答', 'Include answers')} · {ids.size}/{options.length}
          <span>{separate ? t('各自引用', 'Separate') : t('共享引用', 'Shared')}</span>
        </summary>
        {separate !== undefined && (
          <label className="context-scope">
            {t('追问范围', 'Follow-up scope')}
            <select value={separate ? 'own' : 'shared'} onChange={(e) => share(e.target.value === 'shared')}>
              <option value="own">{t('各自沿用自己的回答', 'Each model uses its own answers')}</option>
              <option value="shared">{t('共享所选回答', 'Share selected answers')}</option>
            </select>
          </label>
        )}
        <div className="context-actions">
          <span>
            {separate
              ? t(
                  '只发回原模型。确认时可查看每份节选。',
                  'Returned only to the original model. Review excerpts before sending.',
                )
              : t('所选回答及引文将发给全部接收模型', 'Selected answers and quotes go to all recipients')}
          </span>
          <button type="button" onClick={() => change()}>
            {t('全选', 'Select all')}
          </button>
        </div>
        {options.map(({ id, label, text }) => {
          const excerpt = previews.get(id)
          return (
            <div className="context-item" key={id}>
              <div className="context-actions">
                <label>
                  <input type="checkbox" checked={ids.has(id)} onChange={() => toggle(id)} />
                  <span>
                    #{id} {label}
                  </span>
                </label>
                {options.length > 1 && (
                  <button type="button" onClick={() => change([id])}>
                    {t('只选这份', 'Only this one')}
                  </button>
                )}
              </div>
              {ids.has(id) && (separate || excerpt !== undefined) && (
                <details>
                  <summary>
                    <ChevronRight />
                    {separate
                      ? t('查看来源', 'View source')
                      : excerpt === text
                        ? t('预览全文', 'Preview full answer')
                        : t('预览节选', 'Preview excerpt')}
                  </summary>
                  <pre>{separate ? text : excerpt}</pre>
                </details>
              )}
            </div>
          )
        })}
        {!separate && context.history.length > 0 && (
          <details className="context-history">
            <summary>
              <ChevronRight />
              {t('查看本次发送的全部上下文', 'View all context to be sent')}
            </summary>
            <pre>{context.history.map((turn) => turn.question + '\n\n' + turn.answer).join('\n\n')}</pre>
          </details>
        )}
      </details>
      {!separate && context.error && (
        <p className="error" role="alert">
          {context.error}
        </p>
      )}
    </section>
  )
}
