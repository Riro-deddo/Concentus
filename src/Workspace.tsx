import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceWork } from './pendingWork'
import { usePrivacyRevision } from './privacySession'
import {
  ArrowUp,
  FileSearch,
  FileText,
  FolderOpen,
  MessagesSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  SquareTerminal,
} from 'lucide-react'
import { diffLines } from 'diff'
import { useQuoteTarget } from './BrowserQuote'
import {
  draftChanged,
  saveCheckedDraft,
  dropLocalDraft,
  readLocalDraft,
  releaseDraft,
  saveLocalDraft,
  useDraftPreference,
} from './draftStorage'
import { workspacePolicy, type WorkspaceSpeed } from '../shared/workspace-speed.mjs'
import { api, type Client } from './data'
import { language, t } from './i18n'
import { Modal } from './ui'
import { ProjectMemory, useProjectMemory, type TaskStats } from './ProjectMemory'
import {
  memberName,
  ModelProgress,
  ModelReports,
  useWorkspaceModels,
  WorkspaceModels,
} from './WorkspaceModels'
import { runWorkspace, workspaceProgress, type WorkspaceResult } from './workspaceRun'
import type { Item } from './catalog'
import { BudgetControls, BudgetReport } from './BudgetControls'
import { WorkspaceContext } from './WorkspaceContext'
import { PrivacyPreview } from './PrivacyPreview'
import { maskCredentials } from '../shared/privacy-review.mjs'
import { useWorkspacePlan, type WorkspaceExport } from './useWorkspacePlan'
import WorkspaceVerify, { type Verification } from './WorkspaceVerify'
import WorkspaceSnapshots from './WorkspaceSnapshots'
import { WorkspaceSteps, WorkspaceSuggestions, type Suggestions } from './WorkspaceSuggestions'
import type { BudgetLimits, BudgetSummary } from '../shared/budget-controls.mjs'
import { normalizeContext, type ContextOptions } from '../shared/context-plan.mjs'
import './workspace.css'
import { WorkspaceTabs, type PanelProps } from './WorkspaceTabs'
import { onDemand } from './onDemand'

const Board = onDemand(() => import('./Board').then((m) => m.Board))

declare global {
  interface Window {
    concentusHomeFiles?: (since?: string) => { revision: string; paths: string[]; truncated: boolean }
  }
}

export type WorkspaceProps = {
  multitask?: boolean
  locateFile?: React.RefObject<((path: string, revision: string, all: boolean) => boolean) | null>
  entry?: { id: string; prompt: string; pick: boolean; decision?: boolean }
  onEntry?: (id: string) => void
  tools?: (prompt: string, append: (text: string) => void) => React.ReactNode
  onFiles?: (files: File[], append: (text: string) => void, prompt: string) => void
  visible: boolean
  items?: Item[]
  previewSupported: boolean
  clients: Client[]
  busy: boolean
  connect: () => void
  onBusy?: (busy: boolean) => void
  onPending?: (pending: boolean) => void
  onDraft?: (work?: WorkspaceWork) => void
}
type Props = WorkspaceProps
type Folder = {
  exports?: WorkspaceExport[]
  smartFiles?: boolean
  collaborationBoard?: boolean
  id: string
  receipts?: boolean
  canSnapshot?: boolean
  projectKey?: string
  canPark?: boolean
  root: string
  files: string[]
  truncated: boolean
}
function exportLabel(kind: WorkspaceExport['kind']) {
  return {
    history: t('历史备份', 'History backup'),
    isolated: t('隔离记录', 'Isolated records'),
    diagnostics: t('诊断报告', 'Diagnostic report'),
    task: t('任务导出', 'Task export'),
  }[kind]
}
type Result = WorkspaceResult & { stats: TaskStats }
type Recovery = {
  folder: Folder
  savedTicket?: string
  result: Result
  selected: string[]
  context?: ContextOptions
  limits?: BudgetLimits
  conflict: boolean
  parked?: boolean
}
type ReviewRef = { id: string; token: string; receiptId?: string; progressTime?: number; operation?: string }
type RecoveredOperation = {
  operation: 'undo' | 'snapshot-restore' | 'snapshot-delete' | 'discard'
  folder: Folder
  stats?: TaskStats
  count?: number
}
function activeReview(reviewKey: string): ReviewRef | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(reviewKey) || 'null')
    if (typeof value?.id === 'string' && typeof value?.token === 'string') return value
  } catch {
    /* Storage is optional. */
  }
}
type Change = Result['changes'][number]
type ConsoleResult = { command: string; output: string; exitCode: number | null }
type Command = { path: string; paths: string[]; kind: string }
type Confirmation = {
  title: string
  message: string
  label: string
  details: string[]
  privacyKey?: string
  reviewOnly?: boolean
  accept: () => void
}

function testCommand(root: string, selected: string[], changes: Change[]): Command | undefined {
  const files = new Set(selected)
  for (const { path, after } of changes) {
    if (after === null) files.delete(path)
    else files.add(path)
  }
  const tests = changes.filter((c) => c.after !== null && /\.(test|spec)\.[cm]?js$/i.test(c.path))
  if (tests.length !== 1 || /[*?,]/.test(root)) return
  const path = tests[0].path
  files.delete(path)
  const paths = [...files].filter((p) => /\.(?:[cm]?js|json)$/i.test(p))
  if (paths.length >= 32 || [path, ...paths].some((p) => /[*,?\[\]{}]/.test(p))) return
  return { path, paths, kind: 'test' }
}

function commandDetails({ kind, path, paths }: Command) {
  const entry = './' + path
  return [
    'node ' +
      (kind === 'check' ? '--check ' : kind === 'test' ? '--test ' : '') +
      (/\s/.test(entry) ? JSON.stringify(entry) : entry),
    ...(paths.length ? ['', t('可读取的依赖', 'Readable dependencies'), ...paths] : []),
  ]
}

const commandWarning = () =>
  t(
    '仅运行可信代码。网络未隔离，命令产生的副作用无法撤销。运行上限 15 秒。',
    'Run trusted code only. Network access is not isolated. Side effects cannot be undone. Time limit 15 seconds.',
  )

function useWarmModel(id?: string, model?: string) {
  useEffect(() => {
    if (!id || !model) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void api('workspace', { action: 'warm', id, language: language(), model }, controller.signal).catch(
        () => {},
      ) // Best effort. Loading a model must never block a task.
    }, 400)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [id, model])
}

function Changes({ changes }: { changes: Change[] }) {
  const diffs = useMemo(
    () =>
      changes.map(({ before, after }) =>
        diffLines(before ?? '', after ?? '', { maxEditLength: 500, timeout: 20 }),
      ),
    [changes],
  )
  return changes.map(({ path, before, after }, i) => (
    <details className="ws-diff" key={path} open={i === 0}>
      <summary>
        {path}{' '}
        <small>
          {before === null ? t('新增', 'New') : after === null ? t('删除', 'Deleted') : t('修改', 'Modified')}
        </small>
      </summary>
      <pre>
        {diffs[i]?.map(({ value, added, removed }, index) => {
          const Tag = added ? 'ins' : removed ? 'del' : 'span'
          return <Tag key={index}>{value}</Tag>
        }) ?? (
          <>
            <del>{before}</del>
            <ins>{after}</ins>
          </>
        )}
      </pre>
    </details>
  ))
}

export default function Workspace(props: Props) {
  return <WorkspaceTabs Panel={WorkspacePanel} {...props} />
}

