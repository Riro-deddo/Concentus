import { useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  CornerDownLeft,
  Paperclip,
  Play,
  Plus,
  Trash2,
} from 'lucide-react'
import {
  available,
  display,
  fallback,
  fromList,
  isCloud,
  isWeb,
  labels,
  modes,
  rankedModel,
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
import { ModeIcon, Preview } from './Preview'

export type Draft = { prompt: string; mode: Mode; slots: Slot[]; selected: string[]; demo: boolean }
type Props = {
  draft: Draft
  patch: (data: Partial<Draft>) => void
  clients: Client[]
  start: () => void
  connect: (provider?: Provider) => void
  busy: boolean
  notify: (msg: string) => void
}
const captions = {
  single: '使用单个模型独立完成任务',
  parallel: '多个模型并行执行并对比结果',
  relay: '多个模型按顺序协作完成任务',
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
              ...(original ? { ...original, provider, model: model.trim() } : slot(provider, model.trim())),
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

export function Composer({ draft, patch, clients, start, connect, busy, notify }: Props) {
  const { prompt, mode, slots, selected, demo } = draft
  const steps = selected.map((id) => slots.find((s) => s.id === id)!)
  const [editing, edit] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  function changeMode(next: Mode) {
    let ids = selected.slice()
    if (next === 'single') ids = ids.slice(0, 1)
    else if (mode === 'single')
      ids.push(
        ...slots
          .filter(
            (s) =>
              !ids.includes(s.id) &&
              (demo || (!isWeb(s.provider) && available(clients.find((c) => c.id === s.provider)))),
          )
          .slice(0, 2 - ids.length)
          .map((s) => s.id),
      )
    patch({ mode: next, selected: ids })
  }
  function toggle(id: string) {
    if (mode === 'single') return patch({ selected: [id] })
    if (selected.includes(id)) return patch({ selected: selected.filter((s) => s !== id) })
    if (selected.length >= 6) return notify('一次最多选择 6 个模型。')
    patch({ selected: [...selected, id] })
  }
  function move(i: number, shift: number) {
    const ids = [...selected]
    ids.splice(i + shift, 0, ids.splice(i, 1)[0])
    patch({ selected: ids })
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
  return (
    <>
      <div className="line">
        <h1>新建任务</h1>
        {demo && (
          <button className="tag" onClick={() => patch({ demo: false })}>
            离线演练 · 退出
          </button>
        )}
      </div>
      <div className="composer">
        <textarea
          aria-label="任务描述"
          placeholder="输入任务描述，或从左侧选择模板…"
          value={prompt}
          maxLength={12000}
          ref={input}
          onChange={(e) => patch({ prompt: e.target.value })}
        />
        <div className="line">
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
          <button onClick={() => file.current?.click()}>
            <Paperclip />
            添加文本文件
          </button>
          <span className="muted">{prompt.length} / 12000</span>
        </div>
      </div>
      <section>
        <h2>执行模式</h2>
        <div className="choices">
          {modes.map((key) => (
            <button key={key} className="choice" aria-pressed={mode === key} onClick={() => changeMode(key)}>
              <ModeIcon mode={key} />
              <span>
                <strong>{labels[key]}</strong>
                <small>{captions[key]}</small>
              </span>
              {mode === key && (
                <i className="tick">
                  <Check />
                </i>
              )}
            </button>
          ))}
        </div>
      </section>
      <section>
        <div className="line">
          <h2>
            参与模型 <span>已选 {steps.length}</span>
          </h2>
          <div className="model-links">
            <button className="text" onClick={() => connect()}>
              <ChartNoAxesColumn />
              Top 30
            </button>
            <button className="text" disabled={!clients.length} onClick={() => edit('new')}>
              <Plus />
              添加模型
            </button>
          </div>
        </div>
        <div className="choices slots">
          {slots.map((s) => {
            const checked = selected.includes(s.id)
            const client = clients.find((c) => c.id === s.provider)
            const ranked = rankedModel(s)
            const label = ranked
              ? sources[s.provider].name + (!available(client) ? ' · 待连接' : '')
              : isWeb(s.provider)
                ? s.provider === 'museManual'
                  ? '在 Muse Code 发送'
                  : '在官网发送'
                : s.model ||
                  (available(client) || demo ? '默认模型' : client?.status === 'login' ? '待登录' : '未连接')
            return (
              <div className={'slot' + (checked ? ' checked' : '')} key={s.id}>
                <button
                  className="pick"
                  aria-label={'选择 ' + display(s)}
                  aria-pressed={checked}
                  onClick={() => toggle(s.id)}
                >
                  <ModelLogo model={s} />
                  <strong title={display(s)}>{ranked?.name || sources[s.provider].name}</strong>
                  <i className="box">{checked && <Check />}</i>
                </button>
                <button
                  className="config"
                  onClick={() => edit(s.id)}
                  aria-label={'设置 ' + display(s)}
                  title={label}
                >
                  <span>{s.policy && s.policy !== 'fixed' ? policyLabels[s.policy] : label}</span>
                  <ChevronDown />
                </button>
              </div>
            )
          })}
          {!slots.length && (
            <p className="muted">{clients.length ? '点击“添加模型”选择客户端。' : '正在检测本机客户端…'}</p>
          )}
        </div>
      </section>
      {mode === 'relay' && steps.length > 0 && (
        <section className="roles">
          <h2>接力顺序与要求</h2>
          {steps.map((s, i) => (
            <div key={s.id} className="step">
              <b title={display(s)}>
                {i + 1}. {modelName(s)}
              </b>
              <textarea
                rows={1}
                maxLength={1000}
                aria-label={'第 ' + (i + 1) + ' 步要求'}
                value={s.instruction}
                placeholder={fallback(i, steps.length)}
                onChange={(e) =>
                  patch({ slots: slots.map((t) => (t === s ? { ...s, instruction: e.target.value } : t)) })
                }
              />
              <button aria-label="上移" className="icon" disabled={!i} onClick={() => move(i, -1)}>
                <ArrowUp />
              </button>
              <button
                aria-label="下移"
                className="icon"
                disabled={i === steps.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </button>
            </div>
          ))}
          <small>每一步都会收到原始任务、本步要求和上一棒的答案。留空将使用灰色提示中的要求。</small>
        </section>
      )}
      <Preview mode={mode} steps={steps} />
      <div className="actions run">
        <kbd>
          Ctrl <CornerDownLeft />
        </kbd>
        <button className="primary" disabled={busy || !clients.length} onClick={start}>
          <Play fill="currentColor" />
          {busy ? '执行中' : demo ? '开始演练' : '开始执行'}
        </button>
      </div>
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
              if (selected.length >= 6) return notify('最多选择 6 个模型，请先取消一个。')
              patch({ slots: [...slots, s], selected: mode === 'single' ? [s.id] : [...selected, s.id] })
            } else patch({ slots: slots.map((t) => (t.id === editing ? s : t)) })
            edit(null)
          }}
        />
      )}
    </>
  )
}
