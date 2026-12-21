import { t, systemText } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import {
  flowKey,
  persistFlows,
  readFlows,
  restoreFlow,
  snapshotFlow,
  type SavedFlow,
} from '../shared/saved-flows.mjs'
import type { Draft } from './Composer'
import { ComboSettings, type ComboSources } from './ComboSettings'
import { callBudgetError, roundCount, tokensPerStep } from './TaskControls'
import { policyLabels } from './catalog'
import { defaultRounds, labels, modelName, sources } from './data'
import { Modal } from './ui'

type Editor = {
  flow?: SavedFlow
  original?: SavedFlow
  manage?: boolean
  onSaved?: (flow: SavedFlow) => void
}

function Summary({ flow }: { flow: SavedFlow }) {
  const names = flow.steps.map((s) => modelName({ ...s, instruction: '' }))
  const team = flow.mode === 'parallel' && !flow.compare
  return (
    <div className="flow-summary">
      <b>{team ? t('并行协作', 'Team') : labels[flow.mode]}</b>
      {team && ' · '}
      {team &&
        (flow.live
          ? t(
              `实时讨论 · 每人最多回应 ${flow.rounds} 次 · 调用预算${flow.callBudget ? ' ' + flow.callBudget + ' 次' : '自动'}`,
              `Live discussion · Up to ${flow.rounds} ${flow.rounds === 1 ? 'reply' : 'replies'} per model · ${flow.callBudget ? flow.callBudget + ' calls' : 'Auto budget'}`,
            )
          : flow.blind
            ? t('匿名互评', 'Blind review')
            : flow.rounds
              ? roundCount(flow.rounds, true)
              : t('仅分工', 'Split only'))}
      {flow.demo && t(' · 离线演练', ' · Offline demo')}
      {flow.tokenLimit && ' · ' + tokensPerStep(flow.tokenLimit)}
      {flow.steps.map((s, i) => (
        <div key={i}>
          <span>
            {flow.mode === 'relay' && i + 1 + '. '}
            {names[i]}
            {names[i] !== sources[s.provider].name && ' · ' + sources[s.provider].name}
            {s.policy && s.policy !== 'fixed' && ' · ' + policyLabels[s.policy]}
            {s.policy === 'value' && ' ≤ $' + s.budget}
          </span>
          {team && flow.lead === i && <strong>{t('主模型', 'Lead')}</strong>}
          {team && (flow.reviewer ?? flow.lead) === i && <strong>{t('检验', 'Reviewer')}</strong>}
        </div>
      ))}
    </div>
  )
}

