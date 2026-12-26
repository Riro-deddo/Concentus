import { memo, useState } from 'react'
import { context, turn, queuedRisks } from '../shared/board-turn.mjs'
import { PrivacyPreview } from './PrivacyPreview'
import { Search } from 'lucide-react'
import { type BoardState, type Member, type useBoard, memberKey, nameOf, unreadMessages } from './boardState'
import { t } from './i18n'
import { Logo, Modal } from './ui'

export type BoardDialogState = {
  kind: 'members' | 'once' | 'auto' | 'delete' | 'clear'
  revision: number
  message?: number
  reviewed?: boolean
  connectionStamp?: string
}
type Props = {
  dialog: BoardDialogState
  board: BoardState
  hidden?: string
  identity?: string
  suggested?: Member[]
  choices: Member[]
  online: Set<string>
  connectionStamp?: string
  locked: boolean
  error: string
  close: () => void
  change: ReturnType<typeof useBoard>['change']
}

const memberLimit = 100

const BoardPreview = memo(function BoardPreview({
  board,
  once,
  hidden,
  identity,
  onChecked,
}: {
  board: BoardState
  once: boolean
  hidden?: string
  identity?: string
  onChecked: (ok: boolean) => void
}) {
  const ids = new Set(board.members.map(memberKey))
  const risks = queuedRisks(
    board,
    once,
    new Set(hidden?.split(',').map(Number)),
    new Set(identity?.split(',').map(Number)),
  )
  const providers: string[] = []
  const fields = board.members.flatMap((member, i) => {
    const id = memberKey(member)
    const trigger = unreadMessages(board, id)[0]
    if (trigger || !once) providers.push(member.provider)
    if (!trigger) return []
    const { prompt } = turn(id, ids, context(board, { id, trigger }), board.read[id] ?? 0, t)
    const marked = risks.get(id)
    const label = t('成员 ', 'Member ') + (i + 1)
    return [
      ...(marked
        ? [
            {
              label:
                label + t(' · 待发内容涉及留言 #', ' · Queue includes #') + [...marked.keys()].join(', #'),
              provider: member.provider,
              text: '',
              risks: [...new Set([...marked.values()].flat())],
            },
          ]
        : []),
      {
        label: label + t(' · 留言 #', ' · Message #') + trigger.id,
        text: prompt,
        provider: member.provider,
      },
    ]
  })
  return (
    <PrivacyPreview
      onChecked={onChecked}
      providers={providers}
      fields={fields}
      note={
        once
          ? t('下方按成员显示下一条待处理的留言。', 'Shows each member’s next unread prompt.')
          : t(
              '已按成员检查当前待发队列及引用，以下展示各自下一条。新增风险或敏感内容接收范围扩大时会暂停，需重新确认。',
              'Reviewed the pending queue and quotes for each member. The next prompt is shown below. New risks or a wider audience for flagged text pause delivery for your approval.',
            )
      }
    />
  )
})

