import { systemText, t } from './i18n'
import { useRef, useState } from 'react'
import { ArrowUpRight, ArrowRight, ClipboardPaste, Copy, Check } from 'lucide-react'
import { cloud, display, isWeb, sideBrowser, web, type Web, type Run } from './data'
import { manualReply } from '../shared/live-policy.mjs'
import { useQuoteTarget } from './BrowserQuote'
import { WebNotice, redactedWebText, useWebReview } from './WebReview'
import { recordPrivacyEvent } from './privacyEvents'

const linkProps = { target: '_blank', rel: 'noopener noreferrer' }

export type Replies = {
  desktop?: boolean
  lifetime?: AbortController
  drafts: Record<number, string>
  setDraft: (index: number, value: string) => void
  submit: (index: number, value: string | null) => void
}
type ReplyProps = Replies & { provider: Web; prompt: string; index: number; run: Run }

type StepCopy = { original: string; provider: Web; replacement?: string; editing?: string }
// Deliberately separate from Run, history, persistent drafts and exports. Only
// the text survives navigation. Checks and clipboard feedback never do.
const copies = new WeakMap<AbortSignal, Map<number, StepCopy>>()

function useStepCopy(signal: AbortSignal | undefined, index: number, provider: Web, original: string) {
  const [saved, setSaved] = useState(() => signal && copies.get(signal)?.get(index))
  const current = saved?.original === original && saved.provider === provider ? saved : undefined
  function save(replacement?: string, editing?: string) {
    if (signal?.aborted) return
    const value =
      replacement === undefined && editing === undefined
        ? undefined
        : { original, provider, replacement, editing }
    setSaved(value)
    if (!signal) return
    if (!value) {
      copies.get(signal)?.delete(index)
      return
    }
    let steps = copies.get(signal)
    if (!steps) {
      steps = new Map()
      copies.set(signal, steps)
      signal.addEventListener('abort', () => copies.delete(signal), { once: true })
    }
    steps.set(index, value)
  }
  return { replacement: current?.replacement, editor: current?.editing, save }
}

