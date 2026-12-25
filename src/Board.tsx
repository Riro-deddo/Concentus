import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  AtSign,
  CircleUserRound,
  ClipboardPaste,
  ListFilter,
  MessageCircleReply,
  MessagesSquare,
  Pin,
  PinOff,
  Play,
  Reply,
  Search,
  Square,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { locale, t } from './i18n'
import { Logo } from './ui'
import { BoardDialog, type BoardDialogState } from './BoardDialog'
import {
  memberKey,
  nameOf,
  providerOf,
  unread,
  useBoard,
  type BoardState,
  type Member,
  type Message,
} from './boardState'
import './board.css'

type Props = {
  folder: { id: string; projectKey: string }
  choices: Member[]
  disabled: boolean
  onUse: (text: string) => void
  draft: string
  onBusy: (busy: boolean) => void
}
const maxLength = 4000
type Draft = { text: string; to: string; reply?: Pick<Message, 'from' | 'to' | 'id' | 'at'> }
// Unsent board messages belong to this tab only, including the recipient and
// reply identity. Never fall back to a public post if a member disappears.
const drafts = new Map<string, Draft>()
const quote = (m: Message) => nameOf(m.from) + ' · ' + m.text.slice(0, 160)

function RunInfo({ run }: { run: NonNullable<BoardState['run']> }) {
  const label = {
    active: t('讨论中', 'Running'),
    stopped: t('已停止', 'Stopped'),
    limit: t('已达调用上限', 'Call limit reached'),
    error: t('调用失败', 'Call failed'),
    budget: t('已达预算上限', 'Budget limit reached'),
    interrupted: t('已中断', 'Interrupted'),
  }[run.status]
  return (
    <div className="board-usage">
      <small>
        {label} · {run.calls} / {run.limit} {t('次调用', 'calls')}
        {(run.usd != null || run.spent > 0 || run.reserved > 0) && (
          <>
            {' '}
            · ${Number((run.spent + run.reserved).toFixed(9))}
            {run.usd != null && ' / $' + run.usd}
          </>
        )}
      </small>
      {!!run.reserved && <small>{t('其中预留 $', 'Includes reserved $') + run.reserved}</small>}
      {!!run.unknown && <small>{run.unknown + t(' 次费用未知', ' with unknown cost')}</small>}
      {!!run.silent && (
        <small>
          {run.silent + t(' 次已读未发言，计入调用次数', ' read without a reply, counted toward the limit')}
        </small>
      )}
      {run.reason && <small className={run.status === 'error' ? 'error' : ''}>{run.reason}</small>}
    </div>
  )
}

// Keep the editor and consent dialogs scoped to one open project.
export function Board(props: Props) {
  return <ProjectBoard key={props.folder.id} {...props} />
}

