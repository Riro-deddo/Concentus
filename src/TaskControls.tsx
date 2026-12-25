import { routingContext } from './modelProfiles'
import { autoDescription, autoPlan, pickLead } from '../shared/auto-plan.mjs'
import { locale, t, systemText } from './i18n'
import { useId, useState } from 'react'
import { maxCalls, validateBudget } from '../shared/budget.mjs'
import { discussionChoice } from '../shared/combo-selection.mjs'
import { ArrowDown, ArrowUp, Check, ChevronDown, Search, Settings2 } from 'lucide-react'
import {
  defaultRounds,
  display,
  modelName,
  sources,
  routeAvailable,
  isWeb,
  type Slot,
  type Client,
} from './data'
import { currentMode, executionModes } from './ModeSelect'
import { ModelLogo } from './ModelLogo'
import { Modal } from './ui'
import { policyLabels } from './catalog'
import type { Draft } from './Composer'

type Patch = (change: Partial<Draft>) => void
function Role({
  steps,
  current,
  review = false,
  automatic = false,
  blind = false,
  patch,
}: {
  steps: Slot[]
  current?: Slot
  review?: boolean
  automatic?: boolean
  blind?: boolean
  patch: Patch
}) {
  const followLead = t('跟随主模型', 'Use lead')
  const name = review ? t('检验模型', 'Reviewer') : t('主模型', 'Lead model')
  return (
    <label className="role-switch">
      {review ? t('检验', 'Reviewer') : t('主模型', 'Lead')}
      <span
        title={
          current
            ? display(current)
            : t('主模型负责检验与汇总', 'The lead model reviews and combines the results')
        }
      >
        {current && <ModelLogo model={current} />}
        <b>
          {automatic && t('自动 · ', 'Auto · ')}
          {current ? modelName(current) : followLead}
        </b>
        <ChevronDown className="down" />
        <select
          value={automatic ? '' : (current?.id ?? '')}
          aria-label={name}
          onChange={(e) =>
            patch(review ? { reviewer: e.target.value || undefined } : { lead: e.target.value || undefined })
          }
        >
          {(review || !blind) && (
            <option value="">{review ? followLead : t('自动选主模型', 'Choose lead automatically')}</option>
          )}
          {steps.map((s, i) => (
            <option key={s.id} value={s.id}>
              {i + 1}. {modelName(s)} · {sources[s.provider].name}
            </option>
          ))}
        </select>
      </span>
    </label>
  )
}

export function roundCount(n: number, showLabel = false) {
  return t((showLabel ? '讨论 ' : '') + n + ' 轮', n === 1 ? '1 round' : n + ' rounds')
}

export function blindHint() {
  return t(
    '模型先独立作答，再评审其他模型的匿名答案，最后由检验模型汇总。',
    'Models answer independently and review each other’s anonymous drafts. The reviewer delivers the final answer.',
  )
}

export function DiscussionSelect({
  rounds = defaultRounds,
  live = true,
  blind,
  change,
}: {
  rounds?: number
  live?: boolean
  blind?: boolean
  change: (value: ReturnType<typeof discussionChoice>) => void
}) {
  return (
    <select
      aria-label={t('讨论方式', 'Discussion mode')}
      value={blind ? 'blind' : live && rounds ? 'live-' + rounds : String(rounds)}
      onChange={({ target }) => change(discussionChoice(target.value))}
    >
      <optgroup label={t('实时讨论 · 每人最多回应', 'Live discussion · max replies per model')}>
        {[1, 2, 3].map((n) => (
          <option key={n} value={'live-' + n}>
            {t(`实时 ${n} 次`, `Live · ${n}`)}
          </option>
        ))}
      </optgroup>
      <optgroup label={t('等齐后再讨论', 'Wait for everyone each round')}>
        {[1, 2, 3].map((n) => (
          <option key={n} value={n}>
            {roundCount(n, true)}
          </option>
        ))}
      </optgroup>
      <option value="blind">{t('匿名互评', 'Blind review')}</option>
      <option value="0">{t('仅分工', 'Split only')}</option>
    </select>
  )
}