function forwarding({ team, mode, tokenLimit, steps }: Run, index: number) {
  if (team) {
    if (team.blind) {
      const fresh = t(
        '请在官网新建对话，避免沿用之前的身份和上下文。',
        'Use a fresh chat on the website to keep previous context and identities out.',
      )
      return {
        note:
          fresh +
          (index === 0
            ? team.independent
              ? t(
                  '回填检验标准，独立首答不会收到标准。',
                  ' Paste the criteria. Independent drafts will not see them.',
                )
              : t(
                  '回填评判标准，之后各模型将独立作答。',
                  ' Paste the criteria so each model can answer independently.',
                )
            : index <= steps.length
              ? t(
                  '答案将以代号交给其他参与者和检验模型，正文不会自动隐去身份。',
                  ' The answer will be shared under a label. The text itself is not redacted.',
                )
              : index <= steps.length * 2
                ? t('评语将提交给检验模型。', ' The review will go to the final reviewer.')
                : ''),
        stopsOnSkip: index === 0,
        skipNote:
          index > 0 && index <= steps.length
            ? t(
                '跳过此答案也会跳过该参与者的互评。',
                'Skipping this answer also skips this participant’s peer review.',
              )
            : undefined,
      }
    }
    if (index === 0)
      return {
        note: team.independent
          ? t(
              '请保留完整 JSON。审查重点只在独立首答结束后共享。',
              'Keep the JSON intact. Review suggestions are only shared after drafting.',
            )
          : team.live
            ? t(
                '请保留完整的 JSON 格式。各模型将按选定角度提出方案，收到其他人的发言后即可回应。每次网页发言都需手动回填。',
                'Keep the full JSON intact. Models propose ideas from their assigned perspectives and can respond as others finish. Paste each web reply manually.',
              )
            : team.rounds
              ? t(
                  '请保留完整的 JSON 格式。各模型将按选定角度提出方案，再阅读彼此的发言。每轮网页回复都需手动回填。',
                  'Keep the full JSON intact. Models propose ideas and then read each other’s replies. Paste each round of web replies manually.',
                )
              : t(
                  '请保留完整的分工格式。提交后，各模型会收到原始任务和各自的子任务。网页步骤仍需手动发送。',
                  'Preserve the complete assignment format. Each model gets the original task and its own assignment. Send web tasks manually.',
                ),
        stopsOnSkip: true,
      }
    const round = Math.floor((index - 1) / steps.length)
    if (team.live && round <= (team.rounds ?? 0))
      return {
        note:
          team.independent && !round
            ? t(
                '请在新对话里独立作答。全部首答结束后才开始讨论，内容相同也可以提交。',
                'Use a fresh chat. Discussion waits for all drafts. Matching drafts are accepted.',
              )
            : team.callBudget && round > 0
              ? t(
                  '请原样贴回模型的完整回复，包括同意或暂不发言的标记。表态也占用一次预算。',
                  'Paste the full reply exactly as returned, including any agreement or pass marker. Votes also count as calls.',
                )
              : t(
                  '提交后，参与讨论的模型可立即回应这条发言。检验模型也会收到发言，长文可能只传递节选。',
                  'Other participants can respond when you submit. The reviewer also sees this message. Long replies may be shortened.',
                ),
        skipNote: t(
          '跳过后，该模型将退出后续讨论。如果它负责检验，仍会收到汇总任务。',
          'Skipping removes this participant from the discussion. If selected as reviewer, it still receives the final review task.',
        ),
      }
    if (round < (team.rounds ?? 0))
      return {
        note: t(
          '这条回复会分享给继续讨论的模型和检验模型，长文可能只传递节选。网页步骤仍需手动发送。',
          'Remaining speakers and the reviewer will see this reply. Long replies may be shortened. Send web tasks manually.',
        ),
        skipNote: t(
          '跳过后，该模型将退出后续讨论。如果它负责检验，仍会收到汇总任务。',
          'Skipping removes this participant from the discussion. If selected as reviewer, it still receives the final review task.',
        ),
      }
    if (round === (team.rounds ?? 0)) {
      const reviewer = steps[team.reviewer]
      return {
        note:
          (team.rounds
            ? t('这是最后一轮讨论。收齐发言后，', 'This is the final round. Once all replies arrive, ')
            : t('收齐报告后，', 'Once all reports arrive, ')) +
          (isWeb(reviewer.provider)
            ? t('请手动交给 ', 'send them manually to ')
            : t('将自动交给 ', 'they will be sent automatically to ')) +
          display(reviewer) +
          t(' 检验汇总。长文可能只传递节选。', ' for review. Long replies may be shortened.'),
      }
    }
    return {
      skipNote: t(
        '跳过检验将保留已有发言，本次任务不会生成最终答复。',
        'If you skip the review, the existing messages will be saved without a final answer.',
      ),
    }
  }
  const next = mode === 'relay' && steps[index + 1]
  if (!next) return {}
  const action = isWeb(next.provider)
    ? t('仍需手动发送。', ' Send the next task manually.')
    : t('将自动发送，可能产生费用。', ' It will be sent automatically and may incur charges.')
  return {
    note:
      (tokenLimit
        ? t(
            '若已完成，接力会停止。若尚未完成，请保留完整交接说明。下一棒为 ',
            'The relay ends if the task is complete. Otherwise, keep the full handoff notes. Next model · ',
          )
        : t('提交后将交给 ', 'Your reply will go to ')) +
      display(next) +
      t('，', '.') +
      action,
    stopsOnSkip: true,
  }
}