export function BoardDialog({
  dialog,
  board,
  hidden,
  identity,
  suggested,
  choices,
  online,
  connectionStamp,
  locked,
  error,
  close,
  change,
}: Props) {
  const { kind, message } = dialog
  const stale = dialog.revision !== board.revision
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState(() =>
    board.members.length || !suggested ? board.members : suggested.slice(0, memberLimit),
  )
  const [calls, setCalls] = useState(kind === 'once' ? '1' : '6')
  const [usd, setUsd] = useState('')
  const selected = new Set(members.map(memberKey))
  const available = [
    ...board.members,
    ...choices.filter((m) => !board.members.some((saved) => memberKey(saved) === memberKey(m))),
  ].filter((m) => nameOf(memberKey(m)).toLowerCase().includes(query.trim().toLowerCase()))
  const [checked, setChecked] = useState(false)
  const starting = kind === 'once' || kind === 'auto'
  const changed = starting && dialog.connectionStamp !== connectionStamp
  const priced = board.members.every((m) => m.provider === 'openrouter')
  const validUSD = !usd || (/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(usd) && +usd > 0 && +usd <= 1000)
  const validCalls = /^\d+$/.test(calls) && +calls >= 1 && +calls <= 100
  const title = {
    members: t('选择留言板成员', 'Choose board members'),
    once: t('回复一次', 'Reply once'),
    auto: t('自动讨论', 'Auto discussion'),
    delete: t('删除留言', 'Delete message'),
    clear: t('清空留言板', 'Clear board'),
  }[kind]

  async function submit() {
    if (locked || stale || changed || (starting && !checked)) return
    const saved = await change(
      kind === 'members'
        ? { action: 'members', members }
        : kind === 'clear'
          ? { action: 'clear' }
          : kind === 'delete'
            ? { action: 'delete', message: message! }
            : {
                action: 'start',
                reviewedQueue: true,
                identity,
                calls: +calls,
                once: kind === 'once' ? true : undefined,
                usd: priced && usd ? +usd : undefined,
                connectionStamp: dialog.connectionStamp,
              },
    )
    if (saved) close()
  }

  return (
    <Modal title={title} close={close}>
      <div className="board-dialog">
        {kind === 'members' ? (
          <>
            {suggested && (
              <small>
                {t(
                  '优先勾选本任务可用的参与模型。保存后仍需单独授权调用，新增成员可以读取既有公开留言。',
                  'Available participants are suggested for an empty board. New members can read earlier public messages. Model calls require separate approval.',
                )}
              </small>
            )}
            <label className="ws-search">
              <Search />
              <input
                type="search"
                value={query}
                aria-label={t('搜索模型', 'Search models')}
                placeholder={t('搜索模型或服务商', 'Search models or providers')}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="ws-options">
              {available.map((m) => {
                const key = memberKey(m)
                const checked = selected.has(key)
                return (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked || stale || (!checked && members.length >= memberLimit)}
                      onChange={() =>
                        setMembers(
                          checked ? members.filter((item) => memberKey(item) !== key) : [...members, m],
                        )
                      }
                    />
                    <Logo id={m.provider} />
                    <span>
                      {nameOf(key)}
                      {!online.has(key) && t('（离线）', ' (offline)')}
                    </span>
                  </label>
                )
              })}
              {!available.length && <small>{t('没有匹配的模型', 'No matching models')}</small>}
            </div>
            <small>
              {t(
                '仅列出已验证模型和已有成员。新模型请先在「新建任务」中成功调用一次。移除成员会保留历史留言。',
                'Only verified models and existing members appear here. Run new models successfully in New task first. Removing a member keeps their messages.',
              )}
            </small>
          </>
        ) : starting ? (
          <>
            <p>
              {kind === 'once'
                ? t(
                    '仅处理确认前已有的未读留言，最多调用一次。按成员顺序选择首位可用成员，读取其最早一条未读。若都离线，将等待重连。',
                    'One call for existing unread messages only. The first available member in order reads their oldest unread message. If all are offline, this waits for reconnection.',
                  )
                : t(
                    '成员轮流读取各自最早的未读留言，可互相回复。包括其他窗口的新留言，以及离线成员重连后的未读留言。',
                    'Members take turns reading their oldest unread message. They can reply to each other, handle new posts from any window and catch up when reconnected.',
                  )}
            </p>
            <div className="board-audience">
              {board.members.map((m) => {
                const key = memberKey(m)
                const unread = unreadMessages(board, key)
                if (kind === 'once' && !unread.length) return null
                return (
                  <div key={key}>
                    <Logo id={m.provider} />
                    <span>
                      {nameOf(key)}
                      {!online.has(key) && t('（上次检查离线）', ' (offline at last check)')}
                      {!!unread.length && (
                        <small>
                          {unread.length + t(' 条未读，下一条 #', ' unread · next #') + unread[0].id}
                        </small>
                      )}
                    </span>
                  </div>
                )
              })}
            </div>
            <p>
              {t(
                '调用可能收费，未发言也计次。模型可收到公开历史、可见置顶和相关定向对话。后续成员也能读公开留言。不会自动发送项目文件。请核对当前连接及默认模型。',
                'Calls can cost money, even without a reply. Models see public history, visible pins and relevant directed exchanges. Future members can read public posts. No project files are attached. Check connections and default models.',
              )}
            </p>
            {!stale && !changed && (
              <BoardPreview
                board={board}
                once={kind === 'once'}
                hidden={hidden}
                identity={identity}
                onChecked={setChecked}
              />
            )}
            {kind === 'auto' && (
              <label>
                {t('最多调用次数（1–100）', 'Maximum calls (1–100)')}
                <input
                  className="board-limit"
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={calls}
                  aria-invalid={!validCalls}
                  onChange={(e) => setCalls(e.target.value)}
                />
              </label>
            )}
            {priced && (
              <label>
                {t('美元上限（可选，最多 1000）', 'USD cap (optional, up to 1,000)')}
                <input
                  className="board-usd"
                  type="text"
                  inputMode="decimal"
                  placeholder={t('不限', 'No limit')}
                  value={usd}
                  aria-invalid={!validUSD}
                  onChange={(e) => setUsd(e.target.value)}
                />
              </label>
            )}
            <small>
              {!priced
                ? t(
                    '仅全员使用 OpenRouter 时可设美元上限。',
                    'USD caps require every member to use OpenRouter. ',
                  )
                : !validUSD
                  ? t(
                      '请填写 0.000001 至 1000，最多 6 位小数。',
                      'Enter 0.000001 to 1,000 with up to 6 decimal places. ',
                    )
                  : usd && t('每次最多输出 1024 个 Token。', 'Up to 1,024 output tokens per call. ')}
              {t(
                '达到调用上限、离开留言板或 30 分钟后即停止。也可随时手动停止。',
                'Stops at the call limit, when you leave the board or after 30 minutes. You can stop at any time.',
              )}
            </small>
          </>
        ) : kind === 'delete' ? (
          <>
            <p>{t('删除这条留言？此操作无法撤销。', 'Delete this message? This cannot be undone.')}</p>
            <pre className="board-excerpt">
              {dialog.reviewed ? '#' + message : board.messages.find((m) => m.id === message)?.text}
            </pre>
          </>
        ) : (
          <p>
            {suggested
              ? t(
                  '清空本任务的留言、笔记、置顶、成员、讨论记录和累计用量？不会删除任务结果。此操作无法撤销。',
                  'Clear all task messages, notes, pins, members, discussion history and usage totals? Task results are kept. This cannot be undone.',
                )
              : t(
                  '清空此项目的全部留言、置顶、成员、讨论记录和累计用量？此操作无法撤销。',
                  'Clear all messages, pins, members, discussion history and usage totals for this project? This cannot be undone.',
                )}
          </p>
        )}
        {(changed || stale || error) && (
          <small className="error" role="alert">
            {changed
              ? t('模型连接已更改，请关闭后重新核对。', 'Connections changed. Close and review them again.')
              : stale
                ? t('留言板已更新，请关闭后重新查看。', 'The board changed. Close and review it again.')
                : error}
          </small>
        )}
        <div className="actions">
          {kind === 'members' && (
            <small className="left">
              {members.length} / {memberLimit}
            </small>
          )}
          <button className="outline" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button
            className={
              starting
                ? 'primary board-start'
                : kind === 'members'
                  ? 'primary board-save-members'
                  : 'outline danger board-confirm-' + kind
            }
            disabled={locked || changed || stale || (starting && (!checked || !validCalls || !validUSD))}
            onClick={submit}
          >
            {kind === 'members'
              ? t('保存成员', 'Save members')
              : starting
                ? t('确认启动', 'Confirm start')
                : kind === 'delete'
                  ? t('确认删除', 'Confirm delete')
                  : t('确认清空', 'Confirm clear')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