function FlowEditor({
  editor,
  close,
  commit,
  clients,
  custom,
}: ComboSources & {
  editor: Editor
  close: () => void
  commit: (next: SavedFlow | null) => void
}) {
  const { flow, original, manage } = editor
  const configure = !flow || manage
  const [draft, setDraft] = useState<Draft>(() =>
    manage && flow
      ? restoreFlow(flow)
      : {
          mode: 'parallel',
          rounds: defaultRounds,
          live: true,
          selected: [],
          slots: [],
          prompt: '',
          demo: false,
        },
  )
  const enoughModels = draft.selected.length >= (draft.mode === 'single' ? 1 : 2)
  const limit = draft.tokenLimit ?? 4096
  const validBudget = draft.mode !== 'relay' || (Number.isInteger(limit) && limit >= 256 && limit <= 32768)
  const [name, setName] = useState(original?.name ?? '')
  const [prompt, setPrompt] = useState(original?.prompt ?? '')
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const update = original && (manage || name.trim() === original.name)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [removing])
  const canSave = !!name.trim() && (!configure || (enoughModels && validBudget && !callBudgetError(draft)))
  function write(remove = false) {
    try {
      if (remove) return commit(null)
      const id = update ? original.id : crypto.randomUUID()
      commit(
        configure
          ? snapshotFlow({ ...draft, prompt }, name, id)
          : { ...flow, id, name: name.trim(), prompt, updatedAt: Date.now() },
      )
    } catch (e) {
      setError((e as Error).message)
    }
  }
  if (removing && flow)
    return (
      <Modal title={t('删除组合？', 'Delete preset?')} close={close}>
        <p>
          {t(
            `将从此浏览器移除「${flow.name}」。已执行的任务和历史记录会保留。`,
            `Remove “${flow.name}” from this browser? Completed tasks and history will stay.`,
          )}
        </p>
        {error && (
          <p role="alert" className="error">
            {systemText(error)}
          </p>
        )}
        <div className="actions">
          <button
            className="outline"
            onClick={() => {
              setRemoving(false)
              setError('')
            }}
          >
            {t('取消', 'Cancel')}
          </button>
          <button className="outline danger" onClick={() => write(true)}>
            {t('确认删除', 'Delete preset')}
          </button>
        </div>
      </Modal>
    )
  return (
    <Modal
      title={
        manage
          ? t('管理组合', 'Manage preset')
          : configure
            ? t('新建常用组合', 'New preset')
            : t('保存为常用组合', 'Save as preset')
      }
      close={close}
    >
      <form
        className={'flow-editor' + (configure ? ' combo-editor' : '')}
        onSubmit={(e) => {
          e.preventDefault()
          if (canSave) write()
        }}
      >
        <label>
          {t('组合名称', 'Preset name')}
          <input
            ref={field}
            required
            maxLength={48}
            value={name}
            autoComplete="off"
            placeholder={t('输入组合名称', 'Enter a preset name')}
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
          />
        </label>
        {original && !manage && (
          <small>
            {t(
              '沿用原名会更新组合，换个名称可保存为副本。',
              'Keep the name to update this preset, or choose a new name to save a copy.',
            )}
          </small>
        )}
        {configure && (
          <ComboSettings
            clients={clients}
            custom={custom}
            draft={draft}
            change={(next) => {
              setDraft(next)
              setError('')
            }}
          />
        )}
        <div className="prompt-label">
          <label htmlFor="combo-prompt">
            {t('提示词', 'Prompt')} <span>{t('可选', 'Optional')}</span>
          </label>
          {!configure && flow.prompt.trim() && flow.prompt !== prompt && (
            <button type="button" className="text" onClick={() => setPrompt(flow.prompt)}>
              {t('使用当前提示词', 'Use current prompt')}
            </button>
          )}
        </div>
        <textarea
          id="combo-prompt"
          rows={configure ? 2 : 4}
          maxLength={12000}
          value={prompt}
          placeholder={t('留空只保存模型配置', 'Leave blank to save only the setup')}
          onChange={(e) => setPrompt(e.target.value)}
        />
        {!configure && (
          <>
            <Summary flow={flow} />
            <small>
              {t(
                '仅保存在此浏览器。留空时只保存模型和执行设置。',
                'Saved in this browser. Leave blank to save just the setup.',
              )}
            </small>
          </>
        )}
        {configure && draft.demo && (
          <small>
            {t('离线演练组合 · 载入后不会调用真实模型。', 'Offline demo preset · No real models are called.')}
          </small>
        )}
        {configure && !validBudget && (
          <small className="error">
            {t(
              '每棒输出预算应为 256 至 32768 的整数。',
              'Enter a whole number from 256 to 32,768 tokens per step.',
            )}
          </small>
        )}
        {error && (
          <p role="alert" className="error">
            {systemText(error)}
          </p>
        )}
        <div className="actions">
          {manage && (
            <button
              type="button"
              className="left danger"
              onClick={() => {
                setRemoving(true)
                setError('')
              }}
            >
              <Trash2 />
              {t('删除', 'Delete')}
            </button>
          )}
          <button type="button" className="outline" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button className="primary" disabled={!canSave} type="submit">
            {manage
              ? t('保存修改', 'Save changes')
              : update
                ? t('更新组合', 'Update preset')
                : original
                  ? t('另存为副本', 'Save a copy')
                  : t('保存', 'Save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function useFlowLibrary(
  notify: (message: string) => void,
  clients: ComboSources['clients'],
  custom: ComboSources['custom'],
) {
  const [flows, setFlows] = useState(() => readFlows(sources))
  const [editor, setEditor] = useState<Editor>()
  useEffect(() => {
    function reload(event: StorageEvent) {
      if (event.key === flowKey || event.key === null) setFlows(readFlows(sources))
    }
    window.addEventListener('storage', reload)
    return () => window.removeEventListener('storage', reload)
  }, [])
  function saveFlow(draft: Draft, original?: SavedFlow, onSaved?: Editor['onSaved']) {
    try {
      const flow = snapshotFlow(draft, original?.name ?? t('新组合', 'New preset'), original?.id)
      setEditor({ flow, original, onSaved })
    } catch (e) {
      notify((e as Error).message)
    }
  }
  function commit(next: SavedFlow | null) {
    if (!editor) return
    const { original } = editor
    const latest = readFlows(sources)
    const replacing = original && (!next || next.id === original.id)
    if (replacing && latest.find((f) => f.id === original.id)?.updatedAt !== original.updatedAt)
      throw Error(
        t(
          '组合已在其他页面更改，请关闭后重新打开。',
          'This preset changed in another tab. Close and reopen it.',
        ),
      )
    const others = latest.filter((f) => !replacing || f.id !== original.id)
    if (next && others.some((f) => f.name.toLowerCase() === next.name.toLowerCase()))
      throw Error(t('已有同名组合，请换个名称。', 'A preset already uses this name. Choose another name.'))
    const updated = next ? [next, ...others] : others
    try {
      persistFlows(updated)
    } catch {
      throw Error(
        t(
          '浏览器无法保存更改，请检查本地存储权限与剩余空间。',
          'Could not save changes. Check browser storage permissions and available space.',
        ),
      )
    }
    setFlows(updated)
    setEditor(undefined)
    if (next) editor.onSaved?.(next)
    notify(
      next
        ? replacing
          ? t('已更新组合', 'Preset updated')
          : t('已保存到「常用组合」', 'Preset saved')
        : t('已删除组合', 'Preset deleted'),
    )
  }
  return {
    flows,
    create: () => setEditor({}),
    saveFlow,
    manage: (flow: SavedFlow, onSaved?: Editor['onSaved']) =>
      setEditor({ flow, original: flow, manage: true, onSaved }),
    dialog: editor && (
      <FlowEditor
        clients={clients}
        custom={custom}
        editor={editor}
        close={() => setEditor(undefined)}
        commit={commit}
      />
    ),
  }
}
