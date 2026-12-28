import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  MessageCirclePlus,
  Rows2,
  Trash2,
  MessageSquare,
  Square,
  Zap,
} from 'lucide-react'
import { sites } from './engine.mjs'
import {
  apiId,
  download,
  external,
  icons,
  problem,
  stageLabel,
  type Job,
  type Turn,
  type Words,
} from './model'
import './answers.css'

type Edit = (job: Job, index: number, text: string, submit?: boolean, forward?: boolean) => void
type UseReply = (answer: string, label: string, id?: string) => void

function Answer({
  text,
  label,
  id,
  words: { t },
  follow,
}: {
  text: string
  label: string
  id?: string
  words: Words
  follow: UseReply
}) {
  const body = useRef<HTMLPreElement>(null)
  const [feedback, show] = useState<'copied' | 'selected' | 'manual'>()
  useEffect(() => {
    if (!feedback) return
    const timeout = window.setTimeout(() => show(undefined), feedback === 'copied' ? 2400 : 7500)
    return () => clearTimeout(timeout)
  }, [feedback])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      show('copied')
    } catch {
      const element = body.current
      if (!element) return
      const selection = window.getSelection()
      if (selection) {
        const range = document.createRange()
        range.selectNodeContents(element)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      show(selection?.isCollapsed === false ? 'selected' : 'manual')
    }
  }
  return (
    <>
      <pre ref={body}>{text}</pre>
      <div className="answer-actions">
        <button
          className="copy-answer"
          onClick={copy}
          aria-label={t('复制回复', 'Copy reply') + ' · ' + label}
        >
          {feedback === 'copied' ? <Check /> : <Copy />}
          <span role="status">{feedback === 'copied' ? t('已复制', 'Copied') : t('复制', 'Copy')}</span>
        </button>
        <button
          className="follow-answer"
          onClick={() => follow(text, label, id)}
          aria-label={t('追问', 'Follow up') + ' · ' + label}
        >
          <MessageCirclePlus />
          {t('追问', 'Follow up')}
        </button>
      </div>
      {feedback && feedback !== 'copied' && (
        <p role="status" className="copy-feedback">
          {feedback === 'selected'
            ? t('已选中回复，请手动复制。', 'Reply selected. Copy the selection manually.')
            : t('请手动选择并复制回复。', 'Select the reply and copy it manually.')}
        </p>
      )}
    </>
  )
}

