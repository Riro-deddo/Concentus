import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  BookMarked,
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
import { Logo, Modal } from './ui'
import { useBoardFeed } from './boardFeed'
import { setHasBoardDraft } from './boardDraftState'
import { BoardReview } from './BoardReview'
import { BoardDialog, type BoardDialogState } from './BoardDialog'
import {
  memberKey,
  nameOf,
  providerOf,
  unreadMessages,
  useBoard,
  useConnections,
  type BoardState,
  type Member,
  type Message,
} from './boardState'
import './board.css'

export type BoardTools = {
  board: BoardState
  room: number
  locked: boolean
  insert: (text: string) => void
}
type Props = {
  folder: { id: string; projectKey: string }
  choices: Member[]
  disabled: boolean
  onUse: (text: string) => void
  onDecision?: (text: string) => void
  task?: {
    suggested: Member[]
    quoteUnavailable?: string
    demo?: boolean
    tools: (options: BoardTools) => React.ReactNode
  }
  draft: string
  onBusy: (busy: boolean) => void
}
const maxLength = 4000
type Address = { to: string; reply?: Pick<Message, 'from' | 'to' | 'id' | 'at'> }
type Draft = Address & { text: string; receipt?: { requestId: string; revision: number } }
// Unsent board messages belong to this tab only, including the recipient and
// reply identity. Never fall back to a public post if a member disappears.
const drafts = new Map<string, Draft>()
const quote = (m: Message) => nameOf(m.from) + ' · ' + m.text.slice(0, 160)

function RunInfo({ run, totals }: { run: NonNullable<BoardState['run']>; totals?: BoardState['totals'] }) {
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
      <b>{t('本批', 'This batch')}</b>
      <small>
        {label} · {run.calls} / {run.limit} {t('次调用', run.limit === 1 ? 'call' : 'calls')}
      </small>
      {run.spent > 0 && <small>{t('已回报费用 $', 'Reported cost $') + run.spent}</small>}
      {run.reserved > 0 && <small>{t('尚未结算，预留 $', 'Unsettled · reserved $') + run.reserved}</small>}
      {run.usd != null && <small>{t('费用上限 $', 'Spending limit $') + run.usd}</small>}
      {!!run.unknown && <small>{run.unknown + t(' 次费用未知', ' with unknown cost')}</small>}
      {!!run.silent && (
        <small>
          {run.silent + t(' 次已读未发言，计入调用次数', ' read without a reply, counted toward the limit')}
        </small>
      )}
      {run.reason && <small className={run.status === 'error' ? 'error' : ''}>{run.reason}</small>}
      {totals && (
        <div className="board-totals">
          <b>
            {t('本板累计', 'Board total')} · {totals.batches}{' '}
            {t('批', totals.batches === 1 ? 'batch' : 'batches')}
          </b>
          <small>
            {totals.calls} {t('次调用', totals.calls === 1 ? 'call' : 'calls')}
            {' · '}
            {totals.silent} {t('次静默', 'silent')}
          </small>
          <small>{t('已回报费用 $', 'Reported cost $') + totals.spent}</small>
          {!!totals.unknown && <small>{totals.unknown + t(' 次费用未知', ' with unknown cost')}</small>}
          {!!totals.reserved && (
            <small>{t('尚未结算，预留 $', 'Unsettled · reserved $') + totals.reserved}</small>
          )}
          {totals.partial && (
            <small>
              {t('仅含旧版最后一批及后续批次。', 'Includes only the last legacy batch and newer batches.')}
            </small>
          )}
        </div>
      )}
    </div>
  )
}

// Keep the editor and consent dialogs scoped to one open project.
export function Board(props: Props) {
  return <ProjectBoard key={props.folder.id} {...props} />
}

