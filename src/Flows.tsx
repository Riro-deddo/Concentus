import { t } from './i18n'
import { useEffect, useState } from 'react'
import { flowKey, persistFlows, readFlows, snapshotFlow, type SavedFlow } from '../shared/saved-flows.mjs'
import type { Draft } from './Composer'
import type { ComboSources } from './ComboSettings'
import type { Editor } from './FlowEditor'
import { sources } from './data'
import { Modal } from './ui'
import { onDemand } from './onDemand'

const FlowEditor = onDemand(
  () => import('./FlowEditor').then((m) => m.FlowEditor),
  (content, { close }) => (
    <Modal title={t('常用组合', 'Presets')} close={close}>
      {content}
    </Modal>
  ),
)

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
