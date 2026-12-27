import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { Plus, X } from 'lucide-react'
import { api } from './data'
import { t, language } from './i18n'
import { Modal } from './ui'
import { releaseDraft } from './draftStorage'
import type { WorkspaceProps } from './Workspace'
import type { WorkspaceWork } from './pendingWork'
import './workspace-tabs.css'

const slots = [1, 2, 3, 4, 5, 6, 7, 8]
const reviewId = (slot: number) => (slot === 1 ? 'concentus:review' : 'concentus:review:' + slot)

type Seed = { root: string; projectKey?: string }
type State = {
  folder?: Seed & { id: string }
  locked: boolean
  boardBusy: boolean
  hasResult: boolean
}
type Tab = {
  slot: number
  start?: Seed
  busy?: boolean
  pending?: boolean
  draft?: WorkspaceWork
  state?: State
}
export type PanelProps = WorkspaceProps & {
  slot: number
  reviewKey: string
  start?: Seed
  onState: (state: State) => void
}
type Panel = ComponentType<PanelProps>
type Update = (slot: number, patch: Partial<Tab>) => void

// Callbacks must not change when another task reports progress. In particular,
// changing onDraft would unregister and register the editor on every render.
function Mounted({
  Panel,
  tab,
  current,
  update,
  props,
}: {
  Panel: Panel
  tab: Tab
  current: boolean
  update: Update
  props: WorkspaceProps
}) {
  const { slot } = tab
  const onDraft = useCallback((draft?: WorkspaceWork) => update(slot, { draft }), [slot, update])
  const onBusy = useCallback((busy: boolean) => update(slot, { busy }), [slot, update])
  const onPending = useCallback((pending: boolean) => update(slot, { pending }), [slot, update])
  const onState = useCallback((state: State) => update(slot, { state }), [slot, update])
  return (
    <div hidden={!current} data-workspace-slot={slot}>
      <Panel
        {...props}
        visible={current && props.visible}
        entry={current ? props.entry : undefined}
        locateFile={current ? props.locateFile : undefined}
        slot={slot}
        reviewKey={reviewId(slot)}
        start={tab.start}
        onDraft={onDraft}
        onBusy={onBusy}
        onPending={onPending}
        onState={onState}
      />
    </div>
  )
}

function initial(): Tab[] {
  try {
    const reviews = slots.filter((n) => sessionStorage.getItem(reviewId(n)))
    if (reviews.length) return reviews.map((slot) => ({ slot }))
  } catch {
    // The in-memory editor works without browser storage.
  }
  return [{ slot: 1 }]
}