function Response({
  job,
  turn,
  edit,
  words,
  follow,
}: {
  job: Job
  turn: Turn
  edit: Edit
  words: Words
  follow: UseReply
}) {
  const { t, name } = words
  const [forward, allow] = useState(false)
  const site = sites.find((s) => s.id === turn.id)!
  const details = useRef<HTMLDetailsElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const pending = turn.submit && job.status === 'active'
  const submitted = !!turn.reply && !turn.submit && !turn.stream && !turn.failed
  const label = stageLabel(job, turn, words)
  const taskWarning = problem(pending ? turn.prompt : '', words)
  const warning =
    turn.reply.length > 64000 ? { block: true, message: '' } : problem(pending ? turn.reply : '', words)
  const repeated = pending && !!turn.reply.trim() && turn.reply.trim() === turn.prompt.trim()
  async function copy() {
    if (!pending || taskWarning.block) return
    try {
      await navigator.clipboard.writeText(turn.prompt)
      setCopied(true)
      setNotice(t('已复制，请在官网新对话中粘贴并发送。', 'Copied. Send it in a new chat on the site.'))
    } catch {
      if (!details.current || !area.current) return
      details.current.open = true
      area.current.focus()
      area.current.select()
      setNotice(t('请手动复制已选中的任务文本。', 'Copy the selected task text manually.'))
    }
  }
  const title = (
    <>
      {apiId(turn.id) ? <Zap /> : <img src={icons[turn.id]} alt="" />}
      <span className="answer-name">{name(turn.id)}</span>
      {turn.stage === 'relay' && <small>{label}</small>}
    </>
  )
  return (
    <article data-step={turn.index} data-provider={turn.id} className="step" tabIndex={-1}>
      <h3>
        {title}
        {submitted && <Check aria-label={t('已提交', 'Submitted')} />}
      </h3>
      {apiId(turn.id) && <small className="answer-source">{job.destinations[turn.id]}</small>}
      {submitted ? (
        <Answer text={turn.reply} label={name(turn.id)} id={turn.id} words={words} follow={follow} />
      ) : apiId(turn.id) ? (
        <>
          {turn.stream && (
            <p className="live" role="status">
              {t('正在生成…', 'Generating…')}
            </p>
          )}
          {turn.failed && <small>{t('未完成', 'Interrupted')}</small>}
          {turn.reply && <pre>{turn.reply}</pre>}
        </>
      ) : pending ? (
        <>
          <div className="controls">
            <button className="copy light" disabled={taskWarning.block} onClick={copy}>
              {copied ? <Check /> : <Copy />}
              {t('复制任务', 'Copy task')}
            </button>
            <a href={site.url} {...external}>
              {t('打开官网', 'Open site')}
              <ArrowUpRight />
            </a>
          </div>
          {notice && (
            <p role="status" className="copy-notice">
              {notice}
            </p>
          )}
          {taskWarning.message && (
            <p className="warning" role="alert">
              {taskWarning.message}
            </p>
          )}
          <details ref={details}>
            <summary>
              <ChevronRight />
              {t('查看本步任务', 'View prompt')}
            </summary>
            <textarea
              className="task-text"
              aria-label={t('本步任务', 'Prompt for this step')}
              ref={area}
              readOnly
              value={turn.prompt}
            />
          </details>
          <textarea
            className="reply"
            aria-label={name(turn.id) + t('的回复', ' reply')}
            value={turn.reply}
            spellCheck={false}
            autoComplete="off"
            placeholder={t(
              '将' + name(turn.id) + '的完整回复粘贴到这里…',
              'Paste the full reply from ' + name(turn.id) + '…',
            )}
            onChange={(e) => {
              allow(false)
              edit(job, turn.index, e.target.value)
            }}
          />
          {(turn.reply.length > 64000 || repeated || warning.message) && (
            <p className="warning" role="alert">
              {turn.reply.length > 64000
                ? t('回复最多 64,000 字。', 'Limit replies to 64,000 characters.')
                : repeated
                  ? t('这是任务原文，请粘贴网站的回答。', 'Paste the reply, not the prompt.')
                  : warning.message}
            </p>
          )}
          {turn.forward && (
            <label className="forward">
              <input type="checkbox" checked={forward} onChange={(e) => allow(e.target.checked)} />
              {t('允许后续 API 步骤引用这条回复', 'Allow later API steps to use this reply')}
            </label>
          )}
          <button
            className="primary submit"
            disabled={
              (!!turn.forward && !forward) ||
              !turn.reply.trim() ||
              turn.reply.length > 64000 ||
              warning.block ||
              repeated
            }
            onClick={() => edit(job, turn.index, turn.reply, true, forward)}
          >
            <Check />
            {t('提交回复', 'Submit reply')}
          </button>
        </>
      ) : (
        <pre>{turn.reply || t('步骤已停止。', 'Step stopped.')}</pre>
      )}
    </article>
  )
}

// Preserve execution order even when models finish their independent answers out of order.
function phases(job: Job, turns: Turn[], words: Words) {
  const groups: { title: string; turns: Turn[] }[] = []
  for (const turn of turns) {
    const title = turn.stage === 'relay' ? words.mode.relay : stageLabel(job, turn, words)
    const last = groups.at(-1)
    if (last?.title === title) last.turns.push(turn)
    else groups.push({ title, turns: [turn] })
  }
  return groups
}

