import { t } from './i18n'
import './privacy-task.css'
import { useLayoutEffect, useRef, useState } from 'react'
import { maxPrompt, maxQuestion, optionsOf, threadPrompt, type ThreadTurn } from '../shared/conversation.mjs'
import { comboMode } from '../shared/combo-selection.mjs'
import { ArrowUp, BookmarkPlus, ChevronDown, MessagesSquare, Plus, Square } from 'lucide-react'
import {
  available,
  defaultRounds,
  display,
  modelName,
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
import { useQuoteTarget } from './BrowserQuote'
import { HarmonyWave } from './HarmonyWave'
import { callBudgetError } from './taskBudget'
import { Roles } from './TaskOptions'

const ModelPicker = onDemand(() => import('./ModelPicker').then((m) => m.ModelPicker))
const TokenEstimate = onDemand(() => import('./TokenEstimate').then((m) => m.TokenEstimate))
const FollowUpContext = onDemand(() => import('./FollowUpContext').then((m) => m.FollowUpContext))
const Materials = onDemand(() => import('./Materials').then((m) => m.default))
const MaterialCards = onDemand(() => import('./Materials').then((m) => m.MaterialCards))
export type Draft = {
  materials?: Material[]
  missingCards?: boolean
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
  shareAnswers?: boolean
  excludedRounds?: number[]
  keepShared?: boolean
}
type Props = {
  openBoard: () => void
  openProject: (pick: boolean) => void
  recovery?: React.ReactNode
  temporary?: boolean
  toggleTemporary?: () => void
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

const Editor = onDemand(
  () => import('./ModelEditor').then((m) => m.default),
  (status, props) => (
    <Modal title={t('模型设置', 'Model settings')} close={props.close}>
      {status}
    </Modal>
  ),
)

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
  temporary,
  toggleTemporary,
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
  const options = optionsOf(turns?.at(-1))
  const context =
    turns?.length && (options || turns.length > 1)
      ? threadPrompt(prompt, turns, t, draft.answerSelection, {
          excludedRounds: draft.excludedRounds,
          keepShared: draft.keepShared,
          recipients: steps,
        })
      : undefined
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
        <button
          className="tag"
          onClick={() =>
            patch({
              turns: undefined,
              answerSelection: undefined,
              excludedRounds: undefined,
              keepShared: undefined,
              shareAnswers: undefined,
            })
          }
        >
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
      {turns && context && (
        <FollowUpContext
          options={options ?? []}
          turns={turns}
          excludedRounds={draft.excludedRounds}
          keepShared={draft.keepShared}
          include={(excludedRounds) => patch({ excludedRounds })}
          keep={(keepShared) => patch({ keepShared })}
          recipients={selected.length}
          askOnly={
            demo
              ? undefined
              : (answer) => {
                  const slot = slots.find((s) => s.provider === answer.provider && s.model === answer.model)
                  if (!slot || !answer.provider || answer.model === undefined) {
                    notify(
                      t(
                        '无法确认原模型，请重新选择。',
                        'Cannot identify the original model. Select it again.',
                      ),
                    )
                    return
                  }
                  patch({
                    selected: [slot.id],
                    slots: slots.map((s) => (s.id === slot.id ? { ...s, policy: 'fixed' } : s)),
                    mode: 'single',
                    auto: false,
                    compare: false,
                    shareAnswers: false,
                    keepShared: undefined,
                    answerSelection: [answer.id],
                  })
                }
          }
          separate={
            options &&
            !draft.auto &&
            !demo &&
            ((mode === 'parallel' && draft.compare) || (mode === 'single' && draft.shareAnswers === false))
              ? !draft.shareAnswers
              : undefined
          }
          share={(shareAnswers) => patch({ shareAnswers, keepShared: undefined })}
          selection={draft.answerSelection}
          context={context}
          change={(answerSelection) => patch({ answerSelection, keepShared: undefined })}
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
        {draft.missingCards && (
          <small className="draft-readd" role="status">
            {t(
              '已恢复正文。资料卡未保存，请重新添加并选择接收人。',
              'Text restored. Add the missing materials again and choose recipients.',
            )}
            <button className="text" type="button" onClick={() => patch({ missingCards: undefined })}>
              {t('知道了', 'Dismiss')}
            </button>
          </small>
        )}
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
            <div className="near-cap draft-count">
              <TokenEstimate
                text={[prompt, ...(draft.materials ?? []).filter((m) => m.to).map((m) => m.text)].join('\n')}
                compact
              />
              {prompt.length >= limit * 0.9 && (
                <span>
                  {prompt.length} / {limit}
                </span>
              )}
            </div>
          )}
          <button
            className="save-flow"
            aria-label={saveLabel}
            title={saveLabel}
            disabled={invalidBudget || !!temporary}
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
      {toggleTemporary && (
        <div className="temporary-setting">
          <button
            type="button"
            className="text temporary-toggle"
            role="switch"
            aria-checked={!!temporary}
            disabled={busy}
            onClick={toggleTemporary}
          >
            <span aria-hidden="true" />
            {t('临时任务', 'Temporary task')}
          </button>
          {temporary && (
            <small>
              {t(
                '本轮及追问不保存草稿、历史或断点。模型服务仍可能留存。',
                'No local chat drafts, history or recovery for this conversation. Providers may retain data.',
              )}
            </small>
          )}
        </div>
      )}
      {!temporary && recovery}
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
