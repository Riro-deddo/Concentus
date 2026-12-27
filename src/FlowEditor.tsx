import { t, systemText } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { restoreFlow, snapshotFlow, type SavedFlow } from '../shared/saved-flows.mjs'
import type { Draft } from './Composer'
import { ComboSettings, type ComboSources } from './ComboSettings'
import { roundCount, tokensPerStep } from './TaskControls'
import { callBudgetError } from './taskBudget'
import { policyLabels } from './catalog'
import { defaultRounds, labels, modelName, sources } from './data'
import { Modal } from './ui'
import './flows.css'

export type Editor = {
  flow?: SavedFlow
  original?: SavedFlow
  manage?: boolean
  onSaved?: (flow: SavedFlow) => void
}

function Summary({ flow }: { flow: SavedFlow }) {
  const names = flow.steps.map((s) => modelName({ ...s, instruction: '' }))
  const team = flow.mode === 'parallel' && !flow.compare && !flow.auto
  return (
    <div className="flow-summary">
      <b>{flow.auto ? t('自动', 'Auto') : team ? t('并行协作', 'Team') : labels[flow.mode]}</b>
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
      {flow.autoLead && t(' · 自动选主模型', ' · Automatic lead')}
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

export function FlowEditor({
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
  const enoughModels = draft.selected.length >= (draft.auto || draft.mode === 'single' ? 1 : 2)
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
  const pending = useRef(false)
  useEffect(
    () => () => {
      pending.current = false
    },
    [],
  )
  async function write(remove = false) {
    if (pending.current) return
    try {
      if (remove) return commit(null)
      const id = update ? original.id : crypto.randomUUID()
      const next = configure
        ? snapshotFlow({ ...draft, prompt }, name, id)
        : { ...flow, id, name: name.trim(), prompt, updatedAt: Date.now() }
      pending.current = true
      const { safeToStore } = await import('./privacyGate')
      if (!(await safeToStore(JSON.stringify(next))))
        throw Error(
          t(
            '已暂停保存，请移除凭据并检查本地服务。',
            'Save paused. Remove credentials and check the local service.',
          ),
        )
      if (pending.current) commit(next)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      pending.current = false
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
