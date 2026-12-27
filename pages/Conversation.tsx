import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, ChevronRight, Copy, Download, Trash2 } from 'lucide-react'
import { sites } from './engine.mjs'
import { download, external, icons, problem, stageLabel, type Job, type Turn, type Words } from './model'

type Edit = (job: Job, index: number, text: string, submit?: boolean) => void
function Response({ job, turn, edit, words }: { job: Job; turn: Turn; edit: Edit; words: Words }) {
  const { t, name } = words
  const site = sites.find((s) => s.id === turn.id)!
  const details = useRef<HTMLDetailsElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const pending = turn.submit && job.status === 'active'
  const submitted = !!turn.reply && !turn.submit
  const label = stageLabel(job, turn, words)
  const taskWarning = problem(turn.prompt, words)
  const warning = turn.reply.length > 64000 ? { block: true, message: '' } : problem(turn.reply, words)
  const repeated = !!turn.reply.trim() && turn.reply.trim() === turn.prompt.trim()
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
      <img src={icons[turn.id]} alt="" />
      {name(turn.id)} <small>{label}</small>
    </>
  )
  return (
    <article data-step={turn.index} data-provider={turn.id} className="step">
      <h3>
        {title}
        {submitted && <Check aria-label={t('已提交', 'Submitted')} />}
      </h3>
      {pending ? (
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
            onChange={(e) => edit(job, turn.index, e.target.value)}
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
          <button
            className="primary submit"
            disabled={!turn.reply.trim() || turn.reply.length > 64000 || warning.block || repeated}
            onClick={() => edit(job, turn.index, turn.reply, true)}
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

export function Conversation({
  job,
  words,
  edit,
  remove,
}: {
  job: Job
  words: Words
  edit: Edit
  remove: () => void
}) {
  const { t, name, mode } = words
  const pending = job.turns.filter((turn) => turn.submit)
  const archive = job.mode === 'relay' || job.mode === 'team'
  const previous = job.turns.filter((turn) => !turn.submit)
  const card = (turn: Turn) => <Response key={turn.index} {...{ job, words, edit, turn }} />
  const content = useRef<HTMLDivElement>(null)
  const stage = pending[0]?.stage
  const count = job.turns.length
  useEffect(() => {
    if (count && archive) content.current?.scrollIntoView({ block: 'nearest' })
  }, [count, archive])
  const instructions =
    job.mode === 'team'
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
      {job.status === 'active' && <p className="hint">{instructions}</p>}
      {pending.length > 1 && (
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
        <details className="previous">
          <summary>
            <ChevronRight />
            {t('已提交的回复', 'Submitted replies')} · {previous.length}
          </summary>
          <div className="cards">{previous.map(card)}</div>
        </details>
      )}
      <div ref={content}>
        {job.status === 'failed' && (
          <p role="alert" className="warning">
            {job.error}
          </p>
        )}
        {job.status === 'done' && (
          <h2 className="finished" role="status">
            <Check />
            {t('已完成', 'Completed')}
          </h2>
        )}
        {stage && job.mode === 'team' && <h2 className="phase">{stageLabel(job, pending[0], words)}</h2>}
        <div className="cards">{(archive ? pending : job.turns).map(card)}</div>
        {archive && job.final && (
          <article className="step output">
            <h3>{t('最终结果', 'Final result')}</h3>
            <pre>{job.final}</pre>
          </article>
        )}
      </div>
    </section>
  )
}
