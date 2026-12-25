import { useState } from 'react'
import { Search } from 'lucide-react'
import { type BoardState, type Member, type useBoard, memberKey, nameOf } from './boardState'
import { t } from './i18n'
import { Logo, Modal } from './ui'

export type BoardDialogState = {
  kind: 'members' | 'once' | 'auto' | 'delete' | 'clear'
  revision: number
  message?: number
}
type Props = {
  dialog: BoardDialogState
  board: BoardState
  choices: Member[]
  locked: boolean
  error: string
  close: () => void
  change: ReturnType<typeof useBoard>['change']
}

const memberLimit = 100

export function BoardDialog({ dialog, board, choices, locked, error, close, change }: Props) {
  const { kind, message } = dialog
  const stale = dialog.revision !== board.revision
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState(board.members)
  const [calls, setCalls] = useState(kind === 'once' ? '1' : '6')
  const [usd, setUsd] = useState('')
  const selected = new Set(members.map(memberKey))
  const online = new Set(choices.map(memberKey))
  const available = [
    ...board.members,
    ...choices.filter((m) => !board.members.some((saved) => memberKey(saved) === memberKey(m))),
  ].filter((m) => nameOf(memberKey(m)).toLowerCase().includes(query.trim().toLowerCase()))
  const starting = kind === 'once' || kind === 'auto'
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
    if (locked || stale) return
    const saved = await change(
      kind === 'members'
        ? { action: 'members', members }
        : kind === 'clear'
          ? { action: 'clear' }
          : kind === 'delete'
            ? { action: 'delete', message: message! }
            : { action: 'start', calls: +calls, usd: priced && usd ? +usd : undefined },
    )
    if (saved) close()
  }

  return (
    <Modal title={title} close={close}>
      <div className="board-dialog">
        {kind === 'members' ? (
          <>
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
                ? t('让一位有未读留言的成员回复一次。', 'Ask one member with unread messages to reply once.')
                : t(
                    '允许模型互相回复，也会处理新留言和重新上线成员的未读留言。',
                    'Allow models to reply to each other, respond to new posts and catch up when back online.',
                  )}
            </p>
            <div className="board-audience">
              {board.members.map((m) => (
                <div key={memberKey(m)}>
                  <Logo id={m.provider} />
                  {nameOf(memberKey(m))}
                  {!online.has(memberKey(m)) && t('（离线）', ' (offline)')}
                </div>
              ))}
            </div>
            <p>
              {t(
                '调用可能产生费用。模型可收到相关的公开历史、置顶留言和相应的定向对话。之后加入的模型也能读取公开历史。不会发送项目文件。',
                'Calls may cost money. Models receive relevant public history, pins and directed exchanges they participate in. Future members can also read public history. Project files stay out of the discussion.',
              )}
            </p>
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
            <pre className="board-excerpt">{board.messages.find((m) => m.id === message)?.text}</pre>
          </>
        ) : (
          <p>
            {t(
              '清空此项目的全部留言、置顶、成员和讨论记录？此操作无法撤销。',
              'Clear all messages, pins, members and discussion history for this project? This cannot be undone.',
            )}
          </p>
        )}
        {(stale || error) && (
          <small className="error" role="alert">
            {stale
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
            disabled={locked || stale || (starting && (!validCalls || !validUSD))}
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