type Post = (job: Job, text: string, target: string, drop?: number) => void
function Board({ job, words, post }: { job: Job; words: Words; post: Post }) {
  const { t, name } = words
  const [text, write] = useState('')
  const [target, choose] = useState('')
  const warning = problem(text, words)
  const long = job.notes.reduce((sum, n) => sum + n.text.length + 1, text.length) > 12000
  return (
    <details className="task-notes">
      <summary>
        <MessageSquare />
        {t('留言板', 'Board')} · {job.notes.length}
      </summary>
      {job.notes.map((note, i) => (
        <div key={i}>
          <small>
            {note.target ? name(note.target) : t('所有参与者', 'Everyone')} ·{' '}
            {note.used.length
              ? t('已用于步骤 ', 'Used in steps ') + note.used.map((n) => n + 1).join(', ')
              : t('未使用', 'Not used')}
          </small>
          <pre>{note.text}</pre>
          {job.status === 'active' && (
            <button onClick={() => post(job, '', '', i)}>{t('移除', 'Remove')}</button>
          )}
        </div>
      ))}
      {job.status === 'active' && (
        <>
          <textarea
            className="board-input"
            aria-label={t('新增留言', 'New note')}
            value={text}
            onChange={(e) => write(e.target.value)}
            placeholder={t(
              '仅加入后续生成的任务，不会重发已开始的步骤',
              'Applies to future prompts only. Started steps will not be resent.',
            )}
          />
          {(long || warning.message) && (
            <p className="warning" role="alert">
              {long ? t('留言总长超出 12000 字。', 'Notes exceed 12,000 characters.') : warning.message}
            </p>
          )}
          <div className="controls">
            <select
              value={target}
              onChange={(e) => choose(e.target.value)}
              aria-label={t('留言对象', 'Share with')}
            >
              <option value="">{t('所有参与者', 'Everyone')}</option>
              {job.plan.ids.map((id) => (
                <option key={id} value={id}>
                  {name(id)}
                </option>
              ))}
            </select>
            <button
              className="light post-note"
              disabled={long || !text.trim() || warning.block}
              onClick={() => {
                post(job, text.trim(), target)
                write('')
              }}
            >
              {t('共享留言', 'Share note')}
            </button>
          </div>
        </>
      )}
    </details>
  )
}

