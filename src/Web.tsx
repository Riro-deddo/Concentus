import { t } from './i18n'
import { useRef, useState } from 'react'
import {
  ArrowUpRight,
  ArrowRight,
  ClipboardPaste,
  Copy,
  KeyRound,
  Globe,
  ShieldCheck,
  Check,
  Split,
  Terminal,
  Workflow,
} from 'lucide-react'
import { AuthForm } from './Accounts'
import { Logo } from './ui'
import {
  available,
  cloud,
  display,
  isWeb,
  web,
  webIds,
  type Web,
  type Run,
  type Client,
  type Provider,
} from './data'

type Props = {
  clients: Client[]
  use: (id: Provider) => void
  webGroup: (mode: 'parallel' | 'relay') => void
  update: (client: Client) => void
  refresh: () => void
  notify: (msg: string) => void
}
const linkProps = { target: '_blank', rel: 'noopener noreferrer' }
export function WebAccounts(p: Props) {
  const [editing, edit] = useState<Client | null>(null)
  return (
    <>
      <p className="auth-intro">
        {t(
          '在当前浏览器打开官网并登录。只要登录仍有效，再次打开就能继续使用，无需 API Key。',
          'Sign in on the official website in this browser. You can reuse that session until it expires. No API key needed.',
        )}
      </p>
      <div className="provider-grid web-grid">
        {webIds.map((id) => {
          const { api, url } = web[id]
          const client = p.clients.find((c) => c.id === api)
          const connected = available(client)
          return (
            <article key={id}>
              <div className="name">
                <Logo id={id} />
                <div className="grow">
                  <h3>{cloud[api].name}</h3>
                  <small>{new URL(url).hostname}</small>
                </div>
              </div>
              <div className="web-choices">
                <a className="outline" href={url} {...linkProps}>
                  {t('打开官网', 'Open website')} <ArrowUpRight />
                </a>
                <button className="primary" onClick={() => p.use(id)}>
                  {t('选用网页版', 'Use web app')}
                </button>
              </div>
              {client && (
                <div className="key-row">
                  <a href={cloud[api].url} {...linkProps}>
                    <KeyRound />
                    {t('申请 API Key', 'Get API key')}
                    <ArrowUpRight />
                  </a>
                  {connected ? (
                    <button className="text" onClick={() => p.use(api)}>
                      {t('选用 API', 'Use API')}
                    </button>
                  ) : (
                    <button className="text" onClick={() => edit(client)}>
                      {t('配置密钥', 'Set up key')}
                    </button>
                  )}
                </div>
              )}
            </article>
          )
        })}
      </div>
      <div className="web-group">
        <span>
          <Globe /> {t('同时选用三个网页版', 'Use all three web apps')}
        </span>
        <button className="outline" onClick={() => p.webGroup('parallel')}>
          <Split />
          {t('三家并行对比', 'Compare all three')}
        </button>
        <button className="outline" onClick={() => p.webGroup('relay')}>
          <Workflow />
          {t('三家接力', 'Relay across all three')}
        </button>
      </div>
      <div className="web-help">
        <h3>{t('网页版如何参与任务', 'How to use web models')}</h3>
        <ol>
          <li>
            {t(
              '选用网页版，在任务页填写要求，确认执行。',
              'Choose a web app, enter a task and confirm the run.',
            )}
          </li>
          <li>
            {t(
              '点击「复制任务并打开官网」，在官网粘贴并发送。',
              'Click “Copy task and open website”, then paste and send it there.',
            )}
          </li>
          <li>
            {t(
              '将完整回答贴回和声，核对后提交。接力时请保留模型给出的交接说明，任务完成后会自动停止。',
              'Paste the full reply back into Concentus, check it and submit. In a relay, keep the handoff notes. The relay stops when the task is complete.',
            )}
          </li>
        </ol>
        <small className="session-note">
          <ShieldCheck />
          {t(
            '登录由官网管理，和声不读取 Cookie 或自动收发。要全自动执行，请配置对应的 API Key。',
            'The website manages sign-in. Concentus does not read cookies or send or fetch messages automatically. To automate the process, use an API key.',
          )}
        </small>
      </div>
      <div className="web-group">
        <span>
          <Terminal /> {t('Muse Wonder Full · 手动回填', 'Muse Wonder Full · Manual')}
        </span>
        <a className="outline" href={web.museManual.url} {...linkProps}>
          {t('订阅说明', 'Subscription details')} <ArrowUpRight />
        </a>
        <button className="outline" onClick={() => p.use('museManual')}>
          {t('选用 Wonder Full', 'Use Wonder Full')}
        </button>
      </div>
      <small className="session-note">
        {t(
          '需订阅 Muse Code 的 Power Usage 或 Maximum Usage 套餐。复制任务后，在客户端选择 Wonder Full 并发送，再将回答贴回和声。和声不会读取你的账号。',
          'Requires a Power Usage or Maximum Usage plan. Copy the task into Muse Code, select Wonder Full and send. Paste the reply back into Concentus. Concentus does not access your account.',
        )}
      </small>
      {editing && (
        <AuthForm
          client={editing}
          close={() => edit(null)}
          update={p.update}
          notify={p.notify}
          refresh={p.refresh}
        />
      )}
    </>
  )
}