function ProjectBoard({ folder, choices, disabled, onUse, draft, onBusy }: Props) {
  const { board, active, current, mine, pending, error, read, change, dismiss } = useBoard(folder.id, onBusy)
  const [dialog, setDialog] = useState<BoardDialogState>()
  const [query, setQuery] = useState('')
  const [pinned, setPinned] = useState(false)
  const [filter, setFilter] = useState('')
  const [to, setTo] = useState(() => drafts.get(folder.projectKey)?.to ?? '*')
  const [text, setText] = useState(() => drafts.get(folder.projectKey)?.text ?? '')
  const [reply, setReply] = useState<Draft['reply']>(() => drafts.get(folder.projectKey)?.reply)
  useEffect(() => {
    if (text) drafts.set(folder.projectKey, { text, to, reply })
    else drafts.delete(folder.projectKey)
  }, [folder.projectKey, text, to, reply])
  const editor = useRef<HTMLTextAreaElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const jump = useRef<number>(undefined)
  const lang = locale()
  const time = useMemo(
    () => new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }),
    [lang],
  )
  const latest = board?.messages.at(-1)?.id
  useEffect(() => {
    if (board && !board.messages.length && !board.members.length && !text) {
      setFilter('')
      setPinned(false)
      setQuery('')
      setReply(undefined)
      setTo('*')
    }
  }, [board, text])
  useEffect(() => {
    const el = feed.current
    if (!el) return
    if (jump.current) {
      const target = el.querySelector<HTMLElement>('[data-message="' + jump.current + '"]')
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
      jump.current = undefined
    } else if (pinned || query || filter) el.scrollTop = 0
    else if (following.current) el.scrollTop = el.scrollHeight
  }, [latest, pinned, query, filter])

  if (!board)
    return error ? (
      <div role="alert" className="ws-row">
        <small className="error">{error}</small>
        <button className="text" onClick={read}>
          {t('重试', 'Retry')}
        </button>
      </div>
    ) : (
      <div role="status" className="feature-status">
        <i className="spinner" />
        {t('正在读取留言…', 'Loading messages…')}
      </div>
    )

  const { messages, members, run, revision } = board
  const busy = disabled || !!pending
  const locked = busy || !!active
  const keys = members.map(memberKey)
  const online = new Set(choices.map(memberKey))
  const counts = new Map(keys.map((key) => [key, unread(board, key)]))
  const unreadAny = [...counts.values()].some(Boolean)
  const all = new Map(messages.map((m) => [m.id, m]))
  const pins = messages.filter((m) => m.pinned).length
  const needle = query
    .trim()
    .toLowerCase()
    .replace(/^[@＠]/, '')
  const filtered = !!query || !!filter || pinned
  const participants = new Set([...keys, ...messages.flatMap((m) => [m.from, m.to])])
  participants.delete('*')
  const visible = messages.filter(
    (m) =>
      (!pinned || m.pinned) &&
      (!filter || m.from === filter || m.to === filter) &&
      (!needle || [m.text, nameOf(m.from), nameOf(m.to)].some((s) => s.toLowerCase().includes(needle))),
  )
  const restricted = !!reply && reply.to !== '*'
  const allowed = restricted ? keys.filter((key) => key === reply.from || key === reply.to) : keys
  const missing = to !== '*' && !allowed.includes(to)
  const parent = reply && all.get(reply.id)
  const deleted = !!reply && (parent?.at !== reply.at || parent.from !== reply.from || parent.to !== reply.to)
  const full = messages.length >= (active ? 499 : 500)
  const over = text.length > maxLength
  const valid = !!text.trim() && !over && !missing && !deleted && !full
  const show = (kind: BoardDialogState['kind'], message?: number) => {
    dismiss()
    setDialog({ kind, revision, message })
  }
  const resetFilters = () => {
    setQuery('')
    setPinned(false)
    setFilter('')
  }
  function address(key: string, parent?: Draft['reply']) {
    setReply(parent && { id: parent.id, from: parent.from, to: parent.to, at: parent.at })
    setTo(key)
    editor.current?.focus()
  }
  async function post() {
    if (!valid || busy) return
    if (await change({ action: 'post', text: text.trim(), to, replyTo: reply?.id })) {
      following.current = true
      setText('')
      resetFilters()
      setReply(undefined)
      setTo('*')
      requestAnimationFrame(() => editor.current?.focus())
    }
  }
  const searchLabel = t('搜索留言或成员', 'Search messages or members')
  const filterLabel = t('按发件人或收件人筛选', 'Filter by sender or recipient')
  const contextLabel = t('查看上下文', 'Show in context')
  const pinHint = t(
    '取最近 8 条可见置顶留言，每条最多 1000 字。',
    'Up to 1,000 characters from each of the latest 8 visible pins.',
  )
  const taskLimit = t(
    '加入后任务会超过 12000 字，请先缩短任务草稿。',
    'This would exceed 12,000 characters. Shorten the task draft first.',
  )
  const manage = t('管理成员', 'Manage members')
  const remove = t('删除留言', 'Delete message')
  const clear = t('清空留言板', 'Clear board')
  const cancel = t('取消回复', 'Cancel reply')
  return (
    <div className="ws-board" role="region" aria-label={t('协作留言板', 'Collaboration board')}>
      <div className="board-rail">
        <div className="line">
          <h3>
            {t('项目成员', 'Members')} · {members.length}
          </h3>
          <button
            className="text board-manage"
            aria-haspopup="dialog"
            disabled={locked}
            onClick={() => show('members')}
          >
            <Users />
            {manage}
          </button>
        </div>
        <div className="board-members">
          {!members.length && (
            <small>
              {t(
                '添加模型即可 @ 成员。成员列表与本项目的任务分开保存。',
                'Add models to @mention them. This project’s board has its own member list.',
              )}
            </small>
          )}
          {members.map((m) => {
            const key = memberKey(m)
            const count = counts.get(key)!
            const speaking = active && key === current
            return (
              <button
                key={key}
                className="board-member"
                aria-pressed={to === key}
                title={'@' + nameOf(key)}
                disabled={busy || !allowed.includes(key)}
                onClick={() => address(key, reply)}
              >
                <Logo id={m.provider} />
                <span>
                  <strong>{nameOf(key)}</strong>
                  <small>
                    {speaking ? <i className="spinner" /> : <i className={online.has(key) ? 'ready' : ''} />}
                    {speaking
                      ? t('回复中', 'Replying')
                      : online.has(key)
                        ? t('可用', 'Available')
                        : t('离线', 'Offline')}
                    {!!count && <b>{count + t(' 条未读', ' unread')}</b>}
                  </small>
                </span>
                <AtSign />
              </button>
            )
          })}
        </div>
        <div className="board-automation">
          {active ? (
            <>
              <div role="status">
                {current
                  ? nameOf(current) + t(' 正在回复…', ' is replying…')
                  : t('等待可处理的留言', 'Waiting for messages')}
                {!mine && <small>{t('由另一窗口启动', 'Started in another window')}</small>}
              </div>
              <button
                className="outline danger board-stop"
                disabled={!!pending}
                onClick={() => void change({ action: 'stop' })}
              >
                <Square />
                {t('停止讨论', 'Stop discussion')}
              </button>
            </>
          ) : (
            <>
              <button
                className="outline board-once"
                disabled={locked || !unreadAny || full}
                aria-haspopup="dialog"
                onClick={() => show('once')}
              >
                <MessageCircleReply />
                {t('回复一次', 'Reply once')}
              </button>
              <button
                className="outline board-auto"
                disabled={locked || !members.length || full}
                aria-haspopup="dialog"
                onClick={() => show('auto')}
              >
                <Play />
                {t('自动讨论', 'Auto discussion')}
              </button>
            </>
          )}
          {run && <RunInfo run={run} />}
        </div>
        <small>
          {active
            ? t(
                '新留言会参与本次讨论。离开留言板会停止本窗口启动的讨论。',
                'New messages join this discussion. Leaving stops discussions started here.',
              )
            : t(
                '留言保存在本机。只有确认启动后才会调用模型，离线成员的未读留言会保留。',
                'Messages stay on this device until you start model replies. Offline members keep their unread messages.',
              )}
        </small>
      </div>
      <div className="board-main">
        {disabled && (
          <small role="status">
            {t(
              '请先完成当前任务或处理待审修改。',
              'Finish the current task or review pending edits to continue.',
            )}
          </small>
        )}
        <div className="board-tools">
          <label className="ws-search board-search">
            <Search />
            <input
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label
            className={'board-filter' + (filter ? ' selected' : '')}
            title={filter ? nameOf(filter) : filterLabel}
          >
            <AtSign />
            <select value={filter} aria-label={filterLabel} onChange={(e) => setFilter(e.target.value)}>
              <option value="">{t('全部成员', 'All members')}</option>
              {[...participants].map((key) => (
                <option key={key} value={key}>
                  {nameOf(key)}
                </option>
              ))}
            </select>
          </label>
          <button
            className="board-pinned"
            title={pinHint}
            aria-pressed={pinned}
            onClick={() => setPinned(!pinned)}
          >
            <Pin />
            {t('置顶', 'Pinned')} · {pins}
          </button>
          <button
            className="icon board-clear"
            title={clear}
            aria-label={clear}
            aria-haspopup="dialog"
            disabled={locked || (!members.length && !messages.length && !run)}
            onClick={() => show('clear')}
          >
            <Trash2 />
          </button>
        </div>
        {(filter || pinned) && (
          <div className="board-filters">
            {filter && (
              <button className="text" onClick={() => setFilter('')}>
                @{nameOf(filter)}
                <X />
              </button>
            )}
            {pinned && <small>{pinHint}</small>}
          </div>
        )}
        <div
          ref={feed}
          className="board-feed"
          role="log"
          aria-label={t('项目留言', 'Project messages')}
          onScroll={(e) => {
            const el = e.currentTarget
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
          }}
        >
          {!visible.length && (
            <div className="board-empty">
              <MessagesSquare />
              {!messages.length ? (
                <>
                  <strong>{t('记录项目的第一条留言', 'Leave the first project note')}</strong>
                  <small>
                    {t(
                      '可以先写下问题或决定。置顶的留言可在后续任务中继续使用。',
                      'Capture a question or decision. Pin messages to use in future tasks.',
                    )}
                  </small>
                </>
              ) : (
                <small>
                  {pinned && !query
                    ? t('暂无置顶留言', 'No pinned messages')
                    : t('没有匹配的留言', 'No matching messages')}
                </small>
              )}
            </div>
          )}
          {visible.map((m) => {
            const parent = m.replyTo != null && all.get(m.replyTo)
            const provider = providerOf(m.from)
            const pin = m.pinned ? t('取消置顶', 'Unpin') : t('置顶留言', 'Pin message')
            const recipient = m.from === 'user' ? m.to : m.from
            const target = !keys.includes(recipient) && m.to !== '*' && keys.includes(m.to) ? m.to : recipient
            const tooLong = (draft ? draft.length + 2 : 0) + m.text.length > 12000
            return (
              <article className="board-message" key={m.id} data-message={m.id} tabIndex={-1}>
                <div className="board-avatar">{provider ? <Logo id={provider} /> : <CircleUserRound />}</div>
                <div>
                  <div className="board-byline">
                    <strong>{nameOf(m.from)}</strong>
                    <span>{m.to === '*' ? t('公开', 'Public') : '@' + nameOf(m.to)}</span>
                    {m.to !== '*' && m.to !== 'user' && (
                      <small>
                        {(board.read[m.to] ?? 0) >= m.id ? t('已读', 'Read') : t('未读', 'Unread')}
                      </small>
                    )}
                    {m.pinned && <Pin aria-label={t('已置顶', 'Pinned')} />}
                    <time>{time.format(m.at)}</time>
                  </div>
                  {m.replyTo != null && (
                    <div className="board-quote">
                      {parent ? quote(parent) : t('原留言已删除', 'Original message deleted')}
                    </div>
                  )}
                  <div className="board-body">{m.text}</div>
                  <div className="board-actions">
                    <button className="board-reply" disabled={busy} onClick={() => address(target, m)}>
                      <Reply />
                      {t('回复', 'Reply')}
                    </button>
                    <button
                      className="board-use"
                      title={tooLong ? taskLimit : undefined}
                      disabled={locked || tooLong}
                      onClick={() => onUse(m.text)}
                    >
                      <ArrowUpRight />
                      {t('加入任务', 'Add to task')}
                    </button>
                    {filtered && (
                      <button
                        className="icon board-context"
                        title={contextLabel}
                        aria-label={contextLabel}
                        onClick={() => {
                          jump.current = m.id
                          resetFilters()
                        }}
                      >
                        <ListFilter />
                      </button>
                    )}
                    <button
                      className="icon board-pin"
                      title={pin}
                      aria-label={pin}
                      disabled={busy}
                      onClick={() => void change({ action: 'pin', message: m.id })}
                    >
                      {m.pinned ? <PinOff /> : <Pin />}
                    </button>
                    <button
                      className="icon board-delete"
                      title={remove}
                      aria-label={remove}
                      disabled={locked}
                      onClick={() => show('delete', m.id)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  {tooLong && <small>{taskLimit}</small>}
                </div>
              </article>
            )
          })}
        </div>
        {!dialog && error && (
          <small className="error" role="alert">
            {error}
          </small>
        )}
        <div className="board-compose">
          {reply && (
            <div className="board-parent">
              <div className="board-quote">
                {parent && !deleted ? quote(parent) : t('原留言已删除', 'Original message deleted')}
              </div>
              <button
                className="icon"
                title={cancel}
                aria-label={cancel}
                disabled={busy}
                onClick={() => {
                  setReply(undefined)
                  if (!text) setTo('*')
                }}
              >
                <X />
              </button>
            </div>
          )}
          <textarea
            ref={editor}
            value={text}
            rows={2}
            readOnly={busy}
            aria-label={t('留言内容', 'Message')}
            placeholder={
              active
                ? t('补充信息，或调整讨论方向…', 'Add context or redirect the discussion…')
                : t('写下留言，或在下方选择 @ 成员…', 'Write a note or choose a member below to @mention…')
            }
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void post()
              }
            }}
          />
          <div className="board-send">
            <select
              value={to}
              aria-label={t('收件人', 'Recipient')}
              disabled={busy}
              onChange={(e) => setTo(e.target.value)}
            >
              {!restricted && <option value="*">{t('公开 · 所有成员', 'Public · Everyone')}</option>}
              {missing && (
                <option disabled value={to}>
                  @{nameOf(to)}
                </option>
              )}
              {allowed.map((key) => (
                <option key={key} value={key}>
                  @{nameOf(key)}
                  {!online.has(key) && t('（离线）', ' (offline)')}
                </option>
              ))}
            </select>
            {draft.trim() && (
              <button
                className="text board-insert"
                disabled={busy || over}
                onClick={() => {
                  setText(text ? text + '\n\n' + draft : draft)
                  editor.current?.focus()
                }}
              >
                <ClipboardPaste />
                {t('插入任务草稿', 'Insert task draft')}
              </button>
            )}
            <button className="primary board-post" disabled={!valid || busy} onClick={post}>
              <ArrowUp />
              {t('发布留言', 'Post')}
            </button>
          </div>
          <small className={missing || deleted || over || full ? 'error' : ''}>
            {full
              ? t(
                  '留言板已满。请停止讨论并删除部分留言。',
                  'Board full. Stop the discussion and remove some messages.',
                )
              : over
                ? text.length + ' / 4000 · ' + t('请缩短留言。', 'Shorten the message.')
                : deleted
                  ? t('原留言已删除，请取消回复。', 'The original was deleted. Cancel this reply.')
                  : missing
                    ? t(
                        '成员已移除，请重新选择收件人。',
                        'This member was removed. Choose another recipient.',
                      )
                    : to === '*' && /^\s*[@＠]/.test(text)
                      ? t(
                          '正文中的 @ 不改变公开范围。请从菜单中选择收件人。',
                          'This post is public. Choose a recipient from the menu to direct it.',
                        )
                      : to === '*'
                        ? t(
                            '之后加入的模型也可读取公开留言。',
                            'Future members can also read public messages.',
                          )
                        : !online.has(to)
                          ? t(
                              '成员离线，留言将保留为未读。',
                              'The recipient is offline. Your message will stay unread.',
                            )
                          : t('仅你和收件人可见。', 'Only you and the recipient can see this message.')}
          </small>
        </div>
      </div>
      {dialog && (
        <BoardDialog
          dialog={dialog}
          board={board}
          choices={choices}
          locked={locked}
          close={() => setDialog(undefined)}
          error={error}
          change={change}
        />
      )}
    </div>
  )
}
