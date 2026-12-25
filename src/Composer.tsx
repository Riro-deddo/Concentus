import { t, systemText } from './i18n'
import { useLayoutEffect, useRef, useState } from 'react'
import { maxPrompt, maxQuestion, threadPrompt, type ThreadTurn } from '../shared/conversation.mjs'
import { FollowUpContext } from './FollowUpContext'
import { comboMode } from '../shared/combo-selection.mjs'
import { ArrowUp, BookmarkPlus, ChevronDown, MessagesSquare, Plus, Square, Trash2 } from 'lucide-react'
import {
  available,
  defaultRounds,
  display,
  fromList,
  isCloud,
  isWeb,
  modelName,
  slot,
  sources,
  type Client,
  type Mode,
  type Provider,
  type Slot,
} from './data'
import { Modal } from './ui'
import { onDemand } from './onDemand'
import type { Material } from './materialDraft'
import { currentMode, executionModes, ModeSelect } from './ModeSelect'
import { ModelLogo } from './ModelLogo'
import { TokenEstimate } from './TokenEstimate'
import { useQuoteTarget } from './BrowserQuote'
import { policyLabels } from './catalog'
import { HarmonyWave } from './HarmonyWave'
import { callBudgetError, ModelPicker, Roles } from './TaskControls'

const Materials = onDemand(() => import('./Materials').then((m) => m.default))
const MaterialCards = onDemand(() => import('./Materials').then((m) => m.MaterialCards))
export type Draft = {
  materials?: Material[]
  prompt: string
  mode: Mode
  slots: Slot[]
  selected: string[]
  demo: boolean
  compare?: boolean
  auto?: boolean
  lead?: string
  reviewer?: string
  live?: boolean
  blind?: boolean
  rounds?: number
  callBudget?: number
  tokenLimit?: number
  turns?: ThreadTurn[]
  answerSelection?: number[]
}
type Props = {
  openBoard: () => void
  openProject: (pick: boolean) => void
  recovery?: React.ReactNode
  followUp?: boolean
  stop?: () => void
  draft: Draft
  patch: (data: Partial<Draft>) => void
  clients: Client[]
  start: () => void
  saveFlow: () => void
  connect: (provider?: Provider) => void
  busy: boolean
  outdated: boolean
  notify: (msg: string) => void
}