function liveGroup(draft: Draft) {
  return (
    draft.mode === 'parallel' &&
    !draft.compare &&
    !draft.auto &&
    draft.selected.length >= 2 &&
    draft.live !== false &&
    (draft.rounds ?? defaultRounds) > 0
  )
}

export function callBudgetError(draft: Draft) {
  if (!liveGroup(draft)) return
  try {
    validateBudget(
      { live: true, rounds: draft.rounds ?? defaultRounds, callBudget: draft.callBudget },
      draft.selected.length,
    )
  } catch (e) {
    return systemText((e as Error).message)
  }
}

export function CallBudget({ draft, patch }: { draft: Draft; patch: Patch }) {
  const help = useId()
  const [focused, setFocused] = useState(false)
  if (!liveGroup(draft)) return null
  const count = draft.selected.length
  const maximum = maxCalls(count, draft.rounds ?? defaultRounds)
  const error = callBudgetError(draft)
  const details = t(
    `含开场、${count} 份提案和检验，至少 ${count + 2} 次。留空自动计算，当前最多调用 ${maximum} 次。`,
    `At least ${count + 2} calls for the opening, ${count} proposals and review. Leave blank for the automatic limit of ${maximum}.`,
  )
  return (
    <>
      <label className="call-budget" title={details}>
        {t('调用预算', 'Budget')}
        <span>
          <input
            type="number"
            aria-label={t('总调用预算', 'Call budget')}
            aria-describedby={help}
            aria-invalid={!!error}
            min={count + 2}
            step={1}
            inputMode="numeric"
            placeholder={String(maximum)}
            value={draft.callBudget ?? ''}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={({ target }) =>
              patch({
                callBudget: target.validity.badInput
                  ? 0
                  : target.value === ''
                    ? undefined
                    : target.valueAsNumber,
              })
            }
          />
          {t('次', 'calls')}
        </span>
      </label>
      <small id={help} className={'budget-hint' + (error ? ' error' : '')} aria-live="polite">
        {error ||
          (focused || (draft.callBudget ?? 0) > maximum
            ? details
            : t(
                '先独立作答，再讨论新观点。无新增或仅剩一次调用时进入检验，表态也计一次。',
                'Draft independently, then discuss new points. Passes count. Review starts when no new points remain or one call is left.',
              ))}
      </small>
    </>
  )
}

export function tokensPerStep(limit: number) {
  const formatted = limit.toLocaleString(locale())
  return t(`每棒 ${formatted} Token`, `${formatted} tokens per step`)
}