export type Replies = {
  drafts: Record<number, string>
  setDraft: (index: number, value: string) => void
  submit: (index: number, value: string | null) => void
}
type ReplyProps = Replies & { provider: Web; prompt: string; index: number; run: Run }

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
            ? t(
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
        note: team.live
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
          team.callBudget && round > 0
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

export function WebReply({ drafts, setDraft, submit, provider, prompt, index, run }: ReplyProps) {
  const { api, url } = web[provider]
  const forward = forwarding(run, index)
  const muse = provider === 'museManual'
  const name = muse ? 'Muse Wonder Full' : cloud[api].name
  const instructions = muse
    ? t(
        '请在已订阅的 Muse Code 客户端选择 Wonder Full，推理强度选 Max。粘贴并发送任务后，将回答贴回下方。',
        'In your subscribed Muse Code client, select Wonder Full and set reasoning to Max. Paste and send the task, then paste the reply below.',
      )
    : t('请在 ', 'Open ') +
      name +
      t(
        ' 官网粘贴并发送，复制回答后回到这里。',
        ' and send the pasted task. Copy the reply and come back here.',
      )
  const reply = drafts[index] || ''
  const field = useRef<HTMLTextAreaElement>(null)
  const details = useRef<HTMLDetailsElement>(null)
  const [copied, setCopied] = useState(false)
  const [note, setNote] = useState('')
  const [pasteError, setPasteError] = useState('')
  const [skip, confirmSkip] = useState(false)
  const limit = 1024 * 1024
  const tooLarge = reply.length > limit / 4 && new TextEncoder().encode(reply).length > limit
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
      setNote(t('任务已复制。', 'Task copied.'))
    } catch {
      setCopied(false)
      if (details.current) details.current.open = true
      setNote(
        t(
          '浏览器未允许复制。请手动复制下方任务。',
          'Clipboard access was blocked. Copy the task below manually.',
        ),
      )
    }
  }
  async function paste() {
    try {
      const value = await navigator.clipboard.readText()
      if (!value.trim()) throw Error()
      if (field.current && !field.current.value) setDraft(index, value)
      setPasteError('')
    } catch {
      setPasteError(t('请在输入框中手动粘贴回复。', 'Paste the reply into the text box manually.'))
    }
    field.current?.focus()
  }
  return (
    <div className="handoff">
      <div className="handoff-tools">
        {muse ? (
          <button className="primary" onClick={copy}>
            {copied ? <Check /> : <Copy />}
            {t('复制任务', 'Copy task')}
          </button>
        ) : (
          <>
            <a {...linkProps} href={url} className="primary" onClick={() => void copy()}>
              {copied ? <Check /> : <Copy />}
              {t('复制任务并打开官网', 'Copy task and open website')}
              <ArrowUpRight />
            </a>
            <button className="text" onClick={copy}>
              {t('仅复制任务', 'Copy task only')}
            </button>
          </>
        )}
      </div>
      <small role="status">{note + instructions}</small>
      <details ref={details}>
        <summary>{t('查看本步任务', 'View this step’s task')}</summary>
        <pre>{prompt}</pre>
        {!muse && (
          <a href={url} {...linkProps} className="text">
            {t('打开官网', 'Open website')}
            <ArrowUpRight />
          </a>
        )}
      </details>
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
      {(pasteError || tooLarge) && (
        <small role="alert" className="error">
          {tooLarge
            ? t('回复超过 1 MiB，请缩短内容。', 'Your reply is over 1 MiB. Shorten it and try again.')
            : pasteError}
        </small>
      )}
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
          <button className="danger" onClick={() => submit(index, null)}>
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
            disabled={!reply.trim() || tooLarge}
            onClick={() => submit(index, reply.trim())}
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
