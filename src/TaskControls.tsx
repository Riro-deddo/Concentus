import { useEffect, useId, useRef, useState } from 'react'
import { maxCalls, validateBudget } from '../shared/budget.mjs'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Columns2,
  MessagesSquare,
  Search,
  Settings2,
  Sparkles,
  Workflow,
} from 'lucide-react'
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
import { ModelLogo } from './ModelLogo'
import { Modal } from './ui'
import { policyLabels } from './catalog'
import type { Draft } from './Composer'

type Patch = (change: Partial<Draft>) => void
export const executionModes = [
  ['single', '单模型', Sparkles, '交给一个模型独立完成'],
  ['parallel', '并行协作', MessagesSquare, '各自提案，互相讨论，由指定模型检验汇总'],
  ['compare', '并行对比', Columns2, '同一任务分别作答，保留各自的结果'],
  ['relay', '模型接力', Workflow, '接近每棒 Token 预算且未完成时再交接'],
] as const

export function ModeSelect({
  draft,
  change,
}: {
  draft: Draft
  change: (next: (typeof executionModes)[number][0]) => void
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const current = draft.mode === 'parallel' && draft.compare ? 'compare' : draft.mode
  const [, label, Icon] = executionModes.find(([key]) => key === current)!
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  return (
    <div
      className="mode-switch"
      ref={wrap}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          setOpen(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        ref={trigger}
        className="mode-trigger"
        aria-expanded={open}
        title="选择执行模式"
        onClick={() => setOpen(!open)}
      >
        <Icon />
        {label}
        <ChevronDown className="down" />
      </button>
      {open && (
        <div className="mode-menu" role="group" aria-label="执行模式">
          {executionModes.map(([key, title, Symbol, detail]) => (
            <button
              key={key}
              aria-pressed={key === current}
              onClick={() => {
                change(key)
                setOpen(false)
                trigger.current?.focus()
              }}
            >
              <Symbol />
              <span>
                {title}
                <small>{detail}</small>
              </span>
              {key === current && <Check />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Role({
  steps,
  current,
  review = false,
  patch,
}: {
  steps: Slot[]
  current?: Slot
  review?: boolean
  patch: Patch
}) {
  const name = review ? '检验模型' : '主模型'
  return (
    <label className="role-switch">
      {review ? '检验' : '主模型'}
      <span title={current ? display(current) : '主模型负责检验与汇总'}>
        {current && <ModelLogo model={current} />}
        <b>{current ? modelName(current) : '跟随主模型'}</b>
        <ChevronDown className="down" />
        <select
          value={current?.id ?? ''}
          aria-label={name}
          onChange={(e) =>
            patch(review ? { reviewer: e.target.value || undefined } : { lead: e.target.value })
          }
        >
          {review && <option value="">跟随主模型</option>}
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

export function DiscussionSelect({
  rounds = defaultRounds,
  live = true,
  change,
}: {
  rounds?: number
  live?: boolean
  change: (value: { rounds: number; live: boolean }) => void
}) {
  return (
    <select
      aria-label="讨论方式"
      value={live && rounds ? 'live-' + rounds : String(rounds)}
      onChange={({ target }) =>
        change({ live: target.value.startsWith('live-'), rounds: Number(target.value.replace('live-', '')) })
      }
    >
      <optgroup label="实时讨论 · 每人最多回应">
        {[1, 2, 3].map((n) => (
          <option key={n} value={'live-' + n}>
            实时 {n} 次
          </option>
        ))}
      </optgroup>
      <optgroup label="等齐后再讨论">
        {[1, 2, 3].map((n) => (
          <option key={n} value={n}>
            讨论 {n} 轮
          </option>
        ))}
      </optgroup>
      <option value="0">仅分工</option>
    </select>
  )
}

function liveGroup(draft: Draft) {
  return (
    draft.mode === 'parallel' &&
    !draft.compare &&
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
    return (e as Error).message
  }
}

export function CallBudget({ draft, patch }: { draft: Draft; patch: Patch }) {
  const help = useId()
  const [focused, setFocused] = useState(false)
  if (!liveGroup(draft)) return null
  const count = draft.selected.length
  const maximum = maxCalls(count, draft.rounds ?? defaultRounds)
  const error = callBudgetError(draft)
  const details = `含开场、${count} 份提案和检验，至少 ${count + 2} 次。留空自动计算，当前最多调用 ${maximum} 次。`
  return (
    <>
      <label className="call-budget" title={details}>
        调用预算
        <span>
          <input
            type="number"
            aria-label="总调用预算"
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
          次
        </span>
      </label>
      <small id={help} className={'budget-hint' + (error ? ' error' : '')} aria-live="polite">
        {error ||
          (focused || (draft.callBudget ?? 0) > maximum
            ? details
            : '有新观点才发言，不发言也计一次调用。达成共识或仅剩一次调用时开始检验。')}
      </small>
    </>
  )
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
  if (draft.mode === 'single' || (draft.mode === 'parallel' && draft.compare)) return null
  if (steps.length < 2)
    return (
      <button className="text" onClick={choose}>
        请选择至少两个模型
      </button>
    )
  if (draft.mode === 'parallel')
    return (
      <div className="role-bar">
        <Role steps={steps} current={steps.find((s) => s.id === draft.lead) ?? steps[0]} patch={patch} />
        <Role steps={steps} current={steps.find((s) => s.id === draft.reviewer)} review patch={patch} />
        <label className="role-switch discuss-switch">
          讨论
          <span title="实时讨论时，有新观点再回应。次数是每个模型最多可回应的次数。也可等齐后逐轮讨论。">
            <b>{!rounds ? '仅分工' : draft.live === false ? rounds + ' 轮' : '实时 · ' + rounds + ' 次'}</b>
            <ChevronDown className="down" />
            <DiscussionSelect rounds={rounds} live={draft.live} change={patch} />
          </span>
        </label>
        <CallBudget draft={draft} patch={patch} />
      </div>
    )
  return (
    <>
      <div className="role-bar relay-bar">
        <button onClick={choose} title="调整接力顺序">
          <span>{steps.map(modelName).join(' → ')}</span>
          <ChevronDown className="down" />
        </button>
        <button
          onClick={() => {
            setValue(String(limit))
            showBudget(true)
          }}
          title="设置每棒输出预算"
        >
          每棒 {limit.toLocaleString('zh-CN')} Token
          <ChevronDown className="down" />
        </button>
      </div>
      <small className="handoff-hint">任务完成即停止。接近预算且未完成时，交给下一棒续写。</small>
      {budgetOpen && (
        <Modal title="接力预算" close={() => showBudget(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              patch({ tokenLimit: Number(value) })
              showBudget(false)
            }}
          >
            <label>
              每棒输出 Token 数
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
              可设 256 至 32,768。接近 {Math.floor(Number(value) * 0.85) || 0} Token
              时，若任务未完成，模型应留出空间交代进度和待办。若接口报告截断，下一棒会接着已有正文继续。
            </p>
            <small>
              这是单次输出预算，无法代表账号剩余额度。支持上限的接口会收到限制，命令行客户端和网页依靠模型按提示交接。
            </small>
            <div className="actions">
              <button type="button" className="outline" onClick={() => showBudget(false)}>
                取消
              </button>
              <button className="primary" type="submit">
                保存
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
  if (relay) list.sort((a, b) => order(a) - order(b))
  return (
    <Modal title={relay ? '接力顺序' : '参与模型'} close={close}>
      <div className="choose-list">
        <div className="line">
          <small>
            {mode === 'single' ? '选择一个模型' : relay ? '按顺序续写，可用箭头调整' : '至少选择 2 个模型'}
          </small>
          <button className="text" onClick={() => edit('new')}>
            添加模型
          </button>
        </div>
        {slots.length > 6 && (
          <div className="model-search">
            <Search />
            <input
              type="search"
              placeholder="搜索已连接的模型"
              aria-label="搜索模型"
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
                <button aria-label={'选择 ' + display(s)} aria-pressed={i >= 0} onClick={() => toggle(s.id)}>
                  <i>{i >= 0 && (relay ? i + 1 : <Check />)}</i>
                  <ModelLogo model={s} />
                  <span>
                    <b title={display(s)}>{modelName(s)}</b>
                    <small>
                      {policy ||
                        (isWeb(s.provider)
                          ? '手动回填'
                          : !ready
                            ? '待连接'
                            : s.model
                              ? source
                              : '客户端默认模型')}
                    </small>
                  </span>
                </button>
                {relay && i >= 0 && (
                  <>
                    <button
                      className="icon"
                      aria-label={'上移 ' + display(s)}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      className="icon"
                      aria-label={'下移 ' + display(s)}
                      disabled={i === selected.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </>
                )}
                <button
                  className="icon"
                  title="模型设置"
                  aria-label={'设置 ' + display(s)}
                  onClick={() => edit(s.id)}
                >
                  <Settings2 />
                </button>
              </div>
            )
          })}
          {!list.length && <p>没有匹配的模型，可添加模型或前往模型库。</p>}
        </div>
        <div className="actions">
          <button className="text left" onClick={connect}>
            模型库与连接
          </button>
          <button className="primary" onClick={close}>
            完成（{selected.length}）
          </button>
        </div>
      </div>
    </Modal>
  )
}
