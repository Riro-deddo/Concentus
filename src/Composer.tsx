import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, BookmarkPlus, ChevronDown, Plus, Trash2 } from 'lucide-react'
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
import { ModelLogo } from './ModelLogo'
import { policyLabels } from './catalog'
import { callBudgetError, ModeSelect, ModelPicker, Roles } from './TaskControls'

export type Draft = {
  prompt: string
  mode: Mode
  slots: Slot[]
  selected: string[]
  demo: boolean
  compare?: boolean
  lead?: string
  reviewer?: string
  live?: boolean
  rounds?: number
  callBudget?: number
  tokenLimit?: number
}
type Props = {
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
    <Modal title={original ? '模型设置' : '添加模型'} close={close}>
      <label>
        模型来源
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
          {provider === 'pangu' ? '模型部署 ID' : '模型 ID'}
          {fromList(provider) ? (
            <select value={valid ? model : ''} onChange={(e) => setModel(e.target.value)}>
              {!valid && (
                <option value="">{client?.models.length ? '请选择模型' : '请先连接并获取模型'}</option>
              )}
              {client?.models.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              placeholder={isCloud(provider) ? '输入平台提供的模型 ID' : '留空使用客户端默认模型'}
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
      {model && !valid && <p className="error">请选用当前账号支持的模型 ID。</p>}
      {!isWeb(provider) && !fromList(provider) && (
        <>
          <label>
            选模策略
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
              单价上限（美元）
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
                fixed: '始终使用指定的模型 ID。服务商的滚动别名可能更新。',
                latest: '仅在相同渠道和系列中跟随可确认的新版本。请先选定具体模型。',
                smart: '在已配置的云端账号和已登录的官方客户端中选择指数最高的可用候选。',
                value:
                  '按 OpenRouter 每百万输入与每百万输出的合计单价筛选，优先高分。上限不代表实际任务费用。',
                domestic: '只在已配置的国内直连 API 中选择评分最高的候选。',
              }[policy]
            }
          </small>
          {policy !== 'fixed' && <small>执行前会列出最终渠道和模型 ID，确认后生效。</small>}
        </>
      )}
      <p>{sources[provider].hint}</p>
      <div className="line">
        <span className="muted">{client?.detail}</span>
        <button className="text" onClick={() => connect(provider)}>
          管理连接
        </button>
      </div>
      <div className="actions">
        {original && (
          <button className="danger left" onClick={remove}>
            <Trash2 />
            移除
          </button>
        )}
        <button className="outline" onClick={close}>
          取消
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
          {original ? '保存' : '添加并选择'}
        </button>
      </div>
    </Modal>
  )
}

export function Composer({ draft, patch, clients, start, saveFlow, connect, busy, notify, outdated }: Props) {
  const { prompt, mode, slots, selected, demo } = draft
  const slotsById = new Map(slots.map((s) => [s.id, s]))
  const steps = selected.map((id) => slotsById.get(id)!)
  const invalidBudget = !!callBudgetError(draft)
  const [editing, edit] = useState<string | null>(null)
  const [choosing, choose] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const field = input.current!
    field.style.height = 'auto'
    field.style.height = field.scrollHeight + 'px'
  }, [prompt])

  function changeMode(key: Mode | 'compare') {
    const next = key === 'compare' ? 'parallel' : key
    const ids = next === 'single' ? selected.slice(0, 1) : selected.slice()
    const count = next === 'single' ? 1 : 2
    for (const s of slots) {
      if (ids.length >= count) break
      if (!ids.includes(s.id) && (demo || available(clients.find((c) => c.id === s.provider)))) ids.push(s.id)
    }
    patch({
      mode: next,
      selected: ids,
      compare: key === 'compare',
      rounds: draft.rounds ?? defaultRounds,
      live: draft.live ?? true,
    })
  }
  function toggle(id: string) {
    if (mode === 'single') return patch({ selected: [id] })
    if (selected.includes(id)) return patch({ selected: selected.filter((s) => s !== id) })
    patch({ selected: [...selected, id] })
  }
  async function attach(f: File) {
    if (f.size > 48000) return notify('文件过大，请选取所需段落。')
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
      if (!text.trim() || text.includes('\0')) throw Error()
      const next = [input.current?.value, text].filter(Boolean).join('\n\n')
      if (next.length > 12000) return notify('加入文件后将超过 12000 字符，请缩短内容。')
      patch({ prompt: next })
      notify('文本已加入任务，可直接编辑。')
    } catch {
      notify('请添加非空的 UTF-8 文本文件。')
    }
  }

  const action = busy ? '执行中' : demo ? '开始演练' : '开始执行'
  return (
    <div className="task-home">
      <h1>今天想完成什么？</h1>
      {demo && (
        <button className="tag" onClick={() => patch({ demo: false })}>
          离线演练 · 退出
        </button>
      )}
      {outdated && (
        <p className="error" role="alert">
          本机服务仍是旧版，请重新运行新版 start.cmd 以启用协作与接力。
        </p>
      )}
      <div className="composer">
        <textarea
          aria-label="任务描述"
          placeholder="输入任务，或添加文件…"
          rows={1}
          value={prompt}
          maxLength={12000}
          ref={input}
          onChange={(e) => patch({ prompt: e.target.value })}
          onKeyDown={(e) => {
            if (
              e.key !== 'Enter' ||
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              e.shiftKey ||
              e.ctrlKey ||
              e.metaKey ||
              e.altKey
            )
              return
            if (window.matchMedia('(pointer: coarse)').matches) return
            e.preventDefault()
            if (!invalidBudget) start()
          }}
        />
        <div className="compose-tools">
          <input
            type="file"
            accept=".txt,.md,.csv,.json,.log,.yaml,.yml,.ts,.py,.js,.html,text/*"
            hidden
            ref={file}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void attach(f)
              e.target.value = ''
            }}
          />
          <button
            className="attach-text"
            aria-label="添加文本文件"
            title="添加文本文件"
            onClick={() => file.current?.click()}
          >
            <Plus />
          </button>
          <ModeSelect draft={draft} change={changeMode} />
          <button
            className="select-models"
            aria-label={'选择参与模型，已选 ' + steps.length + ' 个'}
            title={steps.map(display).join(' ／ ') || '选择参与模型'}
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
                  ? steps.length + ' 个模型'
                  : '选择模型'}
            </span>
            <ChevronDown className="down" />
          </button>
          {prompt.length >= 10800 && <small className="near-cap">{prompt.length} / 12000</small>}
          <button
            className="save-flow"
            aria-label="保存为常用组合"
            title="保存为常用组合"
            disabled={invalidBudget}
            onClick={saveFlow}
          >
            <BookmarkPlus />
            <span>保存为常用组合</span>
          </button>
          <button
            className="send-task"
            aria-label={action}
            title={action + ' · Enter 发送，Shift+Enter 换行'}
            disabled={busy || !clients.length || invalidBudget}
            onClick={start}
          >
            <ArrowUp />
          </button>
        </div>
      </div>
      <Roles draft={draft} patch={patch} steps={steps} choose={() => choose(true)} />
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