function WorkspacePanel({
  multitask,
  slot,
  start,
  reviewKey,
  onState,
  locateFile,
  entry,
  onEntry,
  tools,
  onFiles,
  visible: pageVisible,
  clients,
  busy,
  connect,
  onBusy,
  onPending,
  onDraft,
  items,
  previewSupported,
}: PanelProps) {
  const suffix = slot === 1 ? '' : ':' + slot
  const storage = (kind: 'workspace' | 'proposal', project?: string) => kind + ':' + project + suffix
  const [folder, setFolder] = useState<Folder>()
  const [suggestions, setSuggestions] = useState<Suggestions>()
  const [carry, setCarry] = useState<Props['entry']>()
  const received = useRef('')
  const [boardOpen, setBoardOpen] = useState(false)
  const [boardBusy, setBoardBusy] = useState(false)
  const onBoardBusy = (value: boolean) => {
    setBoardBusy(value)
    onBusy?.(value)
  }
  useEffect(() => {
    if (!pageVisible && boardOpen) setBoardOpen(false)
    if ((!pageVisible || !boardOpen) && boardBusy) {
      setBoardBusy(false)
      onBusy?.(false)
    }
  }, [pageVisible, boardOpen, boardBusy, onBusy])
  const [path, setPath] = useState(start?.root ?? '')
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [approvedFiles, setApprovedFiles] = useState<{ stamp: string; paths: string[] }>()
  const [context, setContext] = useState<ContextOptions>({ mode: 'smart' })
  const [limits, setLimits] = useState<BudgetLimits>()
  const [exposure, setExposure] = useState<BudgetSummary>()
  const [queuePosition, setQueuePosition] = useState(0)
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<{ path: string; content: string }>()
  const [prompt, setPrompt] = useState('')
  const drafts = useDraftPreference()
  const [ticket, setTicket] = useState<string>()
  const [conflict, setConflict] = useState(false)
  const [restoring, setRestoring] = useState(() => activeReview(reviewKey))
  const [unavailable, setUnavailable] = useState<ReviewRef>()
  const restored = useRef(false)
  function changePrompt(next: string, projectKey = folder?.projectKey) {
    draftChanged()
    setPrompt(next)
    if (!projectKey || !drafts) return
    const key = storage('workspace', projectKey)
    if (!next) releaseDraft(key)
    else void saveCheckedDraft(key, next)
  }
  const [mode, setMode] = useState('review')
  const [speed, setSpeed] = useState<WorkspaceSpeed>('balanced')
  const [testAfterApply, setTestAfterApply] = useState(false)
  const models = useWorkspaceModels(clients)
  const { steps, team, ready } = models
  const memory = useProjectMemory(folder?.projectKey, steps)

  const overLimit = memory.shared && memory.record.notes.length + prompt.length > 12000
  const editor = useRef<HTMLTextAreaElement>(null)
  useQuoteTarget(editor, {
    label: t('工作区任务', 'Workspace task'),
    insert: changePrompt,
    limit: 12000 - (memory.shared ? memory.record.notes.length : 0),
  })
  const [progress, setProgress] = useState(workspaceProgress)
  const [retryingReview, setRetryingReview] = useState(false)
  const [result, showResult] = useState<Result>()
  const [expiry, setExpiry] = useState<'soon' | 'expired'>()
  const [previousDiff, setPreviousDiff] = useState<Change[]>()
  const [restoredFiles, setRestoredFiles] = useState<number>()
  function setResult(next?: Result, current = folder) {
    setExpiry(undefined)
    showResult(next)
    onPending?.(next?.status === 'pending')
    if (next?.status !== 'pending') {
      setConflict(false)
      restored.current = false
    }
    try {
      if (next?.status === 'pending' && current && next.token) {
        sessionStorage.setItem(reviewKey, JSON.stringify({ id: current.id, token: next.token }))
      } else sessionStorage.removeItem(reviewKey)
    } catch {
      /* Keep the in-memory review accessible. */
    }
  }
  const [undo, setUndo] = useState<Result>()
  const [kind, setKind] = useState('check')
  const [script, setScript] = useState('')
  const [output, setOutput] = useState<ConsoleResult>()
  const [confirm, setConfirm] = useState<Confirmation>()
  const [operation, setOperation] = useState('')
  const [reconciling, setReconciling] = useState(false)
  const lookup = useRef<AbortController | null>(null)
  const pausedLookup = useRef(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const pending = result?.status === 'pending'
  const expired = pending && expiry === 'expired'
  const locked = !!operation || busy || !!restoring || !!unavailable?.receiptId
  const closeLocked = locked || pending || boardBusy || memory.checking
  const hasResult = !!(result || undo || output || carry)
  useLayoutEffect(() => {
    onState({ folder, locked: closeLocked, boardBusy, hasResult })
  }, [folder, closeLocked, boardBusy, hasResult, onState])
  const taskDraft = !!prompt.trim() || selected.length > 0
  const noteDraft = memory.draft?.notes !== memory.draft?.previous
  const [notesBlocked, blockNotes] = useState(false)
  useEffect(() => {
    if (!noteDraft) blockNotes(false)
  }, [noteDraft])
  const draftActions = useRef<WorkspaceWork | null>(null)
  useLayoutEffect(() => {
    draftActions.current = {
      task: taskDraft,
      memory: noteDraft,
      key: folder?.projectKey,
      open(type) {
        setBoardOpen(type === 'board')
        if (type === 'memory') memory.fold(false)
        if (type === 'task') requestAnimationFrame(() => editor.current?.focus())
      },
      remove(type) {
        if (locked || pending || memory.checking) return
        if (type === 'memory') memory.edit(undefined)
        else {
          changePrompt('')
          setSelected([])
        }
      },
      text: (type) => (type === 'task' ? prompt : memory.draft?.notes),
    }
  })
  useLayoutEffect(() => {
    if (taskDraft || noteDraft) draftChanged()
    onDraft?.({
      key: folder?.projectKey,
      draftId: folder?.projectKey ? storage('workspace', folder.projectKey) : undefined,
      files: selected.length,
      task: taskDraft,
      memory: noteDraft,
      open: (type) => draftActions.current?.open(type),
      remove: (type) => draftActions.current?.remove(type),
      text: (type) => draftActions.current?.text(type),
    })
    return () => onDraft?.()
  }, [onDraft, folder?.projectKey, taskDraft, noteDraft, selected.length])
  // A file reader may finish after further typing, a review, or a project
  // switch. Never append to the previous render's text or to another folder.
  const latest = useRef({ prompt, id: folder?.id, limit: 12000, editable: false })
  useLayoutEffect(() => {
    latest.current = {
      prompt,
      id: folder?.id,
      limit: 12000 - (memory.shared ? memory.record.notes.length : 0),
      editable: pageVisible && !locked && !pending && !boardOpen && !editing,
    }
  })
  function appendText(text: string) {
    const state = latest.current
    if (!text.trim()) return
    if (!state.editable || !folder || state.id !== folder.id || controller.current) {
      setError(t('工作区已变更，未插入内容。', 'Workspace changed. Nothing was inserted.'))
      return
    }
    const next = state.prompt ? state.prompt + '\n\n' + text : text
    if (next.length > state.limit) {
      setError(
        t(
          '合计超过 12,000 个字符，请缩短任务或附件。',
          'Over 12,000 characters. Shorten the task or attachment.',
        ),
      )
      return
    }
    state.prompt = next
    setError('')
    changePrompt(next)
  }
  // Read the server's remaining lease without extending it. Sleeping tabs
  // recheck when foregrounded. A transient network error never discards work.
  useEffect(() => {
    const id = folder?.id
    const token = result?.token
    if (!pending || !id || !token || locked || expired) return
    const abort = new AbortController()
    const warning = 5 * 60_000
    let timer = 0
    let checking = false
    function schedule(delay: number) {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void check(), delay)
    }
    async function check() {
      if (checking || abort.signal.aborted) return
      checking = true
      try {
        const response = await api(
          'workspace',
          { action: 'review-time', id, token, language: language() },
          abort.signal,
        )
        const { remainingMs } = await response.json()
        if (abort.signal.aborted || !Number.isFinite(remainingMs)) return
        if (remainingMs <= 0) {
          setExpiry('expired')
          setConfirm(undefined)
          return
        }
        setExpiry(remainingMs <= warning ? 'soon' : undefined)
        schedule(remainingMs > warning ? remainingMs - warning : remainingMs)
      } catch {
        if (!abort.signal.aborted) schedule(30_000)
      } finally {
        checking = false
      }
    }
    const resume = () => {
      if (!document.hidden) void check()
    }
    schedule(0)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    return () => {
      abort.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
    }
  }, [folder?.id, pending, result?.token, locked, expired, error])
  const allocation = normalizeContext(context, selected, steps)
  const sharedPaths = selected.filter((path) => !allocation.excluded?.includes(path))
  const task = { prompt, paths: selected, mode, speed, steps, team, context: allocation, limits }
  const reviewerReady = !!team && !!steps[team.reviewer] && !models.missing.includes(steps[team.reviewer])
  const confirmReady = confirm?.reviewOnly ? reviewerReady : ready
  const preflight = useWorkspacePlan(
    pageVisible &&
      previewSupported &&
      folder &&
      (ready || reviewerReady) &&
      !locked &&
      !pending &&
      !overLimit &&
      !!prompt.trim()
      ? {
          ...task,
          id: folder.id,
          memory: memory.shared ? { projectKey: folder.projectKey, notes: memory.record.notes } : undefined,
        }
      : undefined,
  )
  const approved = preflight.plan
  const privacyRevision = usePrivacyRevision()
  const privacyKey = JSON.stringify([approved?.stamp, privacyRevision, approved?.retryReview?.token])
  const allowed = approved && approvedFiles?.stamp === privacyKey ? approvedFiles.paths : []
  const [checkedKey, setCheckedKey] = useState<string>()
  const onChecked = useCallback((ok: boolean) => setCheckedKey(ok ? privacyKey : undefined), [privacyKey])
  const blocked =
    !previewSupported ||
    !approved ||
    checkedKey !== privacyKey ||
    approved.exports?.some((file) => !allowed.includes(file.path))
  const lastPrivacyRevision = useRef(privacyRevision)
  useLayoutEffect(() => {
    if (lastPrivacyRevision.current !== privacyRevision) {
      lastPrivacyRevision.current = privacyRevision
      preflight.retry()
    }
  }, [privacyRevision])
  useEffect(() => {
    setApprovedFiles(undefined)
  }, [privacyKey])
  const exportNames = useMemo(
    () => new Map(folder?.exports?.map(({ path, kind }) => [path, kind])),
    [folder?.exports],
  )
  const test =
    folder && pending && !expired && !result.verification && mode === 'review'
      ? testCommand(folder.root, sharedPaths, result.changes)
      : undefined
  const policy = workspacePolicy({ speed, steps, paths: sharedPaths, prompt, mode })
  const local = steps.find((m) => m.provider === 'ollama')
  useWarmModel(folder?.id, local && !models.missing.includes(local) ? local.model : undefined)
  const scripts = folder?.files.filter((p) => /\.[cm]?js$/i.test(p)) ?? []
  const file = scripts.includes(script)
    ? script
    : (scripts.find((p) => selected.includes(p)) ?? scripts[0] ?? '')
  // Match the same ordered path fragments as the new tab, including Windows separators.
  const visible = useMemo(() => {
    const paths = folder?.files ?? []
    if (!query.trim()) return paths
    const terms = query.trim().toLowerCase().replaceAll('\\', '/').split(/\s+/)
    return paths.filter((p) => {
      const path = p.toLowerCase()
      let start = 0
      for (const term of terms) {
        const at = path.indexOf(term, start)
        if (at < 0) return false
        start = at + term.length
      }
      return true
    })
  }, [folder?.files, query])
  const fileList = useRef<HTMLDivElement>(null)
  const fileFilter = useRef<HTMLInputElement>(null)
  const listing = useRef<{ id: string; revision: string; paths: string[]; truncated: boolean } | undefined>(
    undefined,
  )
  useLayoutEffect(() => {
    if (!folder || !locateFile) {
      listing.current = undefined
      return
    }
    // The workspace service has already excluded private and ineligible files.
    // Share only the current list of relative names. No scan, read or selection.
    const paths = folder.files
      .filter((p) => !exportNames.has(p))
      .slice(0, 500)
      .filter((p) => p.length <= 240 && !/[:\\\x00-\x1f]|(?:^|\/)(?:\.|\/|$)/.test(p))
    // Opaque, per-open stamps. Never hand the project key, folder handle or root to the browser.
    const previous = listing.current
    const project = previous?.id === folder.id ? previous.revision.split(':')[0] : crypto.randomUUID()
    const truncated = !!folder.truncated
    const revision =
      previous?.id === folder.id &&
      previous.truncated === truncated &&
      previous.paths.length === paths.length &&
      paths.every((path, i) => path === previous.paths[i])
        ? previous.revision
        : project + ':' + crypto.randomUUID()
    listing.current = { id: folder.id, revision, paths, truncated }
    window.concentusHomeFiles = (since) => ({
      revision,
      paths: since === revision ? [] : paths.slice(),
      truncated,
    })
    let frame = 0
    locateFile.current = (path, stamp, all) => {
      if (stamp !== revision || (all ? !path.trim() || path.length > 4096 : !paths.includes(path)))
        return false
      setBoardOpen(false)
      setQuery(path)
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (all) {
          if (fileList.current) fileList.current.scrollTop = 0
          fileFilter.current?.focus()
          return
        }
        const buttons = fileList.current?.querySelectorAll('button') ?? []
        const target = Array.from(buttons).find((button) => button.title === path)
        target?.scrollIntoView({ block: 'center' })
        target?.focus({ preventScroll: true })
      })
      return true
    }
    return () => {
      cancelAnimationFrame(frame)
      delete window.concentusHomeFiles
      locateFile.current = null
    }
  }, [folder, locateFile, exportNames])
  // A missing last frame is ambiguous: the local service may already have
  // written to disk. Reconnect only to the receipt endpoint, never the model.
  const tracked = async <T,>(action: string, send: (requestId?: string) => Promise<T>): Promise<T> => {
    if (
      !folder?.receipts ||
      ![
        'develop-v2',
        'apply',
        'undo',
        'discard',
        'park',
        'restore',
        'snapshot-delete',
        'snapshot-restore',
      ].includes(action)
    )
      return send()
    const id = folder.id,
      requestId = crypto.randomUUID()
    let previous: string | null = null
    const resume: ReviewRef = {
      id,
      token: result?.token ?? '',
      receiptId: requestId,
      operation: action,
      progressTime: memory.progressTime(),
    }
    pausedLookup.current = false
    try {
      previous = sessionStorage.getItem(reviewKey)
      sessionStorage.setItem(reviewKey, JSON.stringify(resume))
    } catch {
      /* In-window recovery still works without storage. */
    }
    try {
      return await send(requestId)
    } catch (error) {
      if (
        !(
          error instanceof TypeError ||
          error instanceof SyntaxError ||
          (error instanceof DOMException && error.name === 'AbortError')
        )
      )
        throw error
      const monitor = new AbortController()
      lookup.current = monitor
      setReconciling(true)
      while (!monitor.signal.aborted) {
        let state: { status: string; result: T; error?: string } | undefined
        const attempt = new AbortController()
        const stop = () => attempt.abort()
        monitor.signal.addEventListener('abort', stop, { once: true })
        const timer = window.setTimeout(stop, 4000)
        try {
          const r = await api(
            'workspace',
            { action: 'receipt', id, requestId, language: language() },
            attempt.signal,
          )
          state = await r.json()
        } catch (e) {
          if ((e as { status?: number }).status === 400) break
        } finally {
          window.clearTimeout(timer)
          monitor.signal.removeEventListener('abort', stop)
        }
        if (state?.status === 'confirmed') return state.result
        if (state?.status === 'failed') throw Error(state.error)
        if (state?.status === 'unknown') break
        if (!monitor.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      if (monitor.signal.aborted) {
        // Stopping the lookup does not cancel a committed proposal. Keep
        // its session-scoped receipt and block another send until reconciled.
        pausedLookup.current = true
        setUnavailable(resume)
        onPending?.(true)
        throw Error(
          t(
            '查询已暂停。请重新核对操作结果，核对不会重复写入或调用模型。',
            'Lookup paused. Check the result again without repeating the write or model call.',
          ),
        )
      }
      throw Error(
        t(
          '无法确认结果。请先核对项目文件和本地快照，再决定是否重新执行。',
          'Result unconfirmed. Check project files and local snapshots before running again.',
        ),
      )
    } finally {
      lookup.current = null
      setReconciling(false)
      if (!pausedLookup.current)
        try {
          if (activeReview(reviewKey)?.receiptId === requestId) {
            if (previous) sessionStorage.setItem(reviewKey, previous)
            else sessionStorage.removeItem(reviewKey)
          }
        } catch {
          /* Storage may be disabled. */
        }
    }
  }
  const request = async <T,>(action: string, data: object = {}): Promise<T> =>
    tracked<T>(action, async (requestId) => {
      const response = await api(
        'workspace',
        { action, language: language(), id: folder?.id, requestId, ...data },
        controller.current?.signal,
      )
      return response.json()
    })
  async function perform(action: string, work: (signal: AbortSignal) => Promise<void>) {
    if (controller.current || busy) return
    const current = new AbortController()
    controller.current = current
    const active = ['run', 'terminal', 'apply', 'undo', 'verify', 'suggest'].includes(action)
    if (active) onBusy?.(true)
    setOperation(action)
    setError('')
    blockNotes(false)
    try {
      await work(current.signal)
    } catch (e) {
      setError(
        current.signal.aborted
          ? t('已停止。', 'Stopped.')
          : e instanceof Error
            ? e.message
            : t('操作失败。', 'Operation failed.'),
      )
    } finally {
      controller.current = null
      setOperation('')
      if (action === 'run') setProgress(workspaceProgress())
      if (active) onBusy?.(false)
    }
  }
  function loadFolder(next: Folder) {
    setUnavailable(undefined)
    setRestoredFiles(undefined)
    setExposure(undefined)
    setContext({ mode: 'smart' })
    setLimits(undefined)
    setFolder(next)
    memory.load(next.projectKey)
    setPath(next.root)
    const text = next.projectKey ? readLocalDraft<string>(storage('workspace', next.projectKey)) : undefined
    setPrompt(typeof text === 'string' ? text.slice(0, 12000) : '')
    setTicket(next.canPark ? readLocalDraft<string>(storage('proposal', next.projectKey)) : undefined)
    setConflict(false)
    setTestAfterApply(false)
    setSuggestions(undefined)
  }
  function showReview(saved: Recovery, ref?: ReviewRef) {
    setError('')
    setExposure(undefined)
    setUnavailable(undefined)
    restored.current = !!saved.parked
    loadFolder(saved.folder)
    if (folder?.id === saved.folder.id) setPrompt(prompt)
    setContext(saved.context ?? { mode: 'smart' })
    setLimits(saved.limits)
    models.change({ steps: [], lead: 0, reviewer: 0 })
    // An older server can reconstruct the diff without the original
    // audience. Never turn those paths into a fresh selection.
    setSelected(saved.context ? saved.selected : [])
    setResult(saved.result, saved.folder)
    setConflict(saved.conflict)
    setMode('review')
    if (saved.result.status === 'applied') setUndo(saved.result)
    else if (folder?.id !== saved.folder.id) setUndo(undefined)
    if (ref?.operation === 'develop-v2' || ref?.operation === 'apply') {
      memory.reconcile(saved.folder.projectKey, ref.progressTime, saved.result.stats, saved.result.status)
    }
    if (saved.savedTicket) {
      const key = storage('proposal', saved.folder.projectKey)
      const existing = readLocalDraft<string>(key)
      if (
        drafts &&
        (existing === saved.savedTicket || (!existing && saveLocalDraft(key, saved.savedTicket)))
      ) {
        restored.current = true
        setTicket(saved.savedTicket)
      } else {
        setError(
          t('暂存凭据未保存，修改仍可在此审阅。', 'Could not save the ticket. The review remains open.'),
        )
      }
    }
    draftChanged()
  }
  function showOperation(saved: RecoveredOperation, ref: ReviewRef) {
    const same = folder?.id === saved.folder.id
    if (!same) {
      loadFolder(saved.folder)
      setSelected([])
      setUndo(undefined)
    } else {
      setFolder(saved.folder)
      setSelected((paths) => paths.filter((path) => saved.folder.files.includes(path)))
    }
    setUnavailable(undefined)
    setError('')
    if (!same || saved.operation !== 'snapshot-delete') setResult(undefined, saved.folder)
    else {
      onPending?.(!!pending)
      try {
        sessionStorage.removeItem(reviewKey)
      } catch {
        /* optional */
      }
    }
    if (saved.operation === 'undo' || saved.operation === 'snapshot-restore') {
      setUndo(undefined)
      setOutput(undefined)
      setPreviousDiff(undefined)
      setRestoredFiles(saved.operation === 'snapshot-restore' ? saved.count : undefined)
    }
    if (saved.operation === 'undo' || saved.operation === 'discard')
      memory.reconcile(
        saved.folder.projectKey,
        ref.progressTime,
        saved.stats,
        saved.operation === 'undo' ? 'undone' : 'discarded',
      )
    if (saved.operation === 'snapshot-restore')
      memory.reconcile(saved.folder.projectKey, ref.progressTime, undefined, 'snapshot')
  }
  useEffect(() => {
    if (!restoring || busy) return
    let live = true
    onPending?.(true)
    // Only read the receipt. Storage is untrusted and cannot override the
    // request action or supply additional arguments to a workspace operation.
    const { id, token, receiptId } = restoring
    void request<Recovery | RecoveredOperation | { operation: 'running' }>('recover', {
      id,
      token,
      receiptId,
    })
      .then((saved) => {
        if (!live) return
        if ('operation' in saved && saved.operation === 'running') {
          setUnavailable(restoring)
          setError(t('操作仍在进行，请稍后重试查询。', 'Still running. Check the receipt again shortly.'))
          return
        }
        if (saved.folder.id !== restoring.id)
          throw Error(t('项目已变更，请重新核对。', 'Project changed. Review the files again.'))
        pausedLookup.current = false
        if ('operation' in saved) showOperation(saved, restoring)
        else showReview(saved, restoring)
      })
      .catch((error) => {
        if (!live) return
        const expired = error?.status === 400
        if (expired) {
          onPending?.(!!pending)
          if (restoring.operation === 'undo' || restoring.operation === 'snapshot-restore') setUndo(undefined)
        }
        setUnavailable(expired ? { id: restoring.id, token: restoring.token } : restoring)
        setError(
          expired && restoring.receiptId
            ? t(
                '无法确认结果。请核对项目文件和快照，再决定是否重新执行。',
                'Result unconfirmed. Check project files and snapshots before deciding whether to run again.',
              )
            : error.message,
        )
      })
      .finally(() => {
        if (live) setRestoring(undefined)
      })
    return () => {
      live = false
    }
  }, [restoring, busy])
  useEffect(() => {
    const clear = () => setTicket(undefined)
    const focus = () => {
      if (!pageVisible) return
      setEditing(false)
      setConfirm(undefined)
      setPreview(undefined)
      requestAnimationFrame(() =>
        document
          .querySelector('[data-workspace-slot="' + slot + '"] .ws-result')
          ?.scrollIntoView({ block: 'center' }),
      )
    }
    window.addEventListener('concentus:drafts-cleared', clear)
    window.addEventListener('concentus:review-open', focus)
    return () => {
      window.removeEventListener('concentus:drafts-cleared', clear)
      window.removeEventListener('concentus:review-open', focus)
    }
  }, [pageVisible, slot])
  function park() {
    if (!folder?.canPark || !pending || !drafts || ticket) return
    setConfirm({
      title: t('暂存修改到本机？', 'Keep this review on this device?'),
      message: t(
        '将在本机加密暂存方案、原文和选中依赖，最多 7 天。重新打开同一目录后可恢复审阅。不会写入项目。',
        'Store an encrypted copy of this proposal, original files and selected dependencies for up to seven days. Reopen this folder to review it. Project files will remain unchanged.',
      ),
      label: t('确认暂存', 'Save review'),
      details: [folder.root, ...result.changes.map((c) => c.path)],
      accept: () =>
        void perform('park', async () => {
          const key = storage('proposal', folder.projectKey)
          if (readLocalDraft(key))
            throw Error(t('已有暂存方案，请先处理。', 'Resolve the existing saved review first.'))
          const saved = await request<{ ticket: string }>('park', { token: result.token })
          if (!saveLocalDraft(key, saved.ticket)) {
            await request('forget', saved).catch(() => {})
            throw Error(t('暂存失败，修改仍在当前窗口。', 'Could not save. Your review remains open.'))
          }
          setTicket(saved.ticket)
          await request('discard', { token: result.token })
          setResult(undefined)
        }),
    })
  }
  async function forget() {
    if (!ticket || !folder) return
    const key = storage('proposal', folder.projectKey)
    await request('forget', { ticket }).catch(() => {})
    if (readLocalDraft(key) === ticket) dropLocalDraft(key)
    setTicket(undefined)
  }
  function returnToSaved() {
    if (!pending || !ticket || !restored.current) return
    void perform('discard', async () => {
      if (readLocalDraft(storage('proposal', folder?.projectKey)) !== ticket) {
        setTicket(undefined)
        throw Error(t('暂存方案已失效，请重新暂存。', 'Saved review expired. Save it again.'))
      }
      await request('discard', { token: result.token })
      setResult(undefined)
    })
  }
  function receivePrompt(next: Folder, incoming: string, previous: string) {
    if (!incoming.trim() || incoming === previous) return
    const combined = previous ? previous + '\n\n' + incoming : incoming
    if (combined.length > 12000) {
      setError(
        t(
          '合并后超过 12,000 个字符，已保留原草稿。请在新建任务中缩短内容后重试。',
          'Combined text exceeds 12,000 characters. The existing draft was kept. Shorten the original task and retry.',
        ),
      )
      return
    }
    const accept = () => {
      setMode('review')
      memory.share(false)
      changePrompt(combined, next.projectKey)
    }
    if (!previous) return accept()
    setConfirm({
      title: t('保留原草稿并追加任务？', 'Append to the existing draft?'),
      message: t(
        '取消会保留原草稿。新建任务里的文字不会被删除。',
        'Cancel to keep the draft unchanged. The original task remains available.',
      ),
      label: t('追加到草稿', 'Append to draft'),
      details: [next.root, incoming],
      accept,
    })
  }
  const opened = useRef(false)
  useEffect(() => {
    if (start && !opened.current && !folder && !locked && pageVisible) {
      opened.current = true
      open(false, false, undefined, start.projectKey)
    }
  }, [start, folder, locked, pageVisible])
  function open(pick: boolean, reopen = false, incoming = carry, projectKey?: string) {
    if (pending && !expired) return
    void perform('open', async () => {
      const root = reopen
        ? folder?.root
        : pick
          ? (await request<{ path: string | null }>('pick')).path
          : path.trim()
      if (!root) return
      const refreshOnly = !!folder && !reopen && !pending
      if (noteDraft && (!refreshOnly || !folder?.projectKey)) return blockNotes(true)
      const next = await request<Folder | { differentProject: true }>('open', {
        path: root,
        replace: !!folder,
        keepIfSame: refreshOnly,
        ...(projectKey && { requireProject: projectKey }),
        ...(noteDraft && { requireProject: folder?.projectKey, checkIdentity: true }),
      })
      if ('differentProject' in next || (noteDraft && next.projectKey !== folder?.projectKey))
        return blockNotes(true)
      // Use the checked directory identity, even after expiry or a service restart.
      if (refreshOnly && folder?.projectKey && next.projectKey === folder.projectKey) {
        if (next.id !== folder.id) {
          setUndo(undefined)
          setResult(undefined)
        }
        setFolder(next)
        setSelected((paths) => paths.filter((p) => next.files.includes(p)))
        setPath(next.root)
        setEditing(false)
        setCarry(incoming)
        return
      }
      const sameProject = expired && !!folder?.projectKey && folder.projectKey === next.projectKey
      setPreviousDiff(sameProject ? result.changes : undefined)
      loadFolder(next)
      setCarry(sameProject ? undefined : incoming)
      if (sameProject) {
        setPrompt(prompt)
        setLimits(limits)
        setContext(context)
      }
      // A new project may have a different audience. Choose recipients explicitly.
      models.change({ steps: [], lead: 0, reviewer: 0 })
      setEditing(false)
      setSelected(sameProject ? selected.filter((p) => next.files.includes(p)) : [])
      setQuery('')
      setMode('review')
      if (!sameProject) setSpeed('balanced')
      setResult(undefined)
      setUndo(undefined)
      setScript('')
      setOutput(undefined)
    })
  }
  useEffect(() => {
    if (!entry || !pageVisible || received.current === entry.id) return
    received.current = entry.id
    onEntry?.(entry.id)
    const mergingNotes = entry.decision && folder && memory.folded && !entry.pick
    if (
      locked ||
      pending ||
      boardBusy ||
      confirm ||
      (memory.draft && !mergingNotes) ||
      suggestions ||
      editing ||
      preview
    ) {
      setError(
        t(
          '请先完成当前操作或处理待审修改，再从新建任务打开项目。',
          'Finish the current operation or review before opening a project from New task.',
        ),
      )
      return
    }
    setBoardOpen(false)
    setError('')
    if (!folder) {
      setCarry(entry)
      if (entry.pick) open(true, false, entry)
    } else if (!entry.pick) setCarry(entry)
    else
      setConfirm({
        title: t('重新选择项目？', 'Choose another project?'),
        message: t(
          '打开其他项目会清空当前任务和本次撤销记录。取消可留在当前项目。',
          'Switching projects clears the current task and undo history. Cancel to stay in the current project.',
        ),
        label: t('选择文件夹', 'Choose folder'),
        details: [folder.root],
        accept: () => open(true, false, entry),
      })
  }, [entry, pageVisible])

  // Wait for both the project's stored draft and its memory to load. A
  // decision always opens the memory editor and can never become task text.
  useEffect(() => {
    if (!pageVisible || !folder || !carry || locked || pending) return
    setCarry(undefined)
    if (carry.decision) {
      memory.share(false)
      memory.open(carry.prompt)
    } else receivePrompt(folder, carry.prompt, prompt)
  }, [carry, folder, pageVisible, locked, pending])

  function recommend() {
    if (!folder || !folder.smartFiles || locked || pending) return
    void perform('suggest', async () => {
      const value = await request<Suggestions>('suggest', {
        prompt,
        paths: selected,
        excluded: allocation.excluded ?? [],
      })
      // Suggestions come from a fresh scan. Do not introduce files that
      // the current explorer cannot display or let the user uncheck.
      if (value.suggestions.some((item) => !folder.files.includes(item.path))) {
        throw Error(t('项目有新文件，请先刷新文件列表。', 'New files found. Refresh the file list first.'))
      }
      setSuggestions(value)
    })
  }
  function refresh(changes: Change[] = []) {
    return request<Pick<Folder, 'files' | 'truncated' | 'exports'>>('list').then((data) => {
      setFolder((current) => current && { ...current, exports: undefined, ...data })
      if (pending && !changes.length) return
      const written = changes.filter((c) => c.after !== null).map((c) => c.path)
      setSelected((current) =>
        Array.from(new Set([...current, ...written]))
          .filter((p) => data.files.includes(p))
          .slice(0, 32),
      )
      if (changes.length) setQuery('')
    })
  }
  function run(onlyReview = false) {
    if (!folder || pending || !(onlyReview ? reviewerReady : ready) || overLimit || blocked) return
    const retry = onlyReview ? approved.retryReview : undefined
    if (onlyReview && (!retry || !team)) return
    const start = () =>
      void perform('run', async (signal) => {
        setRetryingReview(!!retry)
        setRestoredFiles(undefined)
        const shared = memory.consume()
        const stats: TaskStats = {
          files: approved.context.paths.length,
          models: steps.length,
          speed,
          mode: mode === 'read' ? 'read' : 'review',
        }
        memory.progress(stats, 'started')
        const stream = workspaceProgress()
        setProgress(stream)
        setQueuePosition(0)
        setExposure(undefined)
        setTestAfterApply(false)
        setResult(undefined)
        const sentAt = performance.now()
        const answer = await tracked('develop-v2', (requestId) =>
          runWorkspace(
            {
              ...task,
              requestId,
              id: folder.id,
              stamp: approved.stamp,
              ...(retry && { retryReview: retry.token }),
              memory: shared,
              ...(allowed.length && { approvedExports: allowed }),
            },
            signal,
            stream.update,
            setExposure,
            multitask ? setQueuePosition : undefined,
          ),
        ).catch((error) => {
          if (!pausedLookup.current) memory.progress(stats, 'stopped')
          preflight.retry()
          throw error
        })
        const response = { ...answer, durationMs: answer.durationMs ?? performance.now() - sentAt, stats }
        setExposure(undefined)
        memory.progress(stats, response.status)
        setResult(response)
        if (response.status === 'applied') {
          setUndo(response)
          setOutput(undefined)
          setOperation('list')
          await refresh(response.changes)
        }
      })
    if (retry && team) {
      const reviewer = memberName(steps[team.reviewer])
      setConfirm({
        title: t('仅重试终审？', 'Retry final review only?'),
        message: t(
          '仅向检验模型发送本次任务、已选资料和沿用的分工、贡献与互审意见。另行批准 1 次调用，之前的尝试仍可能计费。',
          'Only the reviewer receives the task, selected inputs, assignments, contributions and peer feedback. Approve one additional call. Earlier attempts may still be billed.',
        ),
        details: [
          reviewer,
          ...(limits?.usd !== undefined
            ? [t('本次最多预留 $', 'Maximum reservation $') + retry.budget.reservedUsd]
            : []),
          ...(mode === 'auto'
            ? [t('允许自动写入，删除仍需确认。', 'Allow automatic writes. Deletions still require review.')]
            : []),
          folder.root,
          ...approved.context.paths,
          ...(memory.shared ? [t('本次共享项目记忆', 'Shared project memory'), memory.record.notes] : []),
        ],
        privacyKey,
        reviewOnly: true,
        label:
          mode === 'auto'
            ? t('允许写入并重试 1 次', 'Allow writes and retry once')
            : t('批准 1 次调用', 'Approve one call'),
        accept: start,
      })
      return
    }
    if (mode !== 'auto') return start()
    setConfirm({
      title: t('允许自动写入？', 'Allow automatic writes?'),
      message: t(
        '允许按最终方案创建文件或改写所选文件。涉及删除时仍需确认。只能撤销最近一次写入。',
        'Allow the final proposal to create files or update selected files. Deletions still need review. Only the latest write can be undone.',
      ),
      details: [
        folder.root,
        ...steps.map(memberName),
        ...approved.context.paths,
        ...(memory.shared
          ? [t('本次共享项目记忆', 'Share project memory for this task'), memory.record.notes]
          : []),
      ],
      privacyKey,
      label: t('允许并执行', 'Allow and run'),
      accept: start,
    })
  }
  function resolve(action: 'apply' | 'discard' | 'undo') {
    const target = action === 'undo' ? undo : result
    if (!folder || !target?.token) return
    const runTest = action === 'apply' && testAfterApply ? test : undefined
    const accept = () =>
      void perform(action, async () => {
        try {
          await request(action, { token: target.token })
        } catch (error) {
          if (action === 'apply' && (target.verification || restored.current))
            showResult({ ...target, verification: { status: 'interrupted' } })
          // A sibling task may have committed after preview. Recheck only
          // the existing review, never repeat a write or a model call.
          if (action === 'apply' && !pausedLookup.current) {
            const saved = await request<Recovery>('recover', { token: target.token }).catch(() => undefined)
            if (saved?.conflict) setConflict(true)
          }
          throw error
        }
        if (action !== 'undo' && restored.current) {
          await forget()
          restored.current = false
        }
        memory.progress(
          target.stats,
          action === 'apply' ? 'applied' : action === 'discard' ? 'discarded' : 'undone',
        )
        if (action === 'discard') {
          setResult(undefined)
          return
        }
        if (action === 'undo') {
          setUndo(undefined)
          if (result?.token === target.token) setResult(undefined)
        } else {
          const applied = { ...target, status: 'applied' as const }
          setResult(applied)
          setUndo(applied)
        }
        setOutput(undefined)
        await refresh(action === 'apply' ? target.changes : [])
        if (runTest) {
          setOperation('terminal')
          await execute(runTest)
        }
      })
    const labels = {
      apply: [
        t('应用修改？', 'Apply changes?'),
        t(
          '将以下修改写入工作目录。只能撤销最近一次写入。',
          'Write these changes to the folder. Only the latest write can be undone.',
        ),
        t('确认应用', 'Confirm apply'),
      ],
      undo: [
        t('撤销修改？', 'Undo changes?'),
        t(
          '恢复上次写入前的内容，并移除该次新增的文件。',
          'Restore previous contents and remove files created by this write.',
        ),
        t('确认撤销', 'Confirm undo'),
      ],
      discard: [
        t('放弃修改？', 'Discard changes?'),
        t(
          '将丢弃本次方案，磁盘文件保持不变。',
          'Discard this proposal and keep the files on disk unchanged.',
        ),
        t('确认放弃', 'Confirm discard'),
      ],
    }
    const [title, message, label] = labels[action]
    setConfirm({
      title: runTest ? t('应用修改并运行测试？', 'Apply changes and run test?') : title,
      message: runTest ? message + ' ' + commandWarning() : message,
      label: runTest ? t('确认应用并测试', 'Apply and run test') : label,
      details: [
        folder.root,
        ...(runTest ? ['', ...commandDetails(runTest), '', t('将写入的文件', 'Files to change')] : []),
        ...target.changes.map((c) => c.path),
      ],
      accept,
    })
  }
  async function execute(command: Command) {
    setOutput(undefined)
    setOutput(await request<ConsoleResult>('terminal', { ...command, confirm: true }))
    setOperation('list')
    await refresh()
  }
  function terminal() {
    if (!folder || !file) return
    const paths = kind === 'check' ? [] : selected.filter((p) => p !== file && /\.(?:[cm]?js|json)$/i.test(p))
    const command = { path: file, paths, kind }
    setConfirm({
      title: t('执行本地命令？', 'Run local command?'),
      message:
        kind === 'check' ? t('仅检查 JavaScript 语法。', 'Check JavaScript syntax only.') : commandWarning(),
      details: [folder.root, ...commandDetails(command)],
      label: t('确认执行', 'Confirm run'),
      accept: () => void perform('terminal', () => execute(command)),
    })
  }
  const stop = (
    <button className="outline" onClick={() => controller.current?.abort()}>
      <Square />
      {t('停止', 'Stop')}
    </button>
  )
  const errorMessage = (error || (notesBlocked && noteDraft)) && (
    <p className="error" role="alert">
      {error || t('请先处理未保存的项目记忆。', 'Resolve unsaved project notes before switching folders.')}
    </p>
  )
  function retryLookup() {
    setUnavailable(undefined)
    setRestoring(unavailable)
  }
  const recoverReview = (
    <>
      {restoring && <small>{t('正在核对操作结果…', 'Checking the result…')}</small>}
      {unavailable && (
        <button className="outline" disabled={busy || !!operation || !!restoring} onClick={retryLookup}>
          {unavailable.operation && !['develop-v2', 'apply', 'restore'].includes(unavailable.operation)
            ? t('重新核对操作', 'Check operation again')
            : t('重试恢复待审修改', 'Retry review recovery')}
        </button>
      )}
    </>
  )
  const openForm = (
    <form
      className="ws-open"
      onSubmit={(e) => {
        e.preventDefault()
        if (path.trim() && !locked) open(false)
      }}
    >
      <button className="primary" type="button" onClick={() => open(true)} disabled={locked}>
        <FolderOpen />
        {t('选择文件夹', 'Choose folder')}
      </button>
      <div className="ws-row">
        <input
          aria-label={t('工作目录', 'Project folder')}
          placeholder={t('或粘贴文件夹的绝对路径', 'Or paste an absolute folder path')}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          disabled={locked}
        />
        <button className="outline" disabled={locked || !path.trim()}>
          {t('打开', 'Open')}
        </button>
      </div>
      {errorMessage}
    </form>
  )
  if (!folder)
    return (
      <div className="workspace ws-welcome">
        <FolderOpen aria-hidden />
        <h1>{t('打开项目文件夹', 'Open a project folder')}</h1>
        <p>
          {t(
            '选择项目文件，交给一个或多个模型协作，审阅后再保存修改。',
            'Choose project files, work with one or more models and review changes before saving.',
          )}
        </p>
        {recoverReview}
        {carry?.prompt.trim() && (
          <div className="ws-row">
            <small>
              {carry.decision
                ? t(
                    '选择项目后先审阅记忆草稿，不会自动保存。',
                    'Choose a project to review the memory draft before saving.',
                  )
                : t(
                    '选好项目后带入任务文字，仍需确认文件和模型。',
                    'Bring the task text into the chosen project. Review files and models there.',
                  )}
            </small>
            <button className="text" disabled={locked} onClick={() => setCarry(undefined)}>
              {t('不带入', 'Skip transfer')}
            </button>
          </div>
        )}
        {openForm}
      </div>
    )
  return (
    <div className="workspace">
      <div className="ws-title">
        <FolderOpen />
        <div>
          <h1>{folder.root.split(/[\\/]/).pop()}</h1>
          <small>{folder.root}</small>
        </div>
        {folder.canSnapshot && !boardOpen && (
          <WorkspaceSnapshots
            key={folder.id}
            root={folder.root}
            disabled={locked}
            pending={pending}
            Diff={Changes}
            request={request}
            onBusy={onBusy}
            reconciling={reconciling}
            cancelLookup={() => lookup.current?.abort()}
            retryLookup={unavailable?.operation?.startsWith('snapshot-') ? retryLookup : undefined}
            onRestored={(changes) => {
              memory.reconcile(folder.projectKey, memory.progressTime(), undefined, 'snapshot')
              setRestoredFiles(changes.length)
              setUndo(undefined)
              setOutput(undefined)
              setResult(undefined)
              setPreviousDiff(undefined)
              // Recovering a file is local. Keep the current model audience
              // unchanged unless the user explicitly selects another file.
              void perform('list', () => refresh())
            }}
          />
        )}
        <button
          className="outline"
          disabled={locked || boardBusy}
          onClick={() => {
            if (pending && !expired) {
              setError(
                t(
                  '请先暂存、应用或放弃当前修改，再切换目录。',
                  'Save, apply or discard the current review before switching folders.',
                ),
              )
              document
                .querySelector('[data-workspace-slot="' + slot + '"] .ws-result')
                ?.scrollIntoView({ block: 'center' })
              return
            }
            setBoardOpen(false)
            setEditing(true)
            setPath(folder.root)
            setError('')
          }}
        >
          {t('切换目录', 'Switch folder')}
        </button>
      </div>
      {folder.collaborationBoard && folder.projectKey && (
        <nav className="ws-sections" aria-label={t('项目视图', 'Project view')}>
          <button
            type="button"
            className="ws-tab-task"
            aria-pressed={!boardOpen}
            onClick={() => setBoardOpen(false)}
          >
            <SquareTerminal />
            {t('项目任务', 'Project tasks')}
          </button>
          <button
            type="button"
            className="ws-tab-board"
            aria-pressed={boardOpen}
            disabled={locked || editing}
            onClick={() => setBoardOpen(true)}
          >
            <MessagesSquare />
            {t('协作留言板', 'Collaboration board')}
          </button>
        </nav>
      )}
      {boardOpen && pageVisible && folder.projectKey && (
        <Board
          folder={{ id: folder.id, projectKey: folder.projectKey }}
          choices={models.choices}
          draft={prompt}
          disabled={locked || pending}
          onBusy={onBoardBusy}
          onDecision={(text) => {
            if (locked || pending) return
            setBoardOpen(false)
            memory.share(false)
            memory.open(text)
          }}
          onUse={(text) => {
            const next = prompt ? prompt + '\n\n' + text : text
            if (next.length > 12000 || pending) {
              setError(
                t(
                  '请先处理待审方案，或缩短工作区任务。',
                  'Finish the pending review or shorten the workspace task.',
                ),
              )
            } else changePrompt(next)
            setBoardOpen(false)
            requestAnimationFrame(() => editor.current?.focus())
          }}
        />
      )}
      <div hidden={boardOpen}>
        {restoredFiles && (
          <div className="ws-expiry" role="status">
            {t('已恢复 ', 'Restored ')}
            {restoredFiles}
            {t(
              ' 个文件，恢复前的版本已另存为快照。',
              restoredFiles === 1
                ? ' file. The previous version was saved as a new snapshot.'
                : ' files. The previous version was saved as a new snapshot.',
            )}
          </div>
        )}
        {pending && expiry && (
          <div className="ws-row ws-expiry" role="status">
            {expired ? (
              <>
                <span>
                  {t(
                    '工作区已过期。下方差异仍可复制。重新打开后可恢复暂存或重新生成方案。',
                    'Workspace expired. You can still copy the diff. Reopen to restore a saved review or generate a new proposal.',
                  )}
                </span>
                <button className="outline" disabled={locked} onClick={() => open(false, true)}>
                  {t('重新打开项目', 'Reopen project')}
                </button>
              </>
            ) : (
              <>
                <span>
                  {t(
                    '待审修改将在 5 分钟内过期，请及时延长审阅时间。',
                    'This review expires within 5 minutes. Extend it to keep reviewing.',
                  )}
                </span>
                <button
                  className="outline"
                  disabled={locked}
                  onClick={() =>
                    void perform('list', async () => {
                      await refresh()
                      setExpiry(undefined)
                    })
                  }
                >
                  {t('延长审阅时间', 'Extend review')}
                </button>
              </>
            )}
          </div>
        )}
        {previousDiff && (
          <details className="ws-previous">
            <summary>{t('上次过期的差异（只读）', 'Previous expired diff (read only)')}</summary>
            <Changes changes={previousDiff} />
            <button className="text" onClick={() => setPreviousDiff(undefined)}>
              {t('移除此差异', 'Dismiss previous diff')}
            </button>
          </details>
        )}
        <div className="ws-grid">
          <div className="ws-browser">
            <div className="line">
              <h3>{t('项目文件', 'Project files')}</h3>
              <button
                className="icon"
                aria-label={t('刷新文件', 'Refresh files')}
                disabled={locked}
                onClick={() => void perform('list', () => refresh())}
              >
                <RefreshCw className={operation === 'list' ? 'spin' : ''} />
              </button>
            </div>
            <label className="ws-search">
              <Search />
              <input
                ref={fileFilter}
                type="search"
                placeholder={t('筛选文件', 'Filter files')}
                aria-label={t('筛选文件', 'Filter files')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="ws-files" ref={fileList}>
              {visible.map((p) => (
                <div className="ws-file" key={p}>
                  <input
                    type="checkbox"
                    checked={selected.includes(p)}
                    aria-label={t('选择 ', 'Select ') + p}
                    disabled={locked || pending || (!selected.includes(p) && selected.length >= 32)}
                    onChange={(e) =>
                      setSelected(e.target.checked ? [...selected, p] : selected.filter((v) => v !== p))
                    }
                  />
                  <button
                    title={p}
                    aria-label={t('预览 ', 'Preview ') + p}
                    disabled={locked}
                    onClick={() =>
                      void perform('read', async () =>
                        setPreview({ path: p, ...(await request<{ content: string }>('read', { path: p })) }),
                      )
                    }
                  >
                    <FileText />
                    <span>{p}</span>
                    {exportNames.has(p) && <small>{exportLabel(exportNames.get(p)!)}</small>}
                  </button>
                </div>
              ))}
              {!visible.length && (
                <small>
                  {query ? t('没有匹配的文件', 'No matching files') : t('暂无可选文件', 'No eligible files')}
                </small>
              )}
            </div>
            <div className="line">
              <small>
                {t('已选 ', 'Selected ')}
                {selected.length} / 32
              </small>
              {selected.length > 0 && (
                <button className="text" disabled={locked || pending} onClick={() => setSelected([])}>
                  {t('清空选择', 'Clear')}
                </button>
              )}
            </div>
            {!!folder.exports?.length && (
              <details className="ws-review-exports">
                <summary>
                  {t('复查项目导出', 'Review project exports')} · {folder.exports.length}
                </summary>
                <small>
                  {t(
                    '仅列出当前文件列表中可识别的导出。排除只清理本次选择，不删除磁盘文件。',
                    'Only recognized exports in this file list are shown. Excluding them clears the selection only. Files on disk are kept.',
                  )}
                </small>
                <ul>
                  {folder.exports.map(({ path, kind }) => (
                    <li key={path}>
                      {exportLabel(kind)} · {maskCredentials(path)}
                      {selected.includes(path) && t('（已选）', ' (selected)')}
                    </li>
                  ))}
                </ul>
                <button
                  className="text"
                  disabled={locked || pending || !selected.some((p) => exportNames.has(p))}
                  onClick={() => {
                    setApprovedFiles(undefined)
                    setSelected((paths) => paths.filter((p) => !exportNames.has(p)))
                  }}
                >
                  {t('从本次选择排除导出', 'Deselect exports')}
                </button>
                <button
                  className="text"
                  disabled={locked || pending}
                  onClick={() => void perform('list', () => refresh())}
                >
                  {t('重新检查文件', 'Recheck files')}
                </button>
              </details>
            )}
            {folder.truncated && (
              <small>
                {t(
                  '仅显示部分文件，请打开更小的子目录。',
                  'Some files are hidden. Open a smaller folder to see more.',
                )}
              </small>
            )}
          </div>
          <div className="ws-main">
            <WorkspaceSteps
              mode={mode}
              running={operation === 'run'}
              team={!!team}
              pending={pending}
              verifying={operation === 'verify'}
              verified={result?.verification?.status === 'passed'}
              applied={result?.status === 'applied'}
              answered={result?.status === 'answered'}
            />
            {folder.projectKey && (
              <ProjectMemory
                memory={memory}
                locked={locked}
                pending={pending}
                count={steps.length}
                reuse={({ speed, mode }) => {
                  setSpeed(speed)
                  setMode(mode)
                }}
              />
            )}
            <div className="ws-compose">
              <textarea
                ref={editor}
                aria-label={t('工作区任务', 'Workspace task')}
                value={prompt}
                disabled={locked || pending}
                onDragOver={(event) => {
                  if (onFiles && event.dataTransfer.types.includes('Files')) event.preventDefault()
                }}
                onDrop={(event) => {
                  if (!event.dataTransfer.files.length) return
                  event.preventDefault()
                  if (!locked && !pending) onFiles?.([...event.dataTransfer.files], appendText, prompt)
                }}
                onPaste={(event) => {
                  if (!onFiles || !event.clipboardData.files.length) return
                  event.preventDefault()
                  if (!locked && !pending) onFiles([...event.clipboardData.files], appendText, prompt)
                }}
                maxLength={12000}
                placeholder={t(
                  '描述要完成的工作，例如为所选模块添加测试。',
                  'Describe the task, e.g. add tests for the selected module.',
                )}
                onChange={(e) => changePrompt(e.target.value)}
              />
              {!pending && (
                <div className="ws-attach">
                  {!locked && tools?.(prompt, appendText)}
                  {folder.smartFiles && (
                    <button
                      className="ws-recommend"
                      title={t(
                        '根据任务和已选文件，在本机查找相关代码、依赖和测试',
                        'Find related code, imports and tests locally from the task and selected files',
                      )}
                      disabled={locked || (!prompt.trim() && !sharedPaths.length) || selected.length >= 32}
                      onClick={recommend}
                    >
                      <FileSearch />
                      {t('推荐文件', 'Suggest files')}
                    </button>
                  )}
                </div>
              )}
              <WorkspaceModels models={models} disabled={locked || pending} connect={connect} />
              {!previewSupported && (
                <small className="error" role="alert">
                  {t(
                    '本地服务尚不支持文件分配预览，请重启新版后执行。',
                    'Restart the updated service to preview file access and run.',
                  )}
                </small>
              )}
              {previewSupported && !pending && (
                <>
                  <WorkspaceContext
                    paths={selected}
                    steps={steps}
                    value={context}
                    onChange={setContext}
                    plan={approved?.context}
                    disabled={locked}
                  />
                  {approved && (
                    <PrivacyPreview
                      onChecked={onChecked}
                      providers={steps.map((s) => s.provider)}
                      fields={[
                        { label: t('任务正文', 'Task text'), text: prompt },
                        ...(memory.shared
                          ? [
                              {
                                label: t('共享的项目笔记', 'Shared project notes'),
                                text: memory.record.notes,
                              },
                            ]
                          : []),
                        ...(approved.fileRisks ?? []).map(({ path, risks }) => ({
                          label:
                            t('参与文件 #', 'Included file #') + (approved.context.paths.indexOf(path) + 1),
                          text: '',
                          risks,
                        })),
                      ]}
                      note={t(
                        '文件仅按上方分配发送。点击文件名查看当前内容。文件有变动时须重新检查。',
                        'Files follow the allocation above. Select a file to inspect its current contents. Changes require a fresh check.',
                      )}
                    >
                      {approved.context.paths.map((path, index) => (
                        <button
                          type="button"
                          className="text ws-share-view"
                          key={path}
                          disabled={locked}
                          onClick={() =>
                            void perform('read', async () => {
                              const { content } = await request<{ content: string }>('read', { path })
                              setPreview({ path: maskCredentials(path), content: maskCredentials(content) })
                            })
                          }
                        >
                          #{index + 1} · {maskCredentials(path)}
                        </button>
                      ))}
                    </PrivacyPreview>
                  )}
                  {!!approved?.exports?.length && (
                    <fieldset className="ws-export-consent">
                      <legend>{t('导出文件需逐个授权', 'Approve each export')}</legend>
                      <small>
                        {t(
                          '文件可能包含其他任务的原文。请核对直接接收人。团队成员还可能在后续步骤转述内容。',
                          'These files may contain other tasks. Check the direct recipients. Participants may quote the contents in later steps.',
                        )}
                      </small>
                      {approved.exports.map(({ path, kind }) => (
                        <label key={path}>
                          <input
                            type="checkbox"
                            checked={allowed.includes(path)}
                            onChange={(e) =>
                              setApprovedFiles({
                                stamp: privacyKey,
                                paths: e.target.checked
                                  ? [...allowed, path]
                                  : allowed.filter((p) => p !== path),
                              })
                            }
                          />
                          <span>
                            {exportLabel(kind)} · {maskCredentials(path)}
                            <small>
                              {t('允许本次发送给 ', 'Allow once for ')}
                              {approved.context.members
                                .filter((m) => m.paths.includes(path))
                                .map(memberName)
                                .join(t('、', ', '))}
                            </small>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                  <BudgetControls
                    value={limits}
                    onChange={setLimits}
                    steps={steps}
                    items={items}
                    disabled={locked}
                  />
                  {preflight.error && (
                    <div className="ws-row" role="alert">
                      <small className="error">{preflight.error}</small>
                      <button className="text" onClick={preflight.retry}>
                        {t('重新检查', 'Check again')}
                      </button>
                    </div>
                  )}
                  {preflight.checking && (
                    <small role="status">
                      {t('正在本机检查文件分配与预算…', 'Checking files and budget locally…')}
                    </small>
                  )}
                  {approved && limits?.usd !== undefined && (
                    <small>
                      {t('本次最多预留', 'Maximum reservation')} {'$'}
                      {approved.budget.reservedUsd}
                    </small>
                  )}
                </>
              )}
              {overLimit && (
                <small className="error" role="alert">
                  {t(
                    '项目笔记和任务合计不能超过 12000 个字符。',
                    'The combined notes and task must fit in 12,000 characters.',
                  )}
                </small>
              )}
              <div className="ws-row">
                <select
                  aria-label={t('执行权限', 'Permissions')}
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                  disabled={locked || pending}
                >
                  <option value="read">{t('只读', 'Read only')}</option>
                  <option value="review">{t('修改前确认', 'Review edits')}</option>
                  <option value="auto">{t('自动写入', 'Auto-write')}</option>
                </select>
                <select
                  aria-label={t('速度策略', 'Speed')}
                  value={speed}
                  onChange={(e) => setSpeed(e.target.value as WorkspaceSpeed)}
                  disabled={locked || pending}
                >
                  <option value="fast">{t('极速', 'Fast')}</option>
                  <option value="balanced">{t('均衡', 'Balanced')}</option>
                  <option value="deep">{t('深度', 'Deep')}</option>
                </select>
                {!!steps.length && (
                  <small>
                    {t(
                      `预计 ${policy.calls} 次调用`,
                      policy.calls === 1 ? 'Est. 1 call' : `Est. ${policy.calls} calls`,
                    )}
                  </small>
                )}
                <button
                  className="primary"
                  disabled={locked || pending || !ready || !prompt.trim() || overLimit || blocked}
                  onClick={() => run()}
                >
                  <ArrowUp />
                  {approved?.retryReview || approved?.retryUnavailable
                    ? t('全部重跑', 'Run all again')
                    : t('开始执行', 'Run task')}
                </button>
              </div>
              {approved?.retryUnavailable && (
                <small className="error" role="status">
                  {t('无法单独重试终审。', 'Final review retry unavailable. ')}
                  {approved.retryUnavailable}
                </small>
              )}
              {approved?.retryReview && team && (
                <div className="ws-row" role="status">
                  <small>
                    {t(
                      '可沿用 ' + approved.retryReview.completed + ' 步，仅限本次会话。',
                      'Reuse ' + approved.retryReview.completed + ' steps in this session.',
                    )}{' '}
                    {approved.retryReview.expiresAt
                      ? t('有效至 ', 'Available until ') +
                        new Date(approved.retryReview.expiresAt).toLocaleTimeString()
                      : t('最多保留 10 分钟。', 'Available for up to 10 minutes.')}
                    {' · '}
                    {memberName(steps[team.reviewer])}
                  </small>
                  <button
                    className="outline"
                    disabled={locked || pending || !reviewerReady || blocked}
                    onClick={() => run(true)}
                  >
                    {t('仅重试终审 · 1 次', 'Retry final review · 1 call')}
                  </button>
                </div>
              )}
            </div>
            {ready && (
              <small>
                {team ? (
                  <>
                    {speed === 'fast'
                      ? t(
                          '本地分工，检验模型一次完成自己的任务和整合。',
                          'Local assignments. The reviewer contributes and integrates in one call.',
                        )
                      : policy.peerReview
                        ? t(
                            '主模型分工，成员并行协作、互审，检验模型整合。',
                            'The lead assigns work. Models work in parallel, then cross-review before the reviewer integrates.',
                          )
                        : policy.localPlan
                          ? t(
                              '本地分工，成员并行处理，检验模型整合。',
                              'Local assignments. Models work in parallel, then the reviewer integrates.',
                            )
                          : t(
                              '主模型分工，成员并行处理，检验模型整合。',
                              'The lead assigns work. Models work in parallel, then the reviewer integrates.',
                            )}{' '}
                    {t(
                      '按预览分发文件，任务与协作内容会在成员间共享。',
                      'Files follow the preview. Participants share the task and contributions.',
                    )}
                  </>
                ) : (
                  t(
                    '运行时会将任务和预览内的文件发给模型。',
                    'The model receives the task and files in the preview.',
                  )
                )}{' '}
                {mode === 'read'
                  ? t('只分析，不修改文件。', 'Analysis only.')
                  : mode === 'review'
                    ? t('确认后才会写入。', 'Review before saving.')
                    : t('修改会直接写入工作目录。', 'Changes are written automatically.')}
              </small>
            )}
            {operation === 'run' ? (
              <ModelProgress
                steps={steps}
                queuePosition={queuePosition}
                progress={progress}
                calls={retryingReview ? 1 : policy.calls}
                stop={stop}
              />
            ) : (
              operation && (
                <div role="status" className="ws-row">
                  <i className="spinner" />
                  {operation === 'terminal'
                    ? t('正在执行命令…', 'Running command…')
                    : t('正在处理…', 'Working…')}
                  {(operation === 'terminal' || operation === 'suggest') && stop}
                </div>
              )
            )}
            {!editing && errorMessage}
            {recoverReview}
            {reconciling && (
              <div role="status" className="ws-row">
                {t(
                  '正在核对上次操作，不会重复调用模型或写入…',
                  'Checking the previous operation without repeating a model call or write…',
                )}
                <button className="outline" onClick={() => lookup.current?.abort()}>
                  {t('停止查询', 'Stop checking')}
                </button>
              </div>
            )}
            {exposure && <BudgetReport summary={exposure} />}
            {!pending && ticket && drafts && (
              <div className="ws-row">
                <small>{t('此项目有暂存的修改。', 'Saved review for this project.')}</small>
                <button
                  className="outline"
                  disabled={locked}
                  onClick={() =>
                    void perform('restore', async () => {
                      const saved = await request<Recovery>('restore', { ticket })
                      showReview(saved)
                    })
                  }
                >
                  {t('恢复审阅', 'Restore review')}
                </button>
                <button
                  className="text"
                  disabled={locked}
                  onClick={() =>
                    setConfirm({
                      title: t('删除暂存方案？', 'Delete saved review?'),
                      message: t('项目文件保持不变。', 'Project files stay unchanged.'),
                      label: t('删除', 'Delete'),
                      details: [folder.root],
                      accept: () => void perform('forget', forget),
                    })
                  }
                >
                  {t('删除暂存', 'Delete saved review')}
                </button>
              </div>
            )}
            {result && (
              <div className="ws-result">
                <div className="line">
                  <h3>
                    {expired
                      ? t('已过期的修改（只读）', 'Expired changes (read only)')
                      : pending
                        ? t('待确认的修改', 'Review changes')
                        : result.status === 'applied'
                          ? t('已应用修改', 'Changes applied')
                          : t('执行结果', 'Result')}
                  </h3>
                  <small>
                    {result.durationMs == null
                      ? result.cumulative
                        ? t('本次重试耗时未知', 'Retry duration unknown')
                        : t('总耗时未知', 'Total duration unknown')
                      : (result.cumulative ? t('本次重试 ', 'This retry ') : t('总耗时 ', 'Total ')) +
                        (result.durationMs / 1000).toFixed(1) +
                        ' s'}
                    {result.usage?.inputTokens != null && result.usage.outputTokens != null
                      ? ' · ' + (result.usage.inputTokens + result.usage.outputTokens) + ' Tokens'
                      : t(' · Token 用量未知', ' · Token usage unknown')}
                  </small>
                </div>
                <ModelReports reports={result.reports} />
                {result.budget && <BudgetReport summary={result.budget} />}
                {result.cumulative && (
                  <details className="workspace-totals">
                    <summary>
                      {t('含之前尝试共 ', 'Across attempts · ')}
                      {result.cumulative.budget.calls}
                      {t(' 次调用，已知 ', ' calls · reported ')}
                      {result.cumulative.knownTokens} Tokens
                      {!!result.cumulative.unknownUsage &&
                        t(
                          '，另 ' + result.cumulative.unknownUsage + ' 次用量未知',
                          ' · calls with unknown usage · ' + result.cumulative.unknownUsage,
                        )}
                    </summary>
                    <small>
                      {t('累计执行 ', 'Total execution ')}
                      {(result.cumulative.durationMs / 1000).toFixed(1)} s{' · '}
                      {t('失败 ', 'Failed attempts · ')}
                      {result.cumulative.failed}
                      {' · '}
                      {t('沿用步骤不重复计入。', 'Reused steps count only once.')}
                    </small>
                    <BudgetReport summary={result.cumulative.budget} cumulative />
                  </details>
                )}
                <pre>{result.summary}</pre>
                {folder.projectKey && (
                  <button
                    className="text ws-memory-extract"
                    disabled={locked}
                    onClick={() => memory.open(result.summary)}
                  >
                    {t('从结果提取摘要', 'Extract from result')}
                  </button>
                )}
                <Changes changes={result.changes} />
                {pending && !expired && previewSupported && (
                  <WorkspaceVerify
                    key={result.token}
                    initial={result.verification}
                    priorPlan={result.verificationPlan}
                    files={folder.files}
                    selected={sharedPaths}
                    changes={result.changes}
                    locked={locked || conflict}
                    running={operation === 'verify'}
                    onCancel={() => controller.current?.abort()}
                    onVerify={(data, done) =>
                      void perform('verify', async () => {
                        setTestAfterApply(false)
                        const verificationPlan = { checks: data.checks, paths: data.paths }
                        showResult({ ...result, verificationPlan, verification: { status: 'interrupted' } })
                        const value = await request<
                          Verification | { status: 'not-started'; message: string }
                        >('verify', { token: result.token, ...data, reportPreflight: true })
                        if (value.status === 'not-started') {
                          showResult(result)
                          throw Error(
                            t(
                              '验证未启动，原方案保留。',
                              'Verification did not start. The review was kept. ',
                            ) + value.message,
                          )
                        }
                        showResult({ ...result, verificationPlan, verification: { status: value.status } })
                        done(value)
                      })
                    }
                  />
                )}
                {pending && !expired && conflict && (
                  <p className="error">
                    {t(
                      '文件已变更，不能应用这份方案。请放弃后重新生成。',
                      'Files changed. Discard this review and generate a new one.',
                    )}
                  </p>
                )}
                {pending && !expired && folder.canPark && !drafts && (
                  <small>
                    {t(
                      '如需跨重启暂存，请先在设置中开启本地草稿。',
                      'Enable local drafts in Settings to save reviews across restarts.',
                    )}
                  </small>
                )}
                {test && (
                  <label className="ws-test">
                    <input
                      type="checkbox"
                      aria-label={t('应用后运行测试', 'Run test after applying')}
                      disabled={locked}
                      checked={testAfterApply}
                      onChange={(e) => setTestAfterApply(e.target.checked)}
                    />
                    {t('应用后运行测试', 'Run test after applying')}
                    <small>{test.path}</small>
                  </label>
                )}
                {pending && !expired && (
                  <div className="actions">
                    {folder.canPark && drafts && !ticket && (
                      <button className="outline" disabled={locked} onClick={park}>
                        {t('暂存到本机', 'Save review locally')}
                      </button>
                    )}
                    {ticket && restored.current && (
                      <button className="outline" disabled={locked} onClick={returnToSaved}>
                        {t('保留暂存并收起', 'Keep saved and close')}
                      </button>
                    )}
                    <button className="outline" disabled={locked} onClick={() => resolve('discard')}>
                      {t('放弃修改', 'Discard changes')}
                    </button>
                    <button
                      className="primary"
                      disabled={
                        locked ||
                        conflict ||
                        (!!result.verification && result.verification.status !== 'passed')
                      }
                      onClick={() => resolve('apply')}
                    >
                      {t('应用修改', 'Apply changes')}
                    </button>
                  </div>
                )}
              </div>
            )}
            {undo && !pending && (
              <div className="ws-row">
                <button className="text" disabled={locked} onClick={() => resolve('undo')}>
                  <RotateCcw />
                  {t('撤销修改', 'Undo changes')}
                </button>
                <small>
                  {t(
                    '限本次会话，闲置两小时后失效。',
                    'Available this session until two hours of inactivity.',
                  )}
                </small>
              </div>
            )}
            <div className="ws-terminal">
              <h3>
                <SquareTerminal />
                {t('终端', 'Terminal')}
              </h3>
              {scripts.length ? (
                <div className="ws-row">
                  <select
                    aria-label={t('终端文件', 'Terminal file')}
                    value={file}
                    disabled={locked}
                    onChange={(e) => setScript(e.target.value)}
                  >
                    {scripts.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                  <select
                    aria-label={t('终端操作', 'Terminal action')}
                    value={kind}
                    disabled={locked}
                    onChange={(e) => setKind(e.target.value)}
                  >
                    <option value="check">{t('语法检查', 'Check syntax')}</option>
                    <option value="test">{t('运行测试', 'Run test')}</option>
                    <option value="run">{t('运行脚本', 'Run script')}</option>
                  </select>
                  <button className="outline" disabled={locked || pending} onClick={terminal}>
                    {t('执行命令', 'Run command')}
                  </button>
                </div>
              ) : (
                <small>
                  {t(
                    '工作目录中有 JavaScript 文件时，可在这里检查语法或运行测试。',
                    'Add a JavaScript file to check syntax or run tests here.',
                  )}
                </small>
              )}
              {!!scripts.length && kind !== 'check' && (
                <small>
                  {t(
                    '在文件列表中勾选需要读取的 JavaScript 和 JSON 依赖。',
                    'Select any JavaScript and JSON dependencies in the file list.',
                  )}
                </small>
              )}
              {output && (
                <pre className="ws-output" role="status">
                  $ {output.command}
                  {'\n'}
                  {output.output}
                  {'\n'}
                  {t('退出码', 'Exit code')} {output.exitCode ?? '—'}
                </pre>
              )}
            </div>
          </div>
        </div>
        {suggestions && pageVisible && (
          <WorkspaceSuggestions
            value={suggestions}
            selected={selected}
            disabled={locked || pending}
            close={() => setSuggestions(undefined)}
            add={(paths) => {
              setSelected([...selected, ...paths])
              setQuery('')
              setSuggestions(undefined)
            }}
          />
        )}
        {editing && pageVisible && (
          <Modal
            title={t('切换目录', 'Switch folder')}
            close={() => {
              if (!operation) setEditing(false)
            }}
          >
            <p>
              {t(
                '重新打开当前目录只刷新文件。切换至其他目录将清空当前任务和撤销记录。',
                'Reopening this folder refreshes files. Switching folders clears the current task and undo history.',
              )}
            </p>
            {openForm}
          </Modal>
        )}
        {preview && pageVisible && (
          <Modal title={t('文件预览', 'File preview')} close={() => setPreview(undefined)}>
            <p>{preview.path}</p>
            <pre className="ws-code">{preview.content || t('空文件', 'Empty file')}</pre>
          </Modal>
        )}
        {confirm && pageVisible && (
          <Modal title={confirm.title} close={() => setConfirm(undefined)}>
            <p>{confirm.message}</p>
            <pre className="ws-code">{confirm.details.join('\n')}</pre>
            {confirm.privacyKey && confirmReady && (blocked || confirm.privacyKey !== privacyKey) && (
              <p role="alert" className="error">
                {t(
                  '检查结果或连接已变化，请取消后重新核对。',
                  'The check or connection has changed. Cancel and review again.',
                )}
              </p>
            )}
            {confirm.privacyKey && !confirmReady && (
              <p className="error" role="alert">
                {t(
                  '有模型已不可用，请返回重新选择。',
                  'A model is unavailable. Go back and update your selection.',
                )}
              </p>
            )}
            <div className="actions">
              <button className="outline" onClick={() => setConfirm(undefined)}>
                {t('取消', 'Cancel')}
              </button>
              <button
                className="primary"
                onClick={() => {
                  confirm.accept()
                  setConfirm(undefined)
                }}
                disabled={
                  locked ||
                  (confirm.privacyKey !== undefined &&
                    (!confirmReady || blocked || confirm.privacyKey !== privacyKey))
                }
              >
                {confirm.label}
              </button>
            </div>
          </Modal>
        )}
      </div>
    </div>
  )
}
