import { ChevronRight } from 'lucide-react'
import type { AnswerOption, threadPrompt } from '../shared/conversation.mjs'
import { t } from './i18n'

type Props = {
  options: AnswerOption[]
  selection?: number[]
  context: ReturnType<typeof threadPrompt>
  change: (selection?: number[]) => void
}

export function FollowUpContext({ options, selection, context, change }: Props) {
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
          <span>{t('选择与预览', 'Select and preview')}</span>
        </summary>
        <div className="context-actions">
          <span>{t('勾选要发给下方模型的回答', 'Choose answers to share with the models below')}</span>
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
              {excerpt !== undefined && (
                <details>
                  <summary>
                    <ChevronRight />
                    {excerpt === text
                      ? t('预览全文', 'Preview full answer')
                      : t('预览节选', 'Preview excerpt')}
                  </summary>
                  <pre>{excerpt}</pre>
                </details>
              )}
            </div>
          )
        })}
        {context.history.length > 0 && (
          <details className="context-history">
            <summary>
              <ChevronRight />
              {t('查看本次发送的全部上下文', 'View all context to be sent')}
            </summary>
            <pre>{context.history.map((turn) => turn.question + '\n\n' + turn.answer).join('\n\n')}</pre>
          </details>
        )}
      </details>
      {context.error && (
        <p className="error" role="alert">
          {context.error}
        </p>
      )}
    </section>
  )
}