export function Conversation({
  job,
  words,
  edit,
  remove,
  post,
  useReply: follow,
}: {
  job: Job
  words: Words
  edit: Edit
  remove: () => void
  post: Post
  useReply: UseReply
}) {
  const { t, name, mode } = words
  const [stacked, stack] = useState(false)
  const compare = job.plan.mode === 'compare' && job.turns.length > 1
  const pending = job.turns.filter((turn) => turn.submit)
  const archive = job.plan.mode === 'relay' || job.plan.mode === 'team'
  const previous = job.turns.filter((turn) => !turn.submit && !turn.stream)
  const card = (turn: Turn) => <Response key={turn.index} {...{ job, words, edit, turn, follow }} />
  const content = useRef<HTMLDivElement>(null)
  const history = useRef<HTMLDetailsElement>(null)
  const live = job.turns.filter((turn) => turn.submit || turn.stream)
  const stage = live[0]?.stage
  const count = job.turns.length
  const finished = job.status === 'done' && (
    <h2 className="finished" role="status">
      <Check />
      <span>{t('已完成', 'Completed')}</span>
    </h2>
  )
  useEffect(() => {
    if (count && archive && !history.current?.open) content.current?.scrollIntoView({ block: 'nearest' })
  }, [count, archive])
  const instructions =
    job.plan.mode === 'team'
      ? t(
          '每一步请在官网新开对话。保留完整格式，含 JSON 和标记。后续任务可能会引用之前的回复。',
          'Start a new chat at each step. Keep all JSON and markers. Later prompts may quote earlier replies.',
        )
      : job.mode === 'relay'
        ? t(
            '请保留结尾的交接标记。未完成的内容会写入下一棒的任务，已完成则提前结束。',
            'Keep the handoff marker. Unfinished work passes to the next step. A complete answer ends the relay.',
          )
        : t(
            '复制任务，在对应官网登录并发送，再把完整回答贴回这里。',
            'Copy the task, sign in and send it on each site, then paste its full reply here.',
          )
  return (
    <section className="conversation">
      <div className="job-bar">
        <h1>{mode[job.mode]}</h1>
        {job.status === 'active' && (
          <button className="light stop" onClick={() => job.controller.abort()}>
            <Square />
            {t('停止', 'Stop')}
          </button>
        )}
        {job.status === 'done' && (
          <button id="export" className="light" onClick={() => download(job, words)}>
            <Download />
            {t('导出', 'Export')}
          </button>
        )}
        <button
          className="icon danger"
          aria-label={t('删除任务', 'Delete task')}
          title={t('删除任务', 'Delete task')}
          onClick={remove}
        >
          <Trash2 />
        </button>
      </div>
      <div className="question">{job.prompt}</div>
      {job.plan.apiCalls > 0 && (
        <div className="usage" role="status">
          <b>
            {job.mode === 'auto' ? words.mode[job.plan.mode] + ' · ' : ''}API {job.usage?.calls ?? 0} /{' '}
            {job.plan.apiCalls}
          </b>
          {job.usage && (
            <span>
              {job.usage.estimated ? t('约 ', '~ ') : ''}
              {t('输入 ', 'In ')}
              {job.usage.input} · {t('输出 ', 'Out ')}
              {job.usage.output} tokens
              {job.usage.cost !== undefined ? ' · $' + job.usage.cost.toFixed(5) : ''}
            </span>
          )}
        </div>
      )}
      <Board {...{ job, words, post }} />
      {job.status === 'active' && pending.length > 0 && <p className="hint">{instructions}</p>}
      {!compare && pending.length > 1 && (
        <nav className="jump">
          {pending.map((turn) => (
            <button
              key={turn.index}
              className="light"
              onClick={() =>
                document.querySelector<HTMLElement>('[data-step="' + turn.index + '"] .reply')?.focus()
              }
            >
              <img src={icons[turn.id]} alt="" />
              {name(turn.id)}
            </button>
          ))}
        </nav>
      )}
      {archive && previous.length > 0 && (
        <details className="previous" ref={history}>
          <summary>
            <ChevronRight />
            {job.plan.mode === 'team' ? t('讨论过程', 'Discussion') : t('接力过程', 'Handoffs')} ·{' '}
            {previous.length}
          </summary>
          {phases(job, previous, words).map(({ title, turns }) => (
            <section className="reply-stage" key={turns[0].index}>
              <h2>{title}</h2>
              <div className="cards">{turns.map(card)}</div>
            </section>
          ))}
        </details>
      )}
      <div ref={content} className={compare ? (stacked ? 'comparison stacked' : 'comparison') : undefined}>
        {job.status === 'stopped' && (
          <p role="status" className="warning">
            {job.usage?.calls ? job.error : t('任务已停止。', 'Task stopped.')}
          </p>
        )}
        {job.status === 'failed' && (
          <p role="alert" className="warning">
            {job.error}
          </p>
        )}
        {!compare && finished}
        {stage && job.plan.mode === 'team' && <h2 className="phase">{stageLabel(job, live[0], words)}</h2>}
        {compare && (
          <div className="answer-tools">
            {finished}
            <nav className="answer-jump" aria-label={t('跳到模型回复', 'Jump to reply')}>
              {job.turns.map((turn) => (
                <button
                  key={turn.index}
                  title={name(turn.id)}
                  onClick={() => {
                    const step = content.current?.querySelector<HTMLElement>(
                      '[data-step="' + turn.index + '"]',
                    )
                    if (!step) return
                    const field = step.querySelector<HTMLTextAreaElement>('textarea.reply')
                    ;(field ?? step).focus({ preventScroll: true })
                    step.scrollIntoView({ block: 'start' })
                  }}
                >
                  {apiId(turn.id) ? <Zap /> : <img src={icons[turn.id]} alt="" />}
                  <span>{name(turn.id)}</span>
                </button>
              ))}
            </nav>
            <button className="layout-toggle" onClick={() => stack(!stacked)}>
              {stacked ? <Columns2 /> : <Rows2 />}
              {stacked ? t('并排查看', 'Side by side') : t('上下查看', 'Stack replies')}
            </button>
          </div>
        )}
        <div className="cards">{(archive ? live : job.turns).map(card)}</div>
        {archive && job.final && (
          <article className="step output">
            <h3>{t('最终结果', 'Final result')}</h3>
            <Answer text={job.final} label={t('最终结果', 'Final result')} words={words} follow={follow} />
          </article>
        )}
      </div>
    </section>
  )
}
