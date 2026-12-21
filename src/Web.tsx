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
        在当前浏览器打开官网并登录。只要登录仍有效，再次打开就能继续使用，无需 API Key。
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
                  打开官网 <ArrowUpRight />
                </a>
                <button className="primary" onClick={() => p.use(id)}>
                  选用网页版
                </button>
              </div>
              {client && (
                <div className="key-row">
                  <a href={cloud[api].url} {...linkProps}>
                    <KeyRound />
                    申请 API Key
                    <ArrowUpRight />
                  </a>
                  {connected ? (
                    <button className="text" onClick={() => p.use(api)}>
                      选用 API
                    </button>
                  ) : (
                    <button className="text" onClick={() => edit(client)}>
                      配置密钥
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
          <Globe /> 同时选用三个网页版
        </span>
        <button className="outline" onClick={() => p.webGroup('parallel')}>
          <Split />
          三家并行对比
        </button>
        <button className="outline" onClick={() => p.webGroup('relay')}>
          <Workflow />
          三家接力
        </button>
      </div>
      <div className="web-help">
        <h3>网页版如何参与任务</h3>
        <ol>
          <li>选用网页版，在任务页填写要求，确认执行。</li>
          <li>点击「复制任务并打开官网」，在官网粘贴并发送。</li>
          <li>将完整回答贴回和声，核对后提交。接力时请保留模型给出的交接说明，任务完成后会自动停止。</li>
        </ol>
        <small className="session-note">
          <ShieldCheck />
          登录由官网管理，和声不读取 Cookie 或自动收发。要全自动执行，请配置对应的 API Key。
        </small>
      </div>
      <div className="web-group">
        <span>
          <Terminal /> Muse Wonder Full · 手动回填
        </span>
        <a className="outline" href={web.museManual.url} {...linkProps}>
          订阅说明 <ArrowUpRight />
        </a>
        <button className="outline" onClick={() => p.use('museManual')}>
          选用 Wonder Full
        </button>
      </div>
      <small className="session-note">
        需订阅 Muse Code 的 Power Usage 或 Maximum Usage 套餐。复制任务后，在客户端选择 Wonder Full
        并发送，再将回答贴回和声。和声不会读取你的账号。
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
    if (index === 0)
      return {
        note: team.live
          ? '请保留完整的 JSON 格式。各模型将按选定角度提出方案，收到其他人的发言后即可回应。每次网页发言都需手动回填。'
          : team.rounds
            ? '请保留完整的 JSON 格式。各模型将按选定角度提出方案，再阅读彼此的发言。每轮网页回复都需手动回填。'
            : '请保留完整的分工格式。提交后，各模型会收到原始任务和各自的子任务。网页步骤仍需手动发送。',
        stopsOnSkip: true,
      }
    const round = Math.floor((index - 1) / steps.length)
    if (team.live && round <= (team.rounds ?? 0))
      return {
        note:
          team.callBudget && round > 0
            ? '请原样贴回模型的完整回复，包括同意或暂不发言的标记。表态也占用一次预算。'
            : '提交后，参与讨论的模型可立即回应这条发言。检验模型也会收到发言，长文可能只传递节选。',
        skipNote: '跳过后，该模型将退出后续讨论。如果它负责检验，仍会收到汇总任务。',
      }
    if (round < (team.rounds ?? 0))
      return {
        note: '这条回复会分享给继续讨论的模型和检验模型，长文可能只传递节选。网页步骤仍需手动发送。',
        skipNote: '跳过后，该模型将退出后续讨论。如果它负责检验，仍会收到汇总任务。',
      }
    if (round === (team.rounds ?? 0)) {
      const reviewer = steps[team.reviewer]
      return {
        note:
          (team.rounds ? '这是最后一轮讨论。收齐发言后，' : '收齐报告后，') +
          (isWeb(reviewer.provider) ? '请手动交给 ' : '将自动交给 ') +
          display(reviewer) +
          ' 检验汇总。长文可能只传递节选。',
      }
    }
    return { skipNote: '跳过检验将保留已有发言，本次任务不会生成最终答复。' }
  }
  const next = mode === 'relay' && steps[index + 1]
  if (!next) return {}
  const action = isWeb(next.provider) ? '仍需手动发送。' : '将自动发送，可能产生费用。'
  return {
    note:
      (tokenLimit ? '若已完成，接力会停止。若尚未完成，请保留完整交接说明。下一棒为 ' : '提交后将交给 ') +
      display(next) +
      '，' +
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
    ? '请在已订阅的 Muse Code 客户端选择 Wonder Full，推理强度选 Max。粘贴并发送任务后，将回答贴回下方。'
    : '请在 ' + name + ' 官网粘贴并发送，复制回答后回到这里。'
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
      setNote('任务已复制。')
    } catch {
      setCopied(false)
      if (details.current) details.current.open = true
      setNote('浏览器未允许复制。请手动复制下方任务。')
    }
  }
  async function paste() {
    try {
      const value = await navigator.clipboard.readText()
      if (!value.trim()) throw Error()
      if (field.current && !field.current.value) setDraft(index, value)
      setPasteError('')
    } catch {
      setPasteError('请在输入框中手动粘贴回复。')
    }
    field.current?.focus()
  }
  return (
    <div className="handoff">
      <div className="handoff-tools">
        {muse ? (
          <button className="primary" onClick={copy}>
            {copied ? <Check /> : <Copy />}复制任务
          </button>
        ) : (
          <>
            <a {...linkProps} href={url} className="primary" onClick={() => void copy()}>
              {copied ? <Check /> : <Copy />}复制任务并打开官网
              <ArrowUpRight />
            </a>
            <button className="text" onClick={copy}>
              仅复制任务
            </button>
          </>
        )}
      </div>
      <small role="status">{note + instructions}</small>
      <details ref={details}>
        <summary>查看本步任务</summary>
        <pre>{prompt}</pre>
        {!muse && (
          <a href={url} {...linkProps} className="text">
            打开官网
            <ArrowUpRight />
          </a>
        )}
      </details>
      <div className="reply-label">
        <label htmlFor={'reply-' + index}>{name} 的回复</label>
        {!reply && (
          <button className="text" onClick={paste}>
            <ClipboardPaste />
            粘贴回复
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
          muse ? '粘贴 Wonder Full 的回答，核对后再提交' : '把网页中的回答粘贴到这里，核对后再提交'
        }
      />
      {(pasteError || tooLarge) && (
        <small role="alert" className="error">
          {tooLarge ? '回复超过 1 MiB，请缩短内容。' : pasteError}
        </small>
      )}
      {forward.note && <small className="handoff-next">{forward.note}</small>}
      {skip ? (
        <div className="skip-box">
          <p>
            {forward.skipNote ??
              (forward.stopsOnSkip ? '跳过这一步将结束本次任务。' : '跳过后，本步不会记录回复。')}
          </p>
          <button className="text" onClick={() => confirmSkip(false)}>
            取消
          </button>
          <button className="danger" onClick={() => submit(index, null)}>
            确认跳过
          </button>
        </div>
      ) : (
        <div className="actions">
          <button className="muted left" onClick={() => confirmSkip(true)}>
            跳过本步
          </button>
          <button
            className="primary"
            disabled={!reply.trim() || tooLarge}
            onClick={() => submit(index, reply.trim())}
          >
            {forward.stopsOnSkip && !run.tokenLimit ? '提交回复并继续' : '提交回复'}
            {forward.stopsOnSkip && !run.tokenLimit ? <ArrowRight /> : <Check />}
          </button>
        </div>
      )}
    </div>
  )
}