export function WorkspaceTabs({ Panel, ...props }: WorkspaceProps & { Panel: Panel }) {
  const [tabs, setTabs] = useState(initial)
  const [selected, select] = useState(tabs[0].slot)
  const [closeSlot, confirm] = useState<number>()
  const current = tabs.find((tab) => tab.slot === selected)!
  const next = slots.find((n) => !tabs.some(({ slot }) => slot === n))
  const locked = (tab: Tab) => !!(tab.busy || tab.pending || tab.state?.locked)
  const busy = tabs.some((tab) => tab.busy)
  const pending = tabs.some((tab) => tab.pending)
  const update = useCallback<Update>((slot, patch) => {
    setTabs((all) => {
      const prior = all.find((tab) => tab.slot === slot)
      if (!prior || Object.entries(patch).every(([k, v]) => prior[k as keyof Tab] === v)) return all
      return all.map((tab) => (tab.slot === slot ? { ...tab, ...patch } : tab))
    })
  }, [])
  useLayoutEffect(() => props.onBusy?.(busy), [busy, props.onBusy])
  useLayoutEffect(() => props.onPending?.(pending), [pending, props.onPending])
  useLayoutEffect(() => {
    const work = tabs.flatMap(({ slot, draft, pending }) =>
      draft
        ? [
            {
              ...draft,
              slot,
              pending: !!pending,
              activate: () => select(slot),
            },
          ]
        : [],
    )
    const active = work.find((w) => w.slot === selected)
    props.onDraft?.(
      active && {
        ...active,
        tabs: work,
        task: work.some((w) => w.task),
        memory: work.some((w) => w.memory),
      },
    )
  }, [tabs, selected, props.onDraft])
  useEffect(() => {
    function focus() {
      const target = current.pending ? current : tabs.find((tab) => tab.pending)
      if (!target) return
      select(target.slot)
      requestAnimationFrame(() => {
        document
          .querySelector('[data-workspace-slot="' + target.slot + '"] .ws-result')
          ?.scrollIntoView({ block: 'center' })
      })
    }
    window.addEventListener('concentus:review-open', focus)
    return () => window.removeEventListener('concentus:review-open', focus)
  }, [current, tabs])
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = strip.current
    const item = el?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!el || !item) return
    const view = el.getBoundingClientRect()
    const tab = item.getBoundingClientRect()
    if (tab.right > view.right) el.scrollLeft += tab.right - view.right
    else if (tab.left < view.left) el.scrollLeft -= view.left - tab.left
  }, [selected, props.visible])
  function add() {
    if (!next || !props.multitask) return
    const source = current.state?.folder
    const start = source && { root: source.root, projectKey: source.projectKey }
    setTabs([...tabs, { slot: next, start }])
    select(next)
  }
  function close(tab: Tab) {
    if (locked(tab) || tabs.length === 1) return
    const others = tabs.filter((t) => t !== tab)
    if (tab.slot === selected) select(others.at(-1)!.slot)
    setTabs(others)
    confirm(undefined)
    if (tab.draft?.task && tab.draft.draftId) releaseDraft(tab.draft.draftId)
    if (tab.state?.folder)
      void api('workspace', { action: 'close', id: tab.state.folder.id, language: language() }).catch(
        () => {},
      )
  }
  const closing = tabs.find((tab) => tab.slot === closeSlot)
  const addTitle = next
    ? t('新建工作区任务', 'New workspace task')
    : t(
        '最多打开 8 个工作区任务，请先关闭一个。',
        'Close a workspace task to open another. Up to 8 can be open.',
      )
  return (
    <>
      {(props.multitask || tabs.length > 1) && (
        <div className="ws-tasks" role="group" aria-label={t('工作区任务切换', 'Workspace tasks')}>
          <div className="ws-task-list" ref={strip}>
            {tabs.map((tab) => {
              const folder = tab.state?.folder?.root.split(/[\\/]/).pop()
              const label = '#' + tab.slot + ' ' + (folder || t('新任务', 'New task'))
              const status = tab.busy
                ? t('执行中', 'Running')
                : tab.pending
                  ? t('待审', 'Review')
                  : tab.state?.hasResult
                    ? t('已完成', 'Done')
                    : ''
              return (
                <button
                  key={tab.slot}
                  className="ws-task-select"
                  type="button"
                  aria-pressed={selected === tab.slot}
                  title={label}
                  disabled={!!current.state?.boardBusy}
                  onClick={() => select(tab.slot)}
                >
                  <span>{label}</span>
                  {status && <small aria-live="polite">{status}</small>}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="ws-task-new outline"
            title={addTitle}
            aria-label={addTitle}
            disabled={!next || !props.multitask || !!current.state?.boardBusy}
            onClick={add}
          >
            <Plus aria-hidden />
            {t('新任务', 'New task')}
          </button>
          {tabs.length > 1 && (
            <button
              type="button"
              className="ws-task-close text"
              title={t('关闭当前工作区任务', 'Close current workspace task')}
              aria-label={t('关闭当前工作区任务', 'Close current workspace task')}
              disabled={locked(current)}
              onClick={() =>
                current.draft?.task || current.draft?.memory || current.state?.hasResult
                  ? confirm(current.slot)
                  : close(current)
              }
            >
              <X aria-hidden />
            </button>
          )}
        </div>
      )}
      {tabs.map((tab) => (
        <Mounted
          key={tab.slot}
          tab={tab}
          Panel={Panel}
          current={tab === current}
          update={update}
          props={props}
        />
      ))}
      {closing && props.visible && (
        <Modal title={t('关闭工作区任务？', 'Close workspace task?')} close={() => confirm(undefined)}>
          <p>
            {t(
              '将清除该页的输入、文件选择、未保存的笔记和撤销记录。不会修改项目文件或其他任务。',
              'Clear this task’s draft, selected files, unsaved notes and undo history. Project files and other tasks stay unchanged.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => confirm(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button className="primary" disabled={locked(closing)} onClick={() => close(closing)}>
              {t('关闭此任务', 'Close this task')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
