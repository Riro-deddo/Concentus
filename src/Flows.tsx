import { useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { flowKey, persistFlows, readFlows, snapshotFlow, type SavedFlow } from '../shared/saved-flows.mjs'
import type { Draft } from './Composer'
import { policyLabels } from './catalog'
import { labels, modelName, sources } from './data'
import { Modal } from './ui'

type Editor = {
  flow: SavedFlow
  original?: SavedFlow
  manage?: boolean
  onSaved?: (flow: SavedFlow) => void
}

function Summary({ flow }: { flow: SavedFlow }) {
  const names = flow.steps.map((s) => modelName({ ...s, instruction: '' }))
  const team = flow.mode === 'parallel' && !flow.compare
  return (
    <div className="flow-summary">
      <b>{team ? '并行协作' : labels[flow.mode]}</b>
      {flow.demo && ' · 离线演练'}
      {flow.tokenLimit && ' · 每棒 ' + flow.tokenLimit.toLocaleString('zh-CN') + ' Token'}
      {flow.steps.map((s, i) => (
        <div key={i}>
          <span>
            {flow.mode === 'relay' && i + 1 + '. '}
            {names[i]}
            {names[i] !== sources[s.provider].name && ' · ' + sources[s.provider].name}
            {s.policy && s.policy !== 'fixed' && ' · ' + policyLabels[s.policy]}
            {s.policy === 'value' && ' ≤ $' + s.budget}
          </span>
          {team && flow.lead === i && <strong>主模型</strong>}
          {team && (flow.reviewer ?? flow.lead) === i && <strong>检验</strong>}
        </div>
      ))}
    </div>
  )
}

function FlowEditor({
  editor,
  close,
  commit,
}: {
  editor: Editor
  close: () => void
  commit: (next: SavedFlow | null) => void
}) {
  const { flow, original, manage } = editor
  const [name, setName] = useState(original?.name ?? '')
  const [prompt, setPrompt] = useState(flow.prompt)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const update = original && (manage || name.trim() === original.name)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [removing])
  function write(next: SavedFlow | null) {
    try {
      commit(next)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  if (removing)
    return (
      <Modal title="删除工作流？" close={close}>
        <p>将从此浏览器移除「{flow.name}」。已执行的任务和历史记录会保留。</p>
        {error && (
          <p role="alert" className="error">
            {error}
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
            取消
          </button>
          <button className="outline danger" onClick={() => write(null)}>
            确认删除
          </button>
        </div>
      </Modal>
    )
  return (
    <Modal title={manage ? '管理工作流' : '保存为工作流'} close={close}>
      <form
        className="flow-editor"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          write({
            ...flow,
            id: update ? original.id : crypto.randomUUID(),
            name: name.trim(),
            prompt,
            updatedAt: Date.now(),
          })
        }}
      >
        <label>
          工作流名称
          <input
            ref={field}
            required
            maxLength={48}
            value={name}
            autoComplete="off"
            placeholder="例如，周报审阅"
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
          />
        </label>
        {original && !manage && <small>沿用原名会更新工作流，换个名称可保存为副本。</small>}
        <label>
          提示词 <span>可选</span>
          <textarea
            rows={4}
            maxLength={12000}
            value={prompt}
            placeholder="留空只保存模型配置"
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
        <Summary flow={flow} />
        <small>
          {manage
            ? '如需调整模型，请在任务页修改后用原名保存。'
            : '仅保存在此浏览器。保存前可移除附件原文等敏感内容。'}
        </small>
        {error && (
          <p role="alert" className="error">
            {error}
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
              删除
            </button>
          )}
          <button type="button" className="outline" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={!name.trim()} type="submit">
            {manage ? '保存修改' : update ? '更新工作流' : original ? '另存为副本' : '保存'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function useFlowLibrary(notify: (message: string) => void) {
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
      const flow = snapshotFlow(draft, original?.name ?? '新工作流', original?.id)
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
      throw Error('工作流已在其他页面更改，请关闭后重新打开。')
    const others = latest.filter((f) => !replacing || f.id !== original.id)
    if (next && others.some((f) => f.name.toLowerCase() === next.name.toLowerCase()))
      throw Error('已有同名工作流，请换个名称。')
    const updated = next ? [next, ...others] : others
    try {
      persistFlows(updated)
    } catch {
      throw Error('浏览器无法保存更改，请检查本地存储权限与剩余空间。')
    }
    setFlows(updated)
    setEditor(undefined)
    if (next) editor.onSaved?.(next)
    notify(next ? (replacing ? '已更新工作流' : '已保存到侧栏「工作流」') : '已删除工作流')
  }
  return {
    flows,
    saveFlow,
    manage: (flow: SavedFlow, onSaved?: Editor['onSaved']) =>
      setEditor({ flow, original: flow, manage: true, onSaved }),
    dialog: editor && <FlowEditor editor={editor} close={() => setEditor(undefined)} commit={commit} />,
  }
}