function ProjectBoard({ folder, choices, disabled, onUse, onDecision, draft, onBusy, task }: Props) {
  const empty: Draft = { text: '', to: task ? 'local' : '*' }
  const session = useBoard(folder.id, onBusy)
  const {
    board,
    active,
    current,
    currentMessage,
    mine,
    waiting,
    pending,
    connectionStamp,
    error,
    read,
    change,
    dismiss,
  } = session
  const online = useConnections(choices, session)
  const [dialog, setDialog] = useState<BoardDialogState>()
  const [review, setReview] = useState(false)
  const [proposed, setProposed] = useState<Address>()
  const [{ to, text, reply, receipt }, setDraft] = useState<Draft>(
    () => drafts.get(folder.projectKey) ?? empty,
  )
  const {
    feed,
    query,
    setQuery,
    filter,
    setFilter,
    pinned,
    setPinned,
    filtered,
    track,
    newPosts,
    showLatest,
    showMessage,
    resetFilters,
  } = useBoardFeed(board?.messages.at(-1)?.id)
  const editor = useRef<HTMLTextAreaElement>(null)
  const lang = locale()
  const time = useMemo(
    () => new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }),
    [lang],
  )
  function remember(next: Draft) {
    if (next.text) drafts.set(folder.projectKey, next)
    else drafts.delete(folder.projectKey)
    setHasBoardDraft(drafts.size > 0)
    setDraft(next)
  }
  // Keep the ID across navigation and retries, never across edited messages.
  // A receipt may be observed on a poll even if the original response was lost.
  useLayoutEffect(() => {
    if (receipt && board?.messages.some((m) => m.requestId === receipt.requestId)) {
      remember(empty)
      setProposed(undefined)
      dismiss()
    }
  }, [receipt, board])
  useLayoutEffect(() => {
    if (board && !board.messages.length && !board.members.length && !text) {
      resetFilters()
      remember(empty)
    }
  }, [board, text])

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
  // An ordinary task in progress may still have local annotations. A
  // separate grant is required to call anyone on its board afterwards.
  const busy = (!task && disabled) || !!pending
  const editingLocked = busy || !!active
  const locked = editingLocked || disabled
  const keys = members.map(memberKey)
  const counts = new Map(keys.map((key) => [key, unreadMessages(board, key).length]))
  const unreadAny = [...counts.values()].some(Boolean)
  const all = new Map(messages.map((m) => [m.id, m]))
  const pins = messages.filter((m) => m.pinned).length
  const needle = query
    .trim()
    .toLowerCase()
    .replace(/^[@＠]/, '')
  const participants = new Set([...keys, ...messages.flatMap((m) => [m.from, m.to])])
  participants.delete('*')
  const visible = messages.filter(
    (m) =>
      (!pinned || m.pinned) &&
      (!filter || m.from === filter || m.to === filter) &&
      (!needle || [m.text, nameOf(m.from), nameOf(m.to)].some((s) => s.toLowerCase().includes(needle))),
  )
  const restricted = !!reply && reply.to !== '*'
  const allowed = restricted ? keys.filter((key) => key === reply.from || key === reply.to) : [...keys]
  if (task && (!restricted || reply?.to === 'local')) allowed.unshift('local')
  const missing = to !== '*' && !allowed.includes(to)
  const parent = reply && all.get(reply.id)
  const deleted = !!reply && (parent?.at !== reply.at || parent.from !== reply.from || parent.to !== reply.to)
  const full = messages.length >= (active ? 499 : 500)
  const over = text.length > maxLength
  const valid = !!text.trim() && !over && !missing && !deleted && !full
  const show = (kind: BoardDialogState['kind'], message?: number) => {
    dismiss()
    setDialog({ kind, revision, message, connectionStamp })
  }
  function accept(next: Address) {
    remember({ ...next, text })
    setProposed(undefined)
    editor.current?.focus()
  }
  function address(key: string, parent?: Draft['reply']) {
    if (to === key && reply?.id === parent?.id && !deleted) return editor.current?.focus()
    const next = {
      to: key,
      reply: parent && { id: parent.id, from: parent.from, to: parent.to, at: parent.at },
    }
    if (text.trim() && to !== '*' && key !== to) setProposed(next)
    else accept(next)
  }
  function insert(value: string) {
    remember({ to, reply, text: text ? text + '\n\n' + value : value })
    editor.current?.focus()
  }
  async function post() {
    if (!valid || busy) return
    const attempt = receipt ?? { requestId: crypto.randomUUID(), revision }
    // Navigate on the user's action. A delayed receipt or a reconciliation
    // poll must not reset a newer search, filter or reading position.
    showLatest()
    remember({ text, to, reply, receipt: attempt })
    if (
      await change({ action: 'post', ...attempt, text: text.trim(), to, replyTo: reply?.id }, () =>
        remember({ text, to, reply }),
      )
    ) {
      remember(empty)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) editor.current?.focus({ preventScroll: true })
      })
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
      {task?.tools({ board, room: maxLength - (text ? text.length + 2 : 0), locked, insert })}
      <div className="board-rail">
        <div className="line">
          <h3>
            {task ? t('讨论成员', 'Discussion members') : t('项目成员', 'Members')} · {members.length}
          </h3>
          <button
            className="text board-manage"
            aria-haspopup="dialog"
            disabled={editingLocked}
            onClick={() => show('members')}
          >
            <Users />
            {manage}
          </button>
        </div>
        <div className="board-members">
          {!!task &&
            members.length > 0 &&
            (members.length !== task.suggested.length ||
              members.some((m) => !task.suggested.some((s) => memberKey(s) === memberKey(m)))) && (
              <small>
                {t(
                  '讨论成员与当前任务的可用模型不同。开始讨论前请核对成员和留言范围。',
                  'The board and task have different participants. Check members and message visibility before starting.',
                )}
              </small>
            )}
          {!members.length && (
            <small>
              {task
                ? t(
                    '可先写私人笔记，也可添加已连接的模型参与讨论。',
                    'Write a private note or invite connected models to discuss it.',
                  )
                : t(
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
                        ? t('上次检查可用', 'Available at last check')
                        : t('上次检查离线', 'Offline at last check')}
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
                  ? nameOf(current) + t(' 正在回复', ' is replying')
                  : waiting === 'offline'
                    ? t('等待成员重新上线', 'Waiting for members to reconnect')
                    : waiting === 'busy'
                      ? t('等待其他任务完成', 'Waiting for other tasks')
                      : waiting === 'scanning'
                        ? t('正在检查连接…', 'Checking connections…')
                        : t('等待可处理的留言', 'Waiting for messages')}
                {currentMessage && all.has(currentMessage) && (
                  <button className="text board-current" onClick={() => showMessage(currentMessage)}>
                    {t('定位留言 #', 'Show message #') + currentMessage}
                  </button>
                )}
                {!mine && <small>{t('由另一窗口启动', 'Started in another window')}</small>}
              </div>
              <button
                className="outline danger board-stop"
                disabled={pending === 'stop'}
                onClick={() => void change({ action: 'stop' })}
              >
                {pending === 'stop' ? <i className="spinner" /> : <Square />}
                {pending === 'stop' ? t('正在停止…', 'Stopping…') : t('停止讨论', 'Stop discussion')}
              </button>
            </>
          ) : (
            <>
              <button
                className="outline board-once"
                disabled={locked || task?.demo || !unreadAny || full}
                aria-haspopup="dialog"
                onClick={() => show('once')}
              >
                <MessageCircleReply />
                {t('回复一次', 'Reply once')}
              </button>
              <button
                className="outline board-auto"
                disabled={locked || task?.demo || !members.length || full}
                aria-haspopup="dialog"
                onClick={() => show('auto')}
              >
                <Play />
                {t('自动讨论', 'Auto discussion')}
              </button>
            </>
          )}
          {run && <RunInfo run={run} totals={board.totals} />}
        </div>
        <small>
          {active
            ? (run?.once
                ? t('仅处理确认前已有的未读留言。', 'Only messages unread at confirmation are eligible. ')
                : t('新留言会参与本次讨论。', 'New messages join this discussion. ')) +
              (mine ? t('离开留言板将停止本次讨论。', 'Leaving the board stops this discussion.') : '')
            : t(
                '留言保存在本机。只有确认启动后才会调用模型，离线成员的未读留言会保留。',
                'Messages stay on this device until you start model replies. Offline members keep their unread messages.',
              )}
        </small>
      </div>
      <div className="board-main">
        {disabled && (
          <small role="status">
            {task
              ? t(
                  '现在可记下补充要求，不会改变已发出的请求。任务结束后可引用或另行发起讨论。',
                  'Add notes now. Sent requests stay unchanged. Quote notes or start a separate discussion afterwards.',
                )
              : t(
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
            className="text board-review-open"
            aria-haspopup="dialog"
            disabled={locked || !messages.length}
            onClick={() => setReview(true)}
          >
            {t('复查留言', 'Review messages')}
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
          aria-label={task ? t('任务留言', 'Task messages') : t('项目留言', 'Project messages')}
          onScroll={track}
        >
          {!visible.length && (
            <div className="board-empty">
              <MessagesSquare />
              {!messages.length ? (
                <>
                  <strong>
                    {task
                      ? t('记录第一条任务留言', 'Write a task note')
                      : t('记录项目的第一条留言', 'Leave the first project note')}
                  </strong>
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
            const tooLong = !task && (draft ? draft.length + 2 : 0) + m.text.length > 12000
            return (
              <article className="board-message" key={m.id} data-message={m.id} tabIndex={-1}>
                <div className="board-avatar">{provider ? <Logo id={provider} /> : <CircleUserRound />}</div>
                <div>
                  <div className="board-byline">
                    <strong>{nameOf(m.from)}</strong>
                    <span>
                      {m.to === '*' ? t('公开', 'Public') : (m.to === 'local' ? '' : '@') + nameOf(m.to)}
                    </span>
                    {m.to !== '*' && m.to !== 'user' && m.to !== 'local' && (
                      <small>
                        {(board.read[m.to] ?? 0) >= m.id ? t('已读', 'Read') : t('未读', 'Unread')}
                      </small>
                    )}
                    {m.pinned && <Pin aria-label={t('已置顶', 'Pinned')} />}
                    <time>{time.format(m.at)}</time>
                    <small>#{m.id}</small>
                  </div>
                  {m.replyTo != null &&
                    (parent ? (
                      <button
                        className="board-quote"
                        title={t('定位原留言', 'Show original message')}
                        onClick={() => showMessage(parent.id)}
                      >
                        {quote(parent)}
                      </button>
                    ) : (
                      <div className="board-quote">{t('原留言已删除', 'Original message deleted')}</div>
                    ))}
                  <div className="board-body">{m.text}</div>
                  <div className="board-actions">
                    <button className="board-reply" disabled={busy} onClick={() => address(recipient, m)}>
                      <Reply />
                      {t('回复', 'Reply')}
                    </button>
                    <button
                      className="board-use"
                      title={tooLong ? taskLimit : task?.quoteUnavailable}
                      disabled={locked || tooLong || !!task?.quoteUnavailable}
                      onClick={() => onUse(m.text)}
                    >
                      <ArrowUpRight />
                      {task ? t('引用', 'Quote') : t('加入任务', 'Add to task')}
                    </button>
                    {onDecision && (
                      <button className="board-decision" disabled={locked} onClick={() => onDecision(m.text)}>
                        <BookMarked />
                        {t('转为项目记忆草稿', 'Draft project memory')}
                      </button>
                    )}
                    {filtered && (
                      <button
                        className="icon board-context"
                        title={contextLabel}
                        aria-label={contextLabel}
                        onClick={() => showMessage(m.id)}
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
        {newPosts && (
          <button className="text board-latest" onClick={showLatest}>
            <ArrowDown />
            {t('有新留言，跳到最新', 'New messages · Jump to latest')}
          </button>
        )}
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
                onClick={() => accept({ to: text ? to : empty.to })}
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
            onChange={(e) => remember({ to, reply, text: e.target.value })}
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
              onChange={(e) => address(e.target.value, reply)}
            >
              {!restricted && <option value="*">{t('公开 · 所有成员', 'Public · Everyone')}</option>}
              {missing && (
                <option disabled value={to}>
                  @{nameOf(to)}
                </option>
              )}
              {allowed.map((key) => (
                <option key={key} value={key}>
                  {key === 'local' ? nameOf(key) : '@' + nameOf(key)}
                  {key !== 'local' && !online.has(key) && t('（离线）', ' (offline)')}
                </option>
              ))}
            </select>
            {draft.trim() && (
              <button className="text board-insert" disabled={busy || over} onClick={() => insert(draft)}>
                <ClipboardPaste />
                {t('插入任务草稿', 'Insert task draft')}
              </button>
            )}
            <button className="primary board-post" disabled={!valid || busy} onClick={post}>
              {pending === 'post' ? <i className="spinner" /> : <ArrowUp />}
              {pending === 'post'
                ? t('发布中…', 'Posting…')
                : receipt
                  ? t('重试发布', 'Retry post')
                  : to === 'local'
                    ? t('保存笔记', 'Save note')
                    : t('发布留言', 'Post')}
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
                    : to === 'local'
                      ? t('仅自己可见，置顶也不会发送给模型。', 'Private to you, even when pinned.')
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
                                '上次检查时成员离线。获批后可在重连时读取。',
                                'Offline at the last check. An approved discussion can deliver this on reconnection.',
                              )
                            : t('仅你和收件人可见。', 'Only you and the recipient can see this message.')}
          </small>
        </div>
      </div>
      {proposed && (
        <Modal title={t('更改草稿收件人？', 'Change draft recipient?')} close={() => setProposed(undefined)}>
          <div className="board-dialog">
            <p>
              {t('当前草稿原定发送给 ', 'This draft was addressed to ') +
                nameOf(to) +
                (proposed.to === '*'
                  ? t(
                      '。改为公开后，当前和未来的成员都可以读取。',
                      '. Making it public lets current and future members read it.',
                    )
                  : t('。是否改发给 ', '. Change recipient to ') + nameOf(proposed.to) + t('？', '?'))}
            </p>
            <div className="actions">
              <button className="outline" onClick={() => setProposed(undefined)}>
                {t('取消', 'Cancel')}
              </button>
              <button
                className="primary board-change-recipient"
                disabled={
                  busy || (proposed.to !== '*' && proposed.to !== 'local' && !keys.includes(proposed.to))
                }
                onClick={() => accept(proposed)}
              >
                {proposed.to === '*' ? t('改为公开', 'Make public') : t('更改收件人', 'Change recipient')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {review && (
        <BoardReview
          messages={messages}
          hidden={session.hidden}
          locked={locked}
          close={() => setReview(false)}
          remove={(message) => {
            setReview(false)
            setDialog({ kind: 'delete', revision, message, reviewed: true })
          }}
        />
      )}
      {dialog && (
        <BoardDialog
          suggested={task?.suggested}
          dialog={dialog}
          hidden={session.hidden}
          identity={session.identity}
          board={board}
          choices={choices}
          online={online}
          connectionStamp={connectionStamp}
          locked={dialog.kind === 'members' ? editingLocked : locked}
          close={() => {
            session.cancelStart()
            setDialog(undefined)
          }}
          error={error}
          change={change}
        />
      )}
    </div>
  )
}