function Editor({
  original,
  clients,
  close,
  save,
  remove,
  connect,
}: {
  original?: Slot
  clients: Client[]
  close: () => void
  save: (s: Slot) => void
  remove: () => void
  connect: (provider: Provider) => void
}) {
  const [provider, source] = useState<Provider>(original?.provider || clients.find(available)?.id || 'codex')
  const [model, setModel] = useState(
    original?.model ?? clients.find((c) => c.id === provider)?.models[0] ?? '',
  )
  const client = clients.find((c) => c.id === provider)
  const [policy, setPolicy] = useState(original?.policy ?? 'fixed')
  const [budget, setBudget] = useState(String(original?.budget ?? 2))
  const budgetOk =
    policy !== 'value' || (budget.trim() !== '' && Number.isFinite(Number(budget)) && Number(budget) >= 0)
  const valid = fromList(provider)
    ? !!client?.models.includes(model)
    : !model.trim()
      ? !isCloud(provider)
      : /^[a-z0-9][a-z0-9_.:/-]{0,127}(?:\[1m\])?$/i.test(model.trim())
  return (
    <Modal title={original ? t('模型设置', 'Model settings') : t('添加模型', 'Add model')} close={close}>
      <label>
        {t('模型来源', 'Provider')}
        <select
          value={provider}
          onChange={(e) => {
            const next = e.target.value as Provider
            source(next)
            setPolicy('fixed')
            setModel(clients.find((c) => c.id === next)?.models[0] || '')
          }}
        >
          {clients.map((c) => (
            <option value={c.id} key={c.id}>
              {sources[c.id].name}
            </option>
          ))}
        </select>
      </label>
      {!isWeb(provider) && (
        <label>
          {provider === 'pangu' ? t('模型部署 ID', 'Deployment ID') : t('模型 ID', 'Model ID')}
          {fromList(provider) ? (
            <select value={valid ? model : ''} onChange={(e) => setModel(e.target.value)}>
              {!valid && (
                <option value="">
                  {client?.models.length
                    ? t('请选择模型', 'Choose a model')
                    : t('请先连接并获取模型', 'Connect to load models')}
                </option>
              )}
              {client?.models.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              placeholder={
                isCloud(provider)
                  ? t('输入平台提供的模型 ID', 'Enter the provider’s model ID')
                  : t('留空使用客户端默认模型', 'Leave blank for the client default')
              }
              list={isCloud(provider) || client?.verifiedModels?.length ? 'model-ids' : undefined}
              autoComplete="off"
              value={model}
              maxLength={132}
              onChange={(e) => setModel(e.target.value)}
            />
          )}
        </label>
      )}
      {(isCloud(provider) || !!client?.verifiedModels?.length) && !fromList(provider) && (
        <datalist id="model-ids">
          {(isCloud(provider) ? client?.models : client?.verifiedModels)?.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      )}
      {model && !valid && (
        <p className="error">
          {t('请选用当前账号支持的模型 ID。', 'Choose a model ID available to this account.')}
        </p>
      )}
      {!isWeb(provider) && !fromList(provider) && (
        <>
          <label>
            {t('选模策略', 'Model selection')}
            <select value={policy} onChange={(e) => setPolicy(e.target.value as keyof typeof policyLabels)}>
              {Object.entries(policyLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {policy === 'value' && (
            <label>
              {t('单价上限（美元）', 'Price limit (USD)')}
              <input
                type="number"
                min={0}
                step="any"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
          )}
          <small className="policy-help">
            {
              {
                fixed: t(
                  '始终使用指定的模型 ID。服务商的滚动别名可能更新。',
                  'Always use this model ID. Providers may change which version an alias points to.',
                ),
                latest: t(
                  '仅在相同渠道和系列中跟随可确认的新版本。请先选定具体模型。',
                  'Choose a model first. Use newer verified versions from the same provider and model family.',
                ),
                smart: t(
                  '在已配置的云端账号和已登录的官方客户端中选择指数最高的可用候选。',
                  'Use the highest-scoring model available through connected cloud accounts and signed-in clients.',
                ),
                value: t(
                  '按 OpenRouter 每百万输入与每百万输出的合计单价筛选，优先高分。上限不代表实际任务费用。',
                  'Rank models by score after filtering on the combined OpenRouter price for 1M input and 1M output tokens. Actual task costs vary.',
                ),
                domestic: t(
                  '只在已配置的国内直连 API 中选择评分最高的候选。',
                  'Use the highest-scoring model available through a connected API in China.',
                ),
              }[policy]
            }
          </small>
          {policy !== 'fixed' && (
            <small>
              {t(
                '执行前会列出最终渠道和模型 ID，确认后生效。',
                'You can review the provider and model ID before confirming the run.',
              )}
            </small>
          )}
        </>
      )}
      <p>{sources[provider].hint}</p>
      <div className="line">
        <span className="muted">{client?.detail && systemText(client.detail)}</span>
        <button className="text" onClick={() => connect(provider)}>
          {t('管理连接', 'Manage connections')}
        </button>
      </div>
      <div className="actions">
        {original && (
          <button className="danger left" onClick={remove}>
            <Trash2 />
            {t('移除', 'Remove')}
          </button>
        )}
        <button className="outline" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
        <button
          className="primary"
          disabled={!valid || !budgetOk || (policy === 'latest' && !model.trim())}
          onClick={() =>
            save({
              ...(original
                ? { ...original, detected: false, provider, model: model.trim() }
                : slot(provider, model.trim())),
              policy,
              budget: policy === 'value' ? Number(budget) : undefined,
            })
          }
        >
          {original ? t('保存', 'Save') : t('添加并选择', 'Add and select')}
        </button>
      </div>
    </Modal>
  )
}

export function Composer({
  openBoard,
  openProject,
  draft,
  patch,
  clients,
  start,
  saveFlow,
  connect,
  busy,
  notify,
  outdated,
  recovery,
  followUp = false,
  stop,
}: Props) {
  const { prompt, mode, slots, selected, demo, turns } = draft
  const limit = followUp || turns?.length ? maxQuestion : maxPrompt
  const [settings, setSettings] = useState(false)
  const [, modeName, ModeIcon] = executionModes().find(([id]) => id === currentMode(draft))!
  const modeLabel = t('切换模式及设置', 'Mode and settings') + ' · ' + modeName
  const slotsById = new Map(slots.map((s) => [s.id, s]))
  const steps = selected.map((id) => slotsById.get(id)!)
  const invalidBudget = !!callBudgetError(draft)
  const options = turns?.at(-1)?.answerOptions
  const context = turns?.length && options ? threadPrompt(prompt, turns, t, draft.answerSelection) : undefined
  const [editing, edit] = useState<string | null>(null)
  const [choosing, choose] = useState(false)
  const [batch, pick] = useState<File[]>()
  function addFiles(files: File[]) {
    if (files.length) pick(files)
  }
  const input = useRef<HTMLTextAreaElement>(null)
  useQuoteTarget(input, {
    label: followUp ? t('继续提问', 'Follow-up question') : t('任务描述', 'Task description'),
    insert: (prompt) => patch({ prompt }),
  })

  useLayoutEffect(() => {
    // Prefer intrinsic sizing so a width change also reflows a long draft.
    if (CSS.supports('field-sizing', 'content')) return
    const field = input.current!
    const resize = () => {
      field.style.height = 'auto'
      field.style.height = field.scrollHeight + 'px'
    }
    resize()
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== width) {
        width = entry.contentRect.width
        resize()
      }
    })
    let width = 0
    observer.observe(field)
    return () => observer.disconnect()
  }, [prompt])

  function changeMode(key: Mode | 'compare' | 'auto') {
    const next = comboMode(draft, key)
    const ids = next.selected.slice()
    const count = next.auto || next.mode === 'single' ? 1 : 2
    for (const s of slots) {
      if (ids.length >= count) break
      if (!ids.includes(s.id) && (demo || available(clients.find((c) => c.id === s.provider)))) ids.push(s.id)
    }
    patch({
      ...next,
      selected: ids,
      rounds: next.rounds ?? defaultRounds,
      live: next.live ?? true,
    })
  }
  function toggle(id: string) {
    if (mode === 'single') return patch({ selected: [id] })
    if (selected.includes(id)) return patch({ selected: selected.filter((s) => s !== id) })
    patch({ selected: [...selected, id] })
  }
  const addTextLabel = t('添加文件、项目或引用', 'Add files, a project or references')
  const saveLabel = t('保存为常用组合', 'Save as preset')
  const action = busy
    ? t('执行中', 'Running')
    : demo
      ? t('开始演练', 'Start demo')
      : t('开始执行', 'Run task')
  return (
    <div
      className={
        'task-home' +
        (followUp
          ? ' chat-composer' + (stop ? ' writing' : turns?.length ? ' follow-up' : ' independent')
          : '')
      }
    >
      {!followUp && (
        <>
          <HarmonyWave />
          <h1>{t('今天想完成什么？', 'What would you like to do today?')}</h1>
        </>
      )}
      {!!turns?.length && !followUp && (
        <button className="tag" onClick={() => patch({ turns: undefined, answerSelection: undefined })}>
          {t(
            '接着 ' + turns.length + ' 轮对话提问 · 改为独立任务',
            'Continuing ' + turns.length + (turns.length === 1 ? ' turn' : ' turns') + ' · Start separately',
          )}
        </button>
      )}
      {demo && (
        <button className="tag" onClick={() => patch({ demo: false })}>
          {t('离线演练 · 退出', 'Exit offline demo')}
        </button>
      )}
      {outdated && (
        <p className="error" role="alert">
          {t(
            '本机服务仍是旧版，请重新运行新版 start.cmd 以启用协作与接力。',
            'Start the latest local service with start.cmd to enable Team and Relay.',
          )}
        </p>
      )}
      {options && context && (
        <FollowUpContext
          options={options}
          selection={draft.answerSelection}
          context={context}
          change={(answerSelection) => patch({ answerSelection })}
        />
      )}
      {followUp && !stop && !turns?.length && (
        <small className="separate-question">
          {t(
            '没有可引用的完整回答，下一条将独立发送。',
            'No finished answer to include. Your next message will start separately.',
          )}
        </small>
      )}
      {(!followUp || settings) && <ModeSelect draft={draft} change={changeMode} />}
      <div
        className="composer"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault()
            addFiles([...e.dataTransfer.files])
          }
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault()
            addFiles([...e.clipboardData.files])
          }
        }}
      >
        {!!draft.materials?.length && (
          <MaterialCards
            items={draft.materials}
            steps={steps}
            prompt={prompt}
            commit={(materials) => patch({ materials })}
            fill={(prompt) => patch({ prompt })}
          />
        )}
        <textarea
          aria-label={followUp ? t('继续提问', 'Follow-up question') : t('任务描述', 'Task description')}
          placeholder={
            stop
              ? t('可以先写下一条消息…', 'Draft your next message…')
              : followUp
                ? t('继续对话…', 'Ask a follow-up…')
                : t('输入任务，或添加文件…', 'Describe a task or add a file…')
          }
          rows={1}
          value={prompt}
          maxLength={limit}
          ref={input}
          onChange={(e) => patch({ prompt: e.target.value })}
          onKeyDown={(e) => {
            if (
              e.key !== 'Enter' ||
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              e.shiftKey ||
              // New task handles this shortcut for the whole page.
              ((e.ctrlKey || e.metaKey) && !followUp) ||
              e.altKey
            )
              return
            if (window.matchMedia('(pointer: coarse)').matches) return
            e.preventDefault()
            if (!busy && !invalidBudget && !context?.error) start()
          }}
        />
        <div className="compose-tools">
          <button
            className="attach-text add-material"
            aria-label={addTextLabel}
            title={addTextLabel}
            onClick={() => pick([])}
          >
            <Plus />
          </button>
          <button
            className="select-models"
            aria-label={t(
              '选择参与模型，已选 ' + steps.length + ' 个',
              'Choose models, ' + steps.length + ' selected',
            )}
            title={steps.map(display).join(t(' ／ ', ' / ')) || t('选择参与模型', 'Choose models')}
            onClick={() => choose(true)}
          >
            <span className="mini-logos">
              {steps.slice(0, 2).map((s) => (
                <ModelLogo key={s.id} model={s} />
              ))}
            </span>
            <span>
              {steps.length === 1 && mode === 'single'
                ? modelName(steps[0])
                : steps.length
                  ? t(steps.length + ' 个模型', steps.length === 1 ? '1 model' : steps.length + ' models')
                  : t('选择模型', 'Choose models')}
            </span>
            <ChevronDown className="down" />
          </button>
          {followUp && (
            <button
              className="chat-mode"
              type="button"
              aria-label={modeLabel}
              title={modeLabel}
              aria-expanded={settings}
              onClick={() => setSettings(!settings)}
            >
              <ModeIcon />
              <span>{modeName}</span>
              <ChevronDown className="down" />
            </button>
          )}
          {!!prompt.length && (
            <small className="near-cap draft-count">
              <TokenEstimate
                text={[prompt, ...(draft.materials ?? []).filter((m) => m.to).map((m) => m.text)].join('\n')}
                compact
              />
              {prompt.length >= limit * 0.9 && (
                <span>
                  {prompt.length} / {limit}
                </span>
              )}
            </small>
          )}
          <button
            className="save-flow"
            aria-label={saveLabel}
            title={saveLabel}
            disabled={invalidBudget}
            onClick={saveFlow}
          >
            <BookmarkPlus />
            <span>{saveLabel}</span>
          </button>
          <button
            className="open-task-board"
            aria-label={t('任务留言板', 'Task board')}
            title={t('任务留言板', 'Task board')}
            onClick={openBoard}
          >
            <MessagesSquare />
          </button>
          {stop ? (
            <button
              type="button"
              className="stop-reply"
              onClick={stop}
              aria-label={t('停止执行', 'Stop')}
              title={t('停止执行', 'Stop')}
            >
              <Square fill="currentColor" />
            </button>
          ) : (
            <button
              className="send-task"
              aria-label={action}
              title={
                action + t(' · Enter 发送，Shift+Enter 换行', ' · Enter to send, Shift+Enter for a new line')
              }
              disabled={busy || !clients.length || invalidBudget || !!context?.error}
              onClick={start}
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
      {batch && (
        <Materials
          items={draft.materials ?? []}
          files={batch}
          steps={steps}
          prompt={prompt}
          close={() => pick(undefined)}
          commit={(materials) => patch({ materials })}
          openBoard={openBoard}
          openProject={openProject}
        />
      )}
      {(!followUp || settings || invalidBudget) && (
        <div className="task-details">
          <Roles draft={draft} patch={patch} steps={steps} choose={() => choose(true)} />
        </div>
      )}
      {recovery}
      {choosing && !editing && (
        <ModelPicker
          draft={draft}
          clients={clients}
          toggle={toggle}
          patch={patch}
          edit={edit}
          close={() => choose(false)}
          connect={() => connect()}
        />
      )}
      {editing && (
        <Editor
          clients={clients}
          original={slots.find((s) => s.id === editing)}
          close={() => edit(null)}
          connect={connect}
          remove={() => {
            patch({
              slots: slots.filter((s) => s.id !== editing),
              selected: selected.filter((id) => id !== editing),
            })
            edit(null)
          }}
          save={(s) => {
            if (editing === 'new') {
              patch({ slots: [...slots, s], selected: mode === 'single' ? [s.id] : [...selected, s.id] })
            } else patch({ slots: slots.map((t) => (t.id === editing ? s : t)) })
            edit(null)
          }}
        />
      )}
    </div>
  )
}