export function WebReply({
  drafts,
  setDraft,
  submit,
  provider,
  prompt,
  index,
  run,
  desktop,
  lifetime,
}: ReplyProps) {
  const signal = lifetime?.signal
  const { api, url: site } = web[provider]
  // The desktop app opens its side browser for this step.
  const url = desktop ? sideBrowser + '?open=' + encodeURIComponent(site) : site
  const forward = forwarding(run, index)
  const muse = provider === 'museManual'
  const name = muse ? 'Muse Wonder Full' : cloud[api].name
  const instructions = muse
    ? t(
        '请在已订阅的 Muse Code 客户端选择 Wonder Full，推理强度选 Max。粘贴并发送任务后，将回答贴回下方。',
        'In your subscribed Muse Code client, select Wonder Full and set reasoning to Max. Paste and send the task, then paste the reply below.',
      )
    : t('在 ', 'Paste the task on ') +
      name +
      t(' 官网粘贴并发送，复制回答后回到这里。', ', send it and bring the reply back here.')
  const reply = drafts[index] || ''
  const field = useRef<HTMLTextAreaElement>(null)
  useQuoteTarget(field, {
    label: '#' + (index + 1) + ' · ' + name + t(' 的回复', ' reply'),
    insert: (value) => {
      setPasteError('')
      confirmSkip(false)
      setDraft(index, value)
    },
    reply: true,
  })
  const details = useRef<HTMLDetailsElement>(null)
  const { replacement, editor, save } = useStepCopy(signal, index, provider, prompt)
  const taskText = replacement ?? prompt
  const task = useWebReview(taskText, 0, signal)
  const [notice, setNotice] = useState<{
    source: typeof task.source
    status: 'copied' | 'manual' | 'launch'
  }>()
  const status = notice?.source === task.source ? notice.status : undefined
  const copied = status === 'copied' || status === 'launch'
  const canCopy = editor === undefined && task.ready
  const [pasteError, setPasteError] = useState('')
  const [skip, confirmSkip] = useState(false)
  const limit = 1024 * 1024
  // A repeated reply is dropped by the live discussion and still spends a call.
  // Say so before it is sent, and explain why a fresh empty form replaced the last one.
  const { text: trimmed, repeated, opinion } = manualReply(reply, run, index)
  const speakers = run.steps.length
  const pastedTask = !!trimmed && (trimmed === prompt.trim() || trimmed === taskText.trim())
  const last = run.team?.live && opinion && index > speakers ? run.results[index - speakers] : undefined
  const tooLarge = reply.length > limit / 4 && new TextEncoder().encode(reply).length > limit
  const replyText = tooLarge || repeated || pastedTask ? '' : trimmed
  const response = useWebReview(replyText, 180, signal)
  function finish(value: string | null) {
    if (signal?.aborted) return
    save()
    submit(index, value)
  }
  function copy(open: boolean) {
    if (!canCopy) return
    void task.useChecked(async (text, signal) => {
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        if (signal.aborted) return
        if (details.current) details.current.open = true
        setNotice({ source: task.source, status: 'manual' })
        return
      }
      if (signal.aborted) return
      if (!open || muse) return setNotice({ source: task.source, status: 'copied' })
      // With noopener, null can also mean success. Keep a normal link handy
      // for browsers that require a fresh user gesture after async checks.
      setNotice({ source: task.source, status: 'launch' })
      try {
        window.open(url, '_blank', 'noopener,noreferrer')
      } catch {
        // The copy succeeded. The user can open the link without copying again.
      }
    })
  }
  async function paste() {
    setPasteError(
      t(
        '正在读取剪贴板。也可以直接粘贴到输入框。',
        'Reading the clipboard. You can also paste directly into the text box.',
      ),
    )
    try {
      const value = await navigator.clipboard.readText()
      if (!value.trim()) throw Error()
      if (signal?.aborted || !field.current || field.current.value) return
      setDraft(index, value)
      setPasteError('')
    } catch {
      setPasteError(t('请在输入框中手动粘贴回复。', 'Paste the reply into the text box manually.'))
    }
    field.current?.focus()
  }
  return (
    <div className="handoff">
      {last && ['done', 'skipped'].includes(last.status) && (
        <small role="status" className="reply-notice">
          {last.status === 'done'
            ? t(
                '上一条回复已提交成功。这是新的一步，请重新复制任务并取得新的回答。',
                'Your last reply was submitted. This is a new step: copy its task and get a new answer.',
              )
            : t('上一条回复已收到，但没有发布：', 'Your last reply was received but not published: ') +
              systemText(last.note ?? '') +
              t(
                ' 这是新的一步，请重新复制任务并取得新的回答。',
                ' This is a new step: copy its task and get a new answer.',
              )}
        </small>
      )}
      <WebNotice check={task} />
      <div className="handoff-tools">
        <button className="primary" disabled={!canCopy} onClick={() => copy(!muse)}>
          {copied ? <Check /> : <Copy />}
          {muse ? t('复制任务', 'Copy task') : t('复制任务并打开官网', 'Copy task and open website')}
          {!muse && <ArrowUpRight />}
        </button>
        {!muse && (
          <button className="text" disabled={!canCopy} onClick={() => copy(false)}>
            {t('仅复制任务', 'Copy task only')}
          </button>
        )}
        {!muse && canCopy && (
          <a href={url} {...linkProps} className="text handoff-open">
            {t('打开官网', 'Open website')}
            <ArrowUpRight />
          </a>
        )}
        {task.review && task.review.state !== 'failed' && editor === undefined && (
          <button
            type="button"
            className="text"
            disabled={task.busy}
            onClick={() => {
              if (task.review) save(replacement, redactedWebText(taskText, task.review))
            }}
          >
            {t('编辑脱敏副本', 'Edit a redacted copy')}
          </button>
        )}
      </div>
      {editor !== undefined && (
        <div className="handoff-editor">
          <small>
            {t(
              '疑似凭据或代理标识会清空整项，其他风险按行移除。请补全内容。副本仅用于本步复制，不会改写原任务或后续步骤。',
              'Fields with possible credentials or proxy identifiers are cleared. Other flagged lines are removed. Complete this copy for this step only. The original task and later steps are unchanged.',
            )}
          </small>
          <textarea
            aria-label={t('本步脱敏副本', 'Redacted copy for this step')}
            value={editor}
            onChange={(e) => save(replacement, e.target.value)}
          />
          <div className="handoff-tools">
            <button className="text" onClick={() => save(replacement)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="outline"
              disabled={!editor.trim()}
              onClick={() => {
                save(editor)
                setNotice(undefined)
                task.retry()
                recordPrivacyEvent('redacted')
              }}
            >
              {t('使用副本并重查', 'Use copy and recheck')}
            </button>
          </div>
        </div>
      )}
      {editor === undefined && task.review?.state === 'passed' && (
        <>
          <small role="status" className="handoff-feedback">
            {status && (
              <strong>
                {status === 'manual'
                  ? t(
                      '无法写入剪贴板。请选中下方文字手动复制。',
                      'Clipboard unavailable. Select and copy the text below manually.',
                    )
                  : status === 'launch'
                    ? t(
                        '任务已复制。如页面没有打开，请点「打开官网」。',
                        'Task copied. If the page did not open, choose “Open website”.',
                      )
                    : t('任务已复制。', 'Task copied.')}
              </strong>
            )}
            {instructions}
          </small>
          <details ref={details}>
            <summary>
              {replacement !== undefined
                ? t('查看本步副本', 'View this step’s copy')
                : t('查看本步任务', 'View this step’s task')}
            </summary>
            <pre>{taskText}</pre>
          </details>
        </>
      )}
      <div className="reply-label">
        <label htmlFor={'reply-' + index}>
          {name} {t('的回复', 'reply')}
        </label>
        {!reply && (
          <button className="text" onClick={paste}>
            <ClipboardPaste />
            {t('粘贴回复', 'Paste reply')}
          </button>
        )}
      </div>
      <textarea
        id={'reply-' + index}
        ref={field}
        value={reply}
        onChange={(e) => {
          setDraft(index, e.target.value)
          setPasteError('')
          confirmSkip(false)
        }}
        placeholder={
          muse
            ? t(
                '粘贴 Wonder Full 的回答，核对后再提交',
                'Paste the Wonder Full reply and check it before submitting',
              )
            : t(
                '把网页中的回答粘贴到这里，核对后再提交',
                'Paste the website reply and check it before submitting',
              )
        }
      />
      {(pasteError || tooLarge || repeated || pastedTask) && (
        <small role="alert" className="error">
          {tooLarge
            ? t('回复超过 1 MiB，请缩短内容。', 'Your reply is over 1 MiB. Shorten it and try again.')
            : pastedTask
              ? t(
                  '这是任务原文，不是模型的回答。请到官网发送后，复制它的回答。',
                  'This is the task itself, not an answer. Send it on the website and copy the reply.',
                )
              : repeated
                ? t(
                    '这段内容和之前的发言相同，提交后会被略过并占用一次预算。请贴上新的回答，或点「跳过本步」。',
                    'This matches an earlier message. It would be skipped and still use a call. Paste a new answer or skip this step.',
                  )
                : pasteError}
        </small>
      )}
      {!!replyText && <WebNotice check={response} reply />}
      {forward.note && <small className="handoff-next">{forward.note}</small>}
      {skip ? (
        <div className="skip-box">
          <p>
            {forward.skipNote ??
              (forward.stopsOnSkip
                ? t('跳过这一步将结束本次任务。', 'Skipping this step ends the task.')
                : t('跳过后，本步不会记录回复。', 'No reply will be saved for this step.'))}
          </p>
          <button className="text" onClick={() => confirmSkip(false)}>
            {t('取消', 'Cancel')}
          </button>
          <button className="danger" onClick={() => finish(null)}>
            {t('确认跳过', 'Confirm skip')}
          </button>
        </div>
      ) : (
        <div className="actions">
          <button className="muted left" onClick={() => confirmSkip(true)}>
            {t('跳过本步', 'Skip step')}
          </button>
          <button
            className="primary"
            disabled={!response.ready}
            onClick={() => void response.useChecked(finish)}
          >
            {forward.stopsOnSkip && !run.tokenLimit
              ? t('提交回复并继续', 'Submit and continue')
              : t('提交回复', 'Submit reply')}
            {forward.stopsOnSkip && !run.tokenLimit ? <ArrowRight /> : <Check />}
          </button>
        </div>
      )}
    </div>
  )
}
