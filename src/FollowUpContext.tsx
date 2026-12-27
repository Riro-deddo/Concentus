import { ChevronRight } from 'lucide-react'
import {
  optionsOf,
  turnKey,
  type ThreadTurn,
  type AnswerOption,
  type threadPrompt,
} from '../shared/conversation.mjs'
import { t } from './i18n'

type Props = {
  recipients: number
  askOnly?: (option: AnswerOption) => void
  separate?: boolean
  share: (shared: boolean) => void
  options: AnswerOption[]
  turns: ThreadTurn[]
  excludedRounds?: number[]
  include: (rounds?: number[]) => void
  keepShared?: boolean
  keep: (preserve: boolean) => void
  selection?: number[]
  context: ReturnType<typeof threadPrompt>
  change: (selection?: number[]) => void
}

export function FollowUpContext({
  options,
  turns,
  excludedRounds,
  include,
  keepShared,
  keep,
  selection,
  context,
  change,
  separate,
  share,
  askOnly,
  recipients,
}: Props) {
  const ids = new Set(selection ?? options.map((option) => option.id))
  const excluded = new Set(excludedRounds)
  const older = turns.slice(0, -1)
  const selected = options.filter((o) => ids.has(o.id))
  const selectedAuthor = (author: Pick<AnswerOption, 'provider' | 'model'>) =>
    selected.some((o) => o.provider && o.provider === author.provider && o.model === author.model)
  const canKeep =
    !separate &&
    ids.size > 0 &&
    older.some((turn, i) => {
      if (turn.answerOptions || turn.ownOnly || excluded.has(turnKey(turn, i))) return false
      const prior = optionsOf(turn)
      return prior ? prior.some((o) => !selectedAuthor(o)) : !turn.author || !selectedAuthor(turn.author)
    })
  const includeRound = (key: number, on: boolean) => {
    if (on) excluded.delete(key)
    else excluded.add(key)
    include(excluded.size ? [...excluded] : undefined)
  }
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
          {options.length
            ? t('引用回答', 'Include answers') + ' · ' + ids.size + '/' + options.length
            : t('引用上文', 'Earlier turns')}
          <span>
            {!options.length
              ? t('选择轮次', 'Choose turns')
              : separate
                ? t('各自引用', 'Separate')
                : t('共享引用', 'Shared')}
          </span>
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
        {!!options.length && (
          <div className="context-actions">
            <span>
              {separate
                ? t(
                    '只发回原模型。恢复草稿后需重新选择是否共享。确认时可查看节选。',
                    'Sent back to the author only. Choose sharing again after restoring a draft. Review excerpts before sending.',
                  )
                : t('所选回答及引文将发给全部接收模型', 'Selected answers and quotes go to all recipients')}
            </span>
            <button type="button" onClick={() => change()}>
              {t('全选', 'Select all')}
            </button>
          </div>
        )}
        {!!options.length && (
          <p className="context-scope-count" role="status">
            {t('已选模型 ', 'Selected models · ') +
              recipients +
              t(' 个。只引用不会减少接收人。', '. Quoting alone keeps the recipients unchanged.')}
          </p>
        )}
        {options.map((option) => {
          const { id, label, text } = option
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
              </div>
              <div className="context-targets">
                {options.length > 1 && (
                  <button className="only-quote" type="button" onClick={() => change([id])}>
                    {t('仅引用该模型的回答', 'Only this author across turns')}
                  </button>
                )}
                {askOnly && option.provider && option.model !== undefined && (
                  <button className="only-ask" type="button" onClick={() => askOnly(option)}>
                    {t('只追问该模型', 'Ask only this model')}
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
        {canKeep && (
          <label className="context-filter">
            <input type="checkbox" checked={!!keepShared} onChange={(e) => keep(e.target.checked)} />
            {t(
              '仅筛选最近一轮，保留更早已合并的回答',
              'Filter only the latest turn and retain earlier combined answers',
            )}
          </label>
        )}
        {older.length > 0 && (
          <fieldset className="context-rounds">
            <legend>{t('选择更早的轮次', 'Include earlier turns')}</legend>
            <p>
              {t(
                '最近一轮始终保留。仅引用符合上方范围的片段，请核对发送预览。',
                'The latest turn stays included. Only eligible excerpts are used. Check the send preview.',
              )}
            </p>
            {older.map((turn, i) => {
              const key = turnKey(turn, i)
              return (
                <label key={i}>
                  <input
                    className="include-round"
                    type="checkbox"
                    checked={!excluded.has(key)}
                    onChange={(e) => includeRound(key, e.target.checked)}
                  />
                  <span>
                    {key > 0
                      ? t('第 ' + key + ' 轮', 'Turn ' + key)
                      : t('片段 ' + (i + 1), 'Excerpt ' + (i + 1))}
                  </span>
                  <span>{turn.question}</span>
                </label>
              )
            })}
            <button type="button" onClick={() => include(excluded.size ? undefined : older.map(turnKey))}>
              {excluded.size
                ? t('恢复全部轮次', 'Include all turns')
                : t('只保留最近一轮', 'Keep latest turn only')}
            </button>
          </fieldset>
        )}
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
      {!separate && context.warning && (
        <div className="context-extra" role="status">
          {context.warning}
          {keepShared && (
            <button type="button" onClick={() => keep(false)}>
              {t('仅保留所选作者', 'Keep selected authors only')}
            </button>
          )}
        </div>
      )}
      {!separate && context.error && (
        <p className="error" role="alert">
          {context.error}
        </p>
      )}
    </section>
  )
}