export function Roles({
  draft,
  steps,
  patch,
  choose,
}: {
  draft: Draft
  steps: Slot[]
  patch: Patch
  choose: () => void
}) {
  const [budgetOpen, showBudget] = useState(false)
  const limit = draft.tokenLimit ?? 4096
  const rounds = draft.rounds ?? defaultRounds
  const [value, setValue] = useState(String(limit))
  const threshold = Math.floor(Number(value) * 0.85) || 0
  const mode = currentMode(draft)
  if (mode === 'auto') {
    const plan = autoPlan(draft, routingContext(draft))
    return (
      <small className="mode-description" aria-live="polite">
        {draft.prompt.trim() && steps.length
          ? autoDescription(plan, t)
          : t(
              '根据任务和本机记录从候选中选择，发送前可核对。',
              'Uses the task and local performance to choose among your candidates.',
            )}
      </small>
    )
  }
  if (mode === 'single' || mode === 'compare') {
    const hint = executionModes().find(([key]) => key === mode)![3]
    return (
      <small className="mode-description" aria-live="polite">
        {hint}
      </small>
    )
  }
  if (steps.length < 2)
    return (
      <button className="text" onClick={choose}>
        {t('请选择至少两个模型', 'Choose at least two models')}
      </button>
    )
  const lead = draft.mode === 'parallel' ? pickLead(draft, routingContext(draft)) : undefined
  if (draft.mode === 'parallel')
    return (
      <>
        <div className="role-bar">
          <Role
            steps={steps}
            blind={draft.blind}
            automatic={!draft.blind && !steps.some((s) => s.id === draft.lead)}
            current={steps.find((s) => s.id === lead) ?? steps[0]}
            patch={patch}
          />
          <Role steps={steps} current={steps.find((s) => s.id === draft.reviewer)} review patch={patch} />
          <label className="role-switch discuss-switch">
            {t('讨论', 'Discussion')}
            <span
              title={
                draft.blind
                  ? blindHint()
                  : t(
                      '实时讨论时，有新观点再回应。次数是每个模型最多可回应的次数。也可等齐后逐轮讨论。',
                      'In live discussions, models reply only with new ideas. Choose a reply limit per model or wait for everyone each round.',
                    )
              }
            >
              <b>
                {draft.blind
                  ? t('匿名互评', 'Blind review')
                  : !rounds
                    ? t('仅分工', 'Split only')
                    : draft.live === false
                      ? roundCount(rounds)
                      : t(`实时 · ${rounds} 次`, `Live · ${rounds}`)}
              </b>
              <ChevronDown className="down" />
              <DiscussionSelect rounds={rounds} live={draft.live} blind={draft.blind} change={patch} />
            </span>
          </label>
          <CallBudget draft={draft} patch={patch} />
        </div>
        {draft.blind && <small className="handoff-hint">{blindHint()}</small>}
      </>
    )
  return (
    <>
      <div className="role-bar relay-bar">
        <button onClick={choose} title={t('调整接力顺序', 'Reorder relay')}>
          <span>{steps.map(modelName).join(' → ')}</span>
          <ChevronDown className="down" />
        </button>
        <button
          onClick={() => {
            setValue(String(limit))
            showBudget(true)
          }}
          title={t('设置每棒输出预算', 'Set the token limit per step')}
        >
          {tokensPerStep(limit)}
          <ChevronDown className="down" />
        </button>
      </div>
      <small className="handoff-hint">
        {t(
          '任务完成即停止。接近预算且未完成时，交给下一棒续写。',
          'The relay stops when the task is complete. Near the token limit, the next model takes over unfinished work.',
        )}
      </small>
      {budgetOpen && (
        <Modal title={t('接力预算', 'Relay budget')} close={() => showBudget(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              patch({ tokenLimit: Number(value) })
              showBudget(false)
            }}
          >
            <label>
              {t('每棒输出 Token 数', 'Output tokens per step')}
              <input
                type="number"
                required
                min={256}
                max={32768}
                step={1}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            <p>
              {t(
                `可设 256 至 32,768。接近 ${threshold} Token 时，若任务未完成，模型应留出空间交代进度和待办。若接口报告截断，下一棒会接着已有正文继续。`,
                `Choose 256 to 32,768 tokens. At about ${threshold.toLocaleString(locale())} tokens, a model with work left should summarize its progress and next steps. If the API cuts off the response, the next model continues the draft.`,
              )}
            </p>
            <small>
              {t(
                '这是单次输出预算，无法代表账号剩余额度。支持上限的接口会收到限制，命令行客户端和网页依靠模型按提示交接。',
                'This limit applies to one response. Your account quota is separate. Supported APIs receive the limit directly. Other clients and websites rely on models following the handoff instructions.',
              )}
            </small>
            <div className="actions">
              <button type="button" className="outline" onClick={() => showBudget(false)}>
                {t('取消', 'Cancel')}
              </button>
              <button className="primary" type="submit">
                {t('保存', 'Save')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}

type PickerProps = {
  draft: Draft
  clients: Client[]
  toggle: (id: string) => void
  edit: (id: string) => void
  close: () => void
  connect: () => void
  patch: Patch
}

export function ModelPicker({ draft, clients, toggle, edit, connect, close, patch }: PickerProps) {
  const { mode, selected, slots } = draft
  const [search, searchFor] = useState('')
  const relay = mode === 'relay'
  function move(index: number, by: number) {
    const ids = selected.slice()
    ids.splice(index + by, 0, ids.splice(index, 1)[0])
    patch({ selected: ids })
  }
  const list = slots.filter((s) =>
    [display(s), modelName(s)].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const indices = new Map(selected.map((id, i) => [id, i]))
  const order = (s: Slot) => indices.get(s.id) ?? Infinity
  const ordered = relay || draft.auto
  if (ordered) list.sort((a, b) => order(a) - order(b))
  return (
    <Modal title={relay ? t('接力顺序', 'Relay order') : t('参与模型', 'Models')} close={close}>
      <div className="choose-list">
        <div className="line">
          <small>
            {draft.auto
              ? t('至少选 1 个，同分时按顺序', 'Choose at least one. Order breaks ties.')
              : mode === 'single'
                ? t('选择一个模型', 'Choose one model')
                : relay
                  ? t('按顺序续写，可用箭头调整', 'Use the arrows to reorder models')
                  : t('至少选择 2 个模型', 'Choose at least two models')}
          </small>
          <button className="text" onClick={() => edit('new')}>
            {t('添加模型', 'Add model')}
          </button>
        </div>
        {slots.length > 6 && (
          <div className="model-search">
            <Search />
            <input
              type="search"
              placeholder={t('搜索已连接的模型', 'Search models')}
              aria-label={t('搜索模型', 'Search models')}
              value={search}
              onChange={(e) => searchFor(e.target.value)}
            />
          </div>
        )}
        <div className="pick-list">
          {list.map((s) => {
            const i = indices.get(s.id) ?? -1
            const client = clients.find((c) => c.id === s.provider)
            const ready = routeAvailable(s, client)
            const source = sources[s.provider].name
            const policy = s.policy && s.policy !== 'fixed' ? policyLabels[s.policy] : undefined
            return (
              <div className="pick-row" key={s.id}>
                <button
                  aria-label={t('选择 ', 'Select ') + display(s)}
                  aria-pressed={i >= 0}
                  onClick={() => toggle(s.id)}
                >
                  <i>{i >= 0 && (ordered ? i + 1 : <Check />)}</i>
                  <ModelLogo model={s} />
                  <span>
                    <b title={display(s)}>{modelName(s)}</b>
                    <small>
                      {policy ||
                        (isWeb(s.provider)
                          ? t('手动回填', 'Manual reply')
                          : !ready
                            ? t('待连接', 'Not connected')
                            : s.model
                              ? source
                              : t('客户端默认模型', 'Client default'))}
                    </small>
                  </span>
                </button>
                {ordered && i >= 0 && (
                  <>
                    <button
                      className="icon"
                      aria-label={t('上移 ', 'Move up ') + display(s)}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      className="icon"
                      aria-label={t('下移 ', 'Move down ') + display(s)}
                      disabled={i === selected.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </>
                )}
                <button
                  className="icon"
                  title={t('模型设置', 'Model settings')}
                  aria-label={t('设置 ', 'Settings for ') + display(s)}
                  onClick={() => edit(s.id)}
                >
                  <Settings2 />
                </button>
              </div>
            )
          })}
          {!list.length && (
            <p>
              {t(
                '没有匹配的模型，可添加模型或前往模型库。',
                'No matches. Add a model or open the model library.',
              )}
            </p>
          )}
        </div>
        <div className="actions">
          <button className="text left" onClick={connect}>
            {t('模型库与连接', 'Model library')}
          </button>
          <button className="primary" onClick={close}>
            {t(`完成（${selected.length}）`, `Done (${selected.length})`)}
          </button>
        </div>
      </div>
    </Modal>
  )
}
