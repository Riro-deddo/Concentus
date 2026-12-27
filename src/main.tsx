import { routingContext } from './modelProfiles'
import { useExportScope } from './ExportScope'
import { useBoardDrafts, readBoardDraft, writeBoardDraft } from './boardDraftState'
import { useWorkNumbers, type WorkspaceWork, type WorkItem } from './pendingWork'
import { autoPlan, pickLead } from '../shared/auto-plan.mjs'
import { language, systemText, t, useLanguage, languageReady } from './i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import {
  fetchClients,
  incompleteClients,
  lastScan,
  partialScan,
  ScanFailed,
  startScan,
  UnsupportedRefresh,
  type LastScan,
} from './clientRefresh'
import { carriedResults } from '../shared/relay-checkpoint.mjs'
import {
  comparisonPlan,
  comparisonRequest,
  overflowsCheckpoints,
  recordTask,
  retainedHistory,
  removeTask,
  taskSnapshot,
  unchangedSource,
} from '../shared/task-checkpoint.mjs'
import { maxCalls, validateBudget } from '../shared/budget.mjs'
import { exceedsLegacyCapacity } from '../shared/legacy-capacity.mjs'
import { budgetSteps, validateLimits, validateRoutes } from '../shared/budget-controls.mjs'
import { useBudgetPlan } from './useWorkspacePlan'
import { hideRecent } from '../shared/recent-combinations.mjs'
import { autoPool, restoreFlow, snapshotFlow, type SavedFlow } from '../shared/saved-flows.mjs'
import { useFlowLibrary } from './Flows'
import { privacyRevision, setPrivacyRevision, usePrivacyRevision } from './privacySession'
import {
  continueThread,
  maxPrompt,
  maxQuestion,
  optionsOf,
  question,
  threadPrompt,
} from '../shared/conversation.mjs'
import { separateAnswers } from '../shared/comparison-context.mjs'
import { BrowserQuotes } from './BrowserQuote'
import { chooseModelWithReason } from '../shared/policy.mjs'
import { portableDraft } from '../shared/draft-cache.mjs'
import {
  draftChanged,
  forgetDraftWrite,
  moveComposer,
  useDraftIndex,
  flushDrafts,
  releaseDraft,
  readLocalDraft,
  reviewOpen,
  saveCheckedDraft,
  submittedDraft,
  useDraftPreference,
} from './draftStorage'
import { builtins, withAccounts, policyLabels, inactive, type Catalog } from './catalog'
import {
  api,
  continuationTotals,
  defaultRounds,
  display,
  fromList,
  isCloud,
  isWeb,
  webClients,
  webIds,
  category,
  initialSlots,
  runRows,
  reconcileSlots,
  routeAvailable,
  setupBusy,
  slot,
  sources,
  type Client,
  type Provider,
  type Run,
  type Result,
  type Step,
  type Mode,
  type Spec,
  type View,
} from './data'
import {
  HistoryConflict,
  sameHistory,
  sameRun,
  isSummary,
  readHistory,
  prepareHistory,
  changeHistory,
  flushHistory,
  discardUnsavedHistory,
  withRunLock,
  watchHistory,
  unreadableHistory,
  historyCleanupVerified,
} from './historyStore'
import { Plus } from 'lucide-react'
import { attachToSpec, hasInputs, inputError, localMaterial, mergeDraft, unshare } from './materialDraft'
import { Composer, type Draft } from './Composer'
import { onDemand } from './onDemand'
import { Modal, Shell } from './ui'
import { PublisherImages, usePublisherImages } from './ModelLogo'
import './style.css'
import './views.css'
import './composer.css'

const RunReview = onDemand(
  () => import('./RunReview').then((m) => m.default),
  (content, p) => (
    <Modal title={t('确认执行', 'Confirm run')} close={() => p.setReview(null)}>
      {content}
    </Modal>
  ),
)
const ApiRunPause = onDemand(() => import('./ApiSettings').then((m) => m.ApiRunPause))
const FollowUp = onDemand(() => import('./FollowUp').then((m) => m.FollowUp))
const RetryBudget = onDemand(() => import('./RetryBudget').then((m) => m.RetryBudget))
const Materials = onDemand(() => import('./Materials').then((m) => m.default))
const TaskBoard = onDemand(() => import('./TaskBoard').then((m) => m.default))
const PendingWork = onDemand(() => import('./PendingWorkPanel').then((m) => m.default))
const Connections = onDemand(() => import('./Connections').then((m) => m.Connections))
const Workspace = onDemand(() => import('./Workspace').then((m) => m.default))
const Guide = onDemand(() => import('./Guide').then((m) => m.Guide))
const History = onDemand(() => import('./History').then((m) => m.History))
const Results = onDemand(() => import('./Results').then((m) => m.Results))
const LocalStoragePanel = onDemand(() => import('./LocalStoragePanel').then((m) => m.default))

const TaskDialogs = onDemand(() => import('./TaskDialogs').then((m) => m.default))
type Removal = import('./TaskDialogs').Removal

// Ignore the saved title and prompt when deciding whether a live model selection was edited.
function sameSetup(a: SavedFlow, b: SavedFlow) {
  return (
    a.mode === b.mode &&
    a.demo === b.demo &&
    a.compare === b.compare &&
    a.lead === b.lead &&
    a.reviewer === b.reviewer &&
    (a.rounds ?? 0) === (b.rounds ?? 0) &&
    !!a.live === !!b.live &&
    !!a.auto === !!b.auto &&
    !!a.blind === !!b.blind &&
    a.callBudget === b.callBudget &&
    a.tokenLimit === b.tokenLimit &&
    JSON.stringify(a.steps) === JSON.stringify(b.steps)
  )
}

const initial: Draft = {
  prompt: '',
  mode: 'parallel',
  rounds: defaultRounds,
  live: true,
  slots: [],
  selected: [],
  demo: false,
}
const narrow = () => window.matchMedia('(max-width: 850px)').matches

type SavedComposer = {
  draft?: unknown
  source?: string
  context?: 'thread' | 'independent'
  follow?: boolean
}
type ParkedDraft = {
  key: string
  draft: Draft
  flowId?: string
  source?: string
  roomId: string
  temporary: boolean
}
function hasContent(draft: Draft) {
  return !!(
    draft.prompt.trim() ||
    draft.turns?.length ||
    draft.materials?.length ||
    draft.slots.some((s) => s.instruction?.trim())
  )
}
function linkedSource(value?: SavedComposer) {
  // Older drafts saved a stale source even after Start separately.
  return value?.context === 'thread' && typeof value.source === 'string' ? value.source : undefined
}
function restoreComposer(key = 'compose') {
  const value = readLocalDraft<SavedComposer>(key)
  const draft = portableDraft(value?.draft, sources)
  if (!draft) return
  const source = linkedSource(value)
  const run = source ? readHistory().find((r) => r.id === source) : undefined
  const turns =
    run && value?.follow ? (isSummary(run) ? undefined : continueThread(run, display, t)) : run?.thread?.turns
  if (turns?.length) return { draft: { ...draft, turns }, source }
  return {
    draft: { ...draft, answerSelection: undefined, excludedRounds: undefined },
    detached: !!value?.source,
  }
}

function saveComposer(draft: Draft, source?: string, key = 'compose') {
  if (!draft.prompt.trim()) return releaseDraft(key)
  const stored = portableDraft(draft, sources)
  if (!stored) return
  if (source && draft.turns?.length) void saveCheckedDraft(key, { draft: stored, context: 'thread', source })
  else {
    delete stored.answerSelection
    delete stored.excludedRounds
    void saveCheckedDraft(key, { draft: stored, context: 'independent' })
  }
}

function saveFollowUp(id: string, draft: Draft) {
  if (!draft.prompt.trim()) return releaseDraft('follow:' + id)
  const stored = portableDraft(draft, sources)
  if (stored) void saveCheckedDraft('follow:' + id, stored)
}

declare global {
  interface Window {
    concentusFlushHistory?: (exiting?: boolean) => Promise<boolean>
  }
}

class StaleCheckpoint extends HistoryConflict {}
class CheckpointLimit extends HistoryConflict {}

function App({ historyUnavailable }: { historyUnavailable: boolean }) {
  const uiLanguage = useLanguage()
  const [view, show] = useState<View>('compose')
  const [visitedWorkspace, setVisitedWorkspace] = useState(reviewOpen)
  const [workspaceBusy, setWorkspaceBusy] = useState(false)
  const [workspacePending, setWorkspacePending] = useState(false)
  const [workspaceDraft, setWorkspaceDraft] = useState<WorkspaceWork>()
  const [pendingFollowUp, setPendingFollowUp] = useState(false)
  const boardKeys = useBoardDrafts()
  const [pendingOpen, setPendingOpen] = useState(false)
  const [previousBoard, setPreviousBoard] = useState<string>()
  const [temporaryRuns, setTemporaryRuns] = useState<Run[]>([])
  const [entry, setEntry] = useState<{ id: string; prompt: string; pick: boolean; decision?: boolean }>()
  const [projectFiles, setProjectFiles] = useState<{
    files: File[]
    append: (text: string) => void
    prompt: string
  }>()
  const [boardOpen, setBoardOpen] = useState<string>()
  const [boardBusy, setBoardBusy] = useState(false)
  const [followRefresh, setFollowRefresh] = useState(0)
  const room = useRef<string>('')
  const runRooms = useRef(new Map<string, string>())
  const routeStamp = usePrivacyRevision()
  const [materialKey, setMaterialKey] = useState('')
  const previewKey = useRef('')
  const currentKey = useRef('')

  const [hasWorkspace, setHasWorkspace] = useState(false)
  const [previewSupported, setPreviewSupported] = useState(false)
  const [budgetSupported, setBudgetSupported] = useState(false)
  const [retry, setRetry] = useState<{ spec: Spec; source: Run; stamp: string }>()
  const [target, setTarget] = useState<Provider>()
  const [mineVisit, setMineVisit] = useState(0)
  const [mobile, setMobile] = useState(narrow)
  const [menu, setMenu] = useState(!mobile)
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('concentus:theme') === 'dark'
    } catch {
      return false
    }
  })
  const [clients, setClients] = useState<Client[]>([])
  const [catalog, setCatalog] = useState<Catalog>()
  // Client scans and background reads share a clock. A saved setting invalidates
  // all in-flight reads, even when they finish after the dialog has closed.
  const catalogRead = useRef(0)
  const acceptCatalog = useCallback((snapshot: Catalog) => {
    catalogRead.current++
    setCatalog(snapshot)
  }, [])
  const publisherImages = usePublisherImages(catalog?.iconSync?.revision)
  const [reviewNote, setReviewNote] = useState<string[]>([])
  const [canLogin, setLogin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [desktop, setDesktop] = useState(false)
  const [desktopUpdates, setDesktopUpdates] = useState(false)
  const [online, setOnline] = useState<boolean>()
  const lastSuccessful = useRef<LastScan>({ clients: [] })
  const [failedScan, setFailedScan] = useState<LastScan>()
  const canForceRefresh = useRef<boolean | undefined>(undefined)
  const [confirmStorage, setConfirmStorage] = useState(false)
  const [temporary, setTemporary] = useState(false)
  const transient = useRef(new Set<string>())
  const rememberDrafts = useDraftPreference()
  const savedKeys = useDraftIndex()
  const [parked, setParked] = useState<ParkedDraft[]>([])
  const [composerKey, setComposerKey] = useState(() => 'compose:' + crypto.randomUUID())
  const [editChoice, setEditChoice] = useState<Run>()
  const [restored] = useState(restoreComposer)
  const [draft, setDraft] = useState<Draft>(restored?.draft ?? initial)
  const composeSource = useRef(restored?.source)
  const revisionDraft = useRef(0)
  const unsent = useRef(!!restored)
  const savedRevision = useRef(0)
  const [history, setHistory] = useState(readHistory)
  const [removal, selectRemoval] = useState<Removal & { preview: Run[] }>()
  function askRemoval(value?: Removal) {
    selectRemoval(value && { ...value, preview: history })
  }
  useEffect(() => watchHistory(setHistory, () => unwritten.current?.id), [])
  const [current, setCurrent] = useState<Run | null>(null)
  const followDrafts = useRef(new Map<string, Draft>())
  const clearedFollow = useRef(new Set<string>())
  const [, syncDraftState] = useState(0)
  useEffect(() => {
    const cleared = () => {
      // Clear storage only. Visible and previously opened drafts stay in memory.
      for (const id of followDrafts.current.keys()) clearedFollow.current.add(id)
      syncDraftState((n) => n + 1)
      savedRevision.current = revisionDraft.current
    }
    window.addEventListener('concentus:drafts-cleared', cleared)
    return () => window.removeEventListener('concentus:drafts-cleared', cleared)
  }, [])
  function forgetFollowUp(id: string, submitted = false) {
    clearedFollow.current.delete(id)
    followDrafts.current.delete(id)
    if (submitted) releaseDraft('follow:' + id)
    else forgetDraftWrite('follow:' + id)
  }
  // Retire drafts when history is trimmed for space or deleted in another window.
  const previousHistory = useRef(history)
  useEffect(() => {
    const kept = new Set(history.map((item) => item.id))
    for (const item of previousHistory.current) if (!kept.has(item.id)) forgetFollowUp(item.id)
    if (previousHistory.current.some((row) => !kept.has(row.id)))
      setParked((all) =>
        all.map((p) => {
          if (!p.source || p.temporary || kept.has(p.source)) return p
          return {
            ...p,
            source: undefined,
            draft: {
              ...p.draft,
              turns: undefined,
              answerSelection: undefined,
              shareAnswers: undefined,
              excludedRounds: undefined,
              keepShared: undefined,
            },
          }
        }),
      )
    const source = composeSource.current
    if (source && !kept.has(source) && !transient.current.has(source)) {
      composeSource.current = undefined
      setDraft((old) => ({
        ...old,
        turns: undefined,
        answerSelection: undefined,
        shareAnswers: undefined,
        excludedRounds: undefined,
        keepShared: undefined,
      }))
      setReview(null)
      setUndo(undefined)
    }
    previousHistory.current = history
  }, [history])
  const [entryPoint, setEntryPoint] = useState<import('./ChatStream').SendOrigin>()
  const [active, setActive] = useState<Run | null>(null)
  const [draftReplies, setReplies] = useState<Record<number, string>>({})
  const pendingReplies = useRef(new Map<number, (value: string | null) => void>())
  const [message, setMessage] = useState('')
  useEffect(() => {
    setMessage('')
  }, [uiLanguage])
  const [review, setReview] = useState<Spec | null>(null)
  const confirmation = useRef<Spec | null>(null)
  confirmation.current = retry?.spec ?? review
  const finalizeSaved = useRef<(() => void) | undefined>(undefined)
  const viewing = useRef(0)
  // The confirmation can belong to New task or to a follow-up below a result.
  const [allowCorrection, setAllowCorrection] = useState(true)
  const reviewed = useRef<
    | {
        draft: Draft
        patch: (change: Partial<Draft>) => void
        plan?: ReturnType<typeof autoPlan>
        routing: ReturnType<typeof routingContext>
        backup?: Step
        redacted?: boolean
        scopeChanged?: boolean
      }
    | undefined
  >(undefined)
  const timer = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const running = useRef<Promise<void> | undefined>(undefined)
  useEffect(() => {
    window.concentusFlushHistory = async (exiting = false) => {
      if (exiting) {
        controller.current?.abort()
        await running.current
      }
      await flushDrafts()
      return (await flushHistory()) && !unwritten.current
    }
    return () => {
      delete window.concentusFlushHistory
    }
  }, [])
  const seeded = useRef(false)
  const revision = useRef<string | undefined>(undefined)
  const scan = useRef(0)
  const scanning = useRef(false)
  const manualScan = useRef(false)
  const [watching, setWatching] = useState(false)
  const [supportsWorkflows, setSupportsWorkflows] = useState(false)
  const [supportsDiscussions, setSupportsDiscussions] = useState(false)
  const [englishService, setEnglishService] = useState(false)
  const [supportsResume, setSupportsResume] = useState(false)
  const [supportsTeamResume, setSupportsTeamResume] = useState(false)
  const [independent, setIndependent] = useState(false)
  const [supportsBlind, setSupportsBlind] = useState(false)
  const [adaptive, setAdaptive] = useState(false)
  const [flowId, setFlowId] = useState<string>()
  const [undo, setUndo] = useState<ParkedDraft>()
  const [pendingFlow, setPendingFlow] = useState<SavedFlow>()
  const [unsaved, setUnsaved] = useState<Run>()
  const unsavedExport = useExportScope(unsaved)
  const unwritten = useRef<Run | undefined>(undefined)
  const [discardAnswer, askDiscardAnswer] = useState(false)
  const [storageOpen, setStorageOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!unsaved || desktop) return
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [unsaved, desktop])
  const notify = useCallback((msg: string) => {
    setUndo(undefined)
    setMessage(systemText(msg))
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setMessage('')
      setUndo(undefined)
    }, 5200)
  }, [])
  const library = useFlowLibrary(notify, clients, draft.slots)
  // Close obsolete details and follow-ups when another window removes a run.
  useEffect(() => {
    if (!current || active || unsaved?.id === current.id || transient.current.has(current.id)) return
    const next = history.find((item) => item.id === current.id)
    if (next) {
      if (sameRun(next, current) || view !== 'results') return
      if (!isSummary(next)) {
        setCurrent(next)
        return
      }
      // A recent-setup edit can replace the metadata of a large record.
      // Hydrate it in place and leave any unrelated confirmation alone.
      const ticket = viewing.current
      let disposed = false
      void changeHistory(undefined, false, [next.id]).then(
        (rows) => {
          if (disposed || ticket !== viewing.current || controller.current) return
          setHistory(rows)
          const row = rows.find((item) => item.id === next.id)
          if (row && !isSummary(row)) setCurrent(row)
        },
        () => {
          if (!disposed && ticket === viewing.current)
            notify(t('未能刷新这条记录，请重新打开。', 'Could not refresh this task. Open it again.'))
        },
      )
      return () => {
        disposed = true
      }
    }
    setCurrent(null)
    if (view === 'results') {
      setReview(null)
      setRetry(undefined)
      show('history')
    }
  }, [current, history, active, unsaved, view, notify])
  useEffect(() => {
    if (restored?.detached)
      notify(
        t(
          '未确认旧草稿的对话来源，已恢复为独立任务。需要前文时请从历史记录继续。',
          'Restored as a separate task because the original context was unclear. Open History to continue that conversation.',
        ),
      )
  }, [restored, notify])
  useEffect(() => {
    if (unreadableHistory().length)
      notify(
        t(
          '已隔离无法读取的历史，可在设置的本地存储中导出。',
          'Unreadable records isolated. Export them in Settings → Local storage.',
        ),
      )
  }, [notify])
  useEffect(() => {
    if (historyUnavailable)
      notify(
        t(
          '断点存储暂时不可用，当前显示的本机历史可能不完整。请检查存储后刷新。',
          'Checkpoint storage is unavailable. Local history may be incomplete. Check storage and reload.',
        ),
      )
  }, [historyUnavailable, notify])
  useEffect(() => {
    const openReview = () => {
      setVisitedWorkspace(true)
      show('workspace')
      if (narrow()) setMenu(false)
    }
    const failed = () =>
      notify(
        t(
          '草稿仅保留在当前窗口，本机存储不可用或已满。',
          'Draft is in this window only. Local storage is full or unavailable.',
        ),
      )
    const privateDraft = () =>
      notify(
        t(
          '敏感内容或检查未完成，草稿仅留在当前窗口。',
          'Sensitive text or incomplete check. Draft kept in this window only.',
        ),
      )
    const conflict = () =>
      notify(
        t(
          '另一页改过草稿。已保留两份，可在待处理内容中对比。',
          'Another tab edited this draft. Compare both versions in Pending work.',
        ),
      )
    window.addEventListener('concentus:draft-conflict', conflict)
    window.addEventListener('concentus:draft-private', privateDraft)
    window.addEventListener('concentus:review-open', openReview)
    window.addEventListener('concentus:draft-error', failed)
    return () => {
      window.removeEventListener('concentus:draft-conflict', conflict)
      window.removeEventListener('concentus:draft-private', privateDraft)
      window.removeEventListener('concentus:review-open', openReview)
      window.removeEventListener('concentus:draft-error', failed)
    }
  }, [notify])
  useEffect(() => {
    // Background model scans reconcile slots without extending a draft's lifetime.
    if (!rememberDrafts || temporary) return
    if (unsent.current && savedRevision.current !== revisionDraft.current) {
      savedRevision.current = revisionDraft.current
      saveComposer(draft, composeSource.current)
    }
  }, [draft, rememberDrafts, temporary])
  useEffect(() => {
    // First opt-in includes existing work. Re-enabling must not restore cleared text.
    if (rememberDrafts)
      for (const [id, pending] of followDrafts.current)
        if (!transient.current.has(id) && !clearedFollow.current.has(id)) saveFollowUp(id, pending)
  }, [rememberDrafts])
  function changingDraft() {
    revisionDraft.current++
    unsent.current = true
    draftChanged()
  }
  const selectedFlow = library.flows.find((f) => f.id === flowId)
  function nav(page: View) {
    void flushDrafts()
    viewing.current++
    setBoardOpen(undefined)
    if (page !== 'workspace') setProjectFiles(undefined)
    if (page === 'workspace') setVisitedWorkspace(true)
    if (page === 'results' && active) setCurrent(null)
    show(page)
    if (narrow()) setMenu(false)
    if (page !== 'results') window.scrollTo(0, 0)
  }
  function patch(change: Partial<Draft>) {
    changingDraft()
    if ('turns' in change && !change.turns?.length) {
      // Retire only our linked revision before saving the replacement. Even
      // a quota failure must not bring the old context back on reload.
      if (composeSource.current) releaseDraft('compose')
      composeSource.current = undefined
    }
    if (undo) {
      setUndo(undefined)
      setMessage('')
    }
    setDraft((old) => mergeDraft(old, change))
  }
  const refresh = useCallback(
    async (reason: 'normal' | 'return' | 'manual' | 'change' = 'normal', target?: Provider) => {
      const ticket = ++scan.current
      const catalogTicket = ++catalogRead.current
      const trace = startScan(ticket, reason)
      scanning.current = true
      const manual = reason === 'manual'
      manualScan.current = manual
      if (manual || !seeded.current) setLoading(true)
      try {
        const force = manual
          ? canForceRefresh.current !== false
          : reason === 'return' && !!canForceRefresh.current
        const data = await fetchClients(
          force,
          manual,
          (row) => {
            trace.record(row, true)
            if (ticket !== scan.current) return
            setClients((previous) => {
              if (ticket !== scan.current) return previous
              return previous.some((c) => c.id === row.id)
                ? previous.map((c) => (c.id === row.id ? row : c))
                : [...previous, row]
            })
          },
          target,
        )
        if (ticket !== scan.current) return trace.finish('stale')
        const scanned = incompleteClients(data.clients, data.failedClients, data.scanTimes)
        for (const row of scanned) if (!target || row.id === target) trace.record(row)
        const failed = scanned.filter((row) => row.scanIncomplete)
        trace.finish(failed.length ? 'partial' : 'applied')
        canForceRefresh.current = !!data.revision
        lastSuccessful.current = lastScan(scanned, lastSuccessful.current)
        setFailedScan(
          failed.length
            ? partialScan(
                lastSuccessful.current,
                failed.map((row) => row.id),
              )
            : undefined,
        )
        revision.current = data.revision
        setDesktop(data.desktop === true)
        setDesktopUpdates(data.desktop === true && data.desktopUpdates === true)
        setWatching(!!data.revision)
        setSupportsWorkflows(data.workflows === true)
        setHasWorkspace(data.workspaceSpeed === true)
        setPreviewSupported(data.workspacePreview === true)
        setBudgetSupported(data.budgetControls === true)
        const key = typeof data.materialKey === 'string' ? data.materialKey : ''
        if (currentKey.current && currentKey.current !== key) {
          setParked((all) =>
            all.map((p) => ({ ...p, draft: { ...p.draft, materials: unshare(p.draft.materials) } })),
          )
          setUndo(undefined)
          setDraft((old) => (old.materials?.length ? { ...old, materials: unshare(old.materials) } : old))
          for (const [id, row] of followDrafts.current)
            if (row.materials?.length)
              followDrafts.current.set(id, { ...row, materials: unshare(row.materials) })
          setFollowRefresh((v) => v + 1)
        }
        setPrivacyRevision(data.routeStamp)
        currentKey.current = key
        setMaterialKey(key)
        setSupportsDiscussions(data.discussions === true)
        setSupportsResume(data.resumeRelay === true)
        setSupportsTeamResume(data.resumeTeam === true)
        setIndependent(data.independent === true)
        setSupportsBlind(data.blindReview === true)
        setAdaptive(data.adaptiveDiscussion === true)
        setEnglishService(data.languages?.includes('en') === true)
        const list = [...scanned, ...webClients]
        setClients(list)
        if (catalogTicket === catalogRead.current) setCatalog(data.catalog)
        setLogin(data.canLogin)
        setOnline(true)
        if (manual && failed.length)
          notify(
            t('部分扫描未完成，可单独重试 · ', 'Partial scan. Retry individually · ') +
              failed.map((c) => sources[c.id].name).join(', '),
          )
        else if (manual && !force)
          notify(
            t(
              '仅重新读取列表，服务尚未确认支持强制刷新。',
              'List reloaded. Forced refresh support is unconfirmed.',
            ),
          )
        else if (manual)
          notify(
            list.some(
              (c: Client) =>
                (!target || c.id === target) &&
                (c.probeReason ||
                  c.discoveryError ||
                  c.qwenLogin === 'failed' ||
                  c.browserLogin === 'failed'),
            )
              ? t(
                  '已刷新，部分账号清单暂时不可用。',
                  'Refreshed. Some account model lists are temporarily unavailable.',
                )
              : target
                ? t('已单独刷新 ', 'Refreshed only ') + sources[target].name
                : t('已刷新客户端和模型列表。', 'Clients and models refreshed.'),
          )
        const first = !seeded.current
        seeded.current = true
        setDraft((d) => {
          if (!first || d.slots.length)
            return mergeDraft(d, { slots: reconcileSlots(d.slots, d.selected, list) })
          const slots = initialSlots(list)
          return {
            ...d,
            slots,
            mode: !d.auto && slots.length === 1 ? 'single' : d.mode,
            selected: slots.slice(0, d.mode === 'single' ? 1 : 2).map((s) => s.id),
          }
        })
      } catch (error) {
        if (ticket !== scan.current) return trace.finish('stale')
        trace.finish('failed')
        if (error instanceof UnsupportedRefresh) {
          if (!target) canForceRefresh.current = false
          if (manual)
            notify(
              target
                ? t(
                    '本地服务不支持单独刷新，请更新服务或使用顶部刷新。',
                    'Update the service or use Refresh at the top to check all clients.',
                  )
                : t('本地服务不支持强制刷新，请更新服务。', 'Update the local service to force a refresh.'),
            )
          return
        }
        const reachable =
          error instanceof ScanFailed ||
          (await api('status', undefined, AbortSignal.timeout(2500))
            .then((r) => r.json())
            .then((body) => body.status === 'ok')
            .catch(() => false))
        if (ticket !== scan.current) return
        // Previous rows are diagnostic hints only, never valid execution routes.
        setPrivacyRevision('')
        setOnline(reachable)
        if (target && reachable) {
          const previous = lastSuccessful.current
          setFailedScan((old) =>
            partialScan(previous, [target, ...(old?.partial ? old.clients.map((row) => row.id) : [])]),
          )
          setClients((old) => incompleteClients(old, [target]))
          notify(
            sources[target].name + t(' 未能刷新，请单独重试。', ' could not be checked. Retry this client.'),
          )
          return
        }
        setFailedScan(lastSuccessful.current)
        setWatching(false)
        revision.current = undefined
        setClients([])
        if (reason !== 'change')
          notify(
            reachable
              ? t(
                  '本地服务已连接，客户端扫描失败，请重新检查。',
                  'Connected locally. Client scan failed. Recheck clients.',
                )
              : t(
                  '无法连接本地服务，请检查启动窗口后刷新。',
                  'Cannot reach the local service. Check the launcher window and refresh.',
                ),
          )
      } finally {
        if (ticket === scan.current) {
          scanning.current = false
          manualScan.current = false
          setLoading(false)
        }
      }
    },
    [notify],
  )
  useEffect(() => {
    void refresh()
    const onResize = (e: MediaQueryListEvent) => {
      setMobile(e.matches)
      setMenu(!e.matches)
    }
    const mq = window.matchMedia('(max-width: 850px)')
    mq.addEventListener('change', onResize)
    return () => mq.removeEventListener('change', onResize)
  }, [refresh])
  useEffect(() => {
    if (!catalog) return
    const timer = window.setInterval(
      () => {
        if (document.hidden) return
        if (scanning.current) return
        const ticket = ++catalogRead.current
        void api('catalog')
          .then((r) => r.json())
          .then((snapshot) => {
            if (ticket === catalogRead.current) setCatalog(snapshot)
          })
          .catch(() => {})
      },
      catalog.syncing || catalog.iconSync?.active ? 2500 : 120000,
    )
    return () => clearInterval(timer)
  }, [catalog])
  useEffect(() => {
    const next = Math.min(...clients.map((c) => c.expiresAt ?? Infinity))
    if (!Number.isFinite(next)) return
    const id = window.setTimeout(() => void refresh(), Math.max(0, next - Date.now()) + 100)
    return () => clearTimeout(id)
  }, [clients, refresh])
  const loginPending = clients.some(
    (c) =>
      c.qwenLogin === 'starting' ||
      c.qwenLogin === 'waiting' ||
      c.browserLogin === 'starting' ||
      c.browserLogin === 'waiting' ||
      c.browserLogin === 'verifying',
  )
  const settingUp = loginPending || clients.some(setupBusy)
  useEffect(() => {
    let checking = false
    let focusTimer = 0
    let disposed = false
    async function check() {
      if (checking || scanning.current || document.hidden) return
      if (!revision.current) {
        if (!seeded.current || !watching) await refresh('change')
        return
      }
      checking = true
      const ticket = scan.current
      try {
        const data = await (await api('watch')).json()
        if (!disposed && ticket === scan.current && data.revision !== revision.current)
          await refresh('change')
      } catch {
        if (!disposed && ticket === scan.current) await refresh('change')
      } finally {
        checking = false
      }
    }
    function onReturn() {
      window.clearTimeout(focusTimer)
      // A pending focus timer must never supersede the user's newer check.
      if (manualScan.current) return
      const generation = scan.current
      if (!document.hidden)
        focusTimer = window.setTimeout(() => {
          if (!disposed && !document.hidden && generation === scan.current && !manualScan.current)
            void refresh('return')
        }, 180)
    }
    const id = window.setInterval(check, settingUp ? 1200 : watching ? 5000 : 20000)
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      disposed = true
      window.clearInterval(id)
      window.clearTimeout(focusTimer)
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [refresh, watching, settingUp])

  function useClient(provider: Provider) {
    const c = clients.find((item) => item.id === provider)!
    const existing = draft.slots.find(
      (s) =>
        s.provider === provider &&
        (!s.policy || s.policy === 'fixed') &&
        routeAvailable(s, c) &&
        (c.qwenLogin !== 'connected' || s.model === (c.verifiedModels?.[0] ?? '')) &&
        (!isCloud(provider) || s.model === c.models[0]),
    )
    const s = existing || slot(provider, c.verifiedModels?.[0] || c.models[0])
    const selected = draft.selected.filter((id) => {
      const current = draft.slots.find((t) => t.id === id)
      return (
        id !== s.id &&
        current &&
        !(c.qwenLogin === 'connected' && current.provider === provider) &&
        !isWeb(current.provider) &&
        routeAvailable(
          current,
          clients.find((c) => c.id === current.provider),
        )
      )
    })
    const ids = draft.mode === 'single' || isWeb(provider) ? [s.id] : [...selected, s.id]
    patch({
      slots: existing ? draft.slots : [...draft.slots, s],
      selected: ids,
      demo: false,
      mode: !draft.auto && ids.length === 1 ? 'single' : draft.mode,
      ...(ids.length === 1 && draft.blind && { blind: undefined, live: true, rounds: defaultRounds }),
    })
    nav('compose')
    notify(t('已选择 ', 'Selected ') + sources[provider].name)
  }
  function useRanked(steps: Step[], mode: Mode, compare = false) {
    const group = steps.map(
      ({ provider, model }) =>
        draft.slots.find(
          (s) => s.provider === provider && s.model === model && (!s.policy || s.policy === 'fixed'),
        ) ?? slot(provider, model),
    )
    patch({
      mode,
      compare,
      auto: undefined,
      ...(draft.blind &&
        (mode !== 'parallel' || compare) && { blind: undefined, live: true, rounds: defaultRounds }),
      lead: undefined,
      reviewer: undefined,
      demo: false,
      slots: [...group, ...draft.slots.filter((s) => !group.includes(s))],
      selected: group.map((s) => s.id),
    })
    nav('compose')
  }
  function webGroup(mode: 'parallel' | 'relay') {
    useRanked(
      webIds.map((provider) => ({ provider, model: '', instruction: '' })),
      mode,
      true,
    )
    notify(
      mode === 'parallel'
        ? t(
            '已选择三个网页版，分别回填即可对比。',
            'Three web providers selected. Paste their replies here to compare.',
          )
        : t(
            '已安排三棒，回填未完成的交接内容后继续。',
            'Three relay steps selected. Paste each unfinished response to continue.',
          ),
    )
  }
  function demo() {
    let slots = draft.slots.filter((s) => !fromList(s.provider) || s.model)
    if (slots.length < 2) slots = initialSlots([])
    const ids = draft.selected.filter((id) => slots.some((s) => s.id === id))
    const count = draft.auto || draft.mode === 'single' ? 1 : 2
    patch({
      demo: true,
      slots,
      selected: ids.length >= count ? ids : slots.slice(0, count).map((s) => s.id),
      prompt:
        draft.prompt ||
        t(
          '为周末读书会拟一个主题和讨论问题。',
          'Suggest a theme and discussion question for a weekend book club.',
        ),
    })
    setReview(null)
    nav('compose')
  }
  function draftFromRun(run: Run): Draft {
    const slots =
      (run.automatic ? run.autoPool : undefined)?.map((s) => ({
        ...slot(s.provider, s.model),
        policy: s.policy,
        budget: s.budget,
      })) ?? run.steps.map((s) => slot(s.provider, s.model, s.instruction))
    const selected = slots.map((s) => s.id)
    return {
      prompt: question(run),
      turns: run.thread?.turns,
      ...(run.mode === 'single' && run.thread?.isolated && { shareAnswers: false }),
      mode: run.automatic || run.team?.auto ? 'parallel' : run.mode,
      auto: run.automatic || run.team?.auto,
      demo: run.demo ?? false,
      slots: reconcileSlots(slots, selected, clients),
      selected,
      compare: run.mode === 'parallel' && !run.team,
      lead: run.team && !run.team.auto ? slots[run.team.lead].id : undefined,
      rounds: run.team ? (run.team.rounds ?? 0) : defaultRounds,
      live: run.team ? !!run.team.live : true,
      blind: run.team?.blind,
      callBudget: run.team?.auto ? undefined : run.team?.callBudget,
      reviewer:
        run.team && !run.team.auto && run.team.reviewer !== run.team.lead
          ? slots[run.team.reviewer].id
          : undefined,
      tokenLimit: run.tokenLimit,
    }
  }
  function followUpDraft(run: Run, turns = continueThread(run, display, t)): Draft {
    const saved =
      followDrafts.current.get(run.id) ?? portableDraft(readLocalDraft('follow:' + run.id), sources)
    const next = saved ?? draftFromRun(run)
    // Offer models added on New task too, without duplicating the ones just used.
    const known = new Set(next.slots.map((s) => s.provider + '|' + s.model))
    const extra = draft.slots.filter((s) => !known.has(s.provider + '|' + s.model))
    return {
      ...next,
      prompt: saved?.prompt ?? '',
      slots: reconcileSlots([...next.slots, ...extra], next.selected, clients),
      turns,
      // A legacy sequential rewrite has no roles or token budget to carry on.
      tokenLimit: next.tokenLimit ?? 4096,
    }
  }
  function edit(run: Run) {
    if (unsent.current && hasContent(draft)) return setEditChoice(run)
    startEdit(run)
  }
  function startEdit(run: Run, keep = false) {
    setEditChoice(undefined)
    if (keep) parkCurrent()
    else if (!temporary) releaseDraft('compose')
    setComposerKey('compose:' + crypto.randomUUID())
    setUndo(undefined)
    setTemporary(transient.current.has(run.id))
    changingDraft()
    composeSource.current = run.thread ? run.id : undefined
    room.current = runRooms.current.get(run.id) ?? ''
    setDraft(draftFromRun(run))
    if (hasInputs(run))
      notify(
        t(
          '附件未随修改任务自动带入，请按需重新选择。',
          'Materials are not reattached when editing. Add them again as needed.',
        ),
      )
    setFlowId(undefined)
    if (run.mode === 'relay' && !run.tokenLimit)
      notify(
        t(
          '已切换到按 Token 预算续写，旧版分步要求只在历史中保留。',
          'Switched to token-based relay. Previous step instructions are still in History.',
        ),
      )
    nav('compose')
  }
  function confirmRemoval() {
    if (!removal) return
    const busy = () => {
      askRemoval(undefined)
      notify(
        t(
          '任务结束后可删除历史，避免重新写入。',
          'Wait for the running task to finish before deleting history.',
        ),
      )
    }
    if (removal.kind === 'recent') return void removeStoredTask()
    if (controller.current) return busy()
    void withRunLock(removeStoredTask).catch(busy)
  }
  async function removeStoredTask() {
    if (!removal) return
    askRemoval(undefined)
    if (unsaved && removal.kind === 'history' && (!removal.run || removal.run.id === unsaved.id))
      return notify(t('请先保存或放弃未保存的结果。', 'Save or discard the unsaved result first.'))
    let next: Run[]
    let reopened: Run | undefined
    try {
      next = await changeHistory(
        (all) => {
          if (!sameHistory(removal.preview, all)) throw new HistoryConflict()
          const updated =
            removal.kind === 'recent'
              ? hideRecent(all, sources, removal.flow)
              : removal.run
                ? removeTask(all, removal.run.id)
                : []
          if (overflowsCheckpoints(all, updated)) throw new CheckpointLimit()
          // The transaction has hydrated the bodies. Its return value may
          // contain only summaries, which must never feed detail or export.
          if (removal.kind === 'history' && removal.run && current?.resumedBy === removal.run.id)
            reopened = updated.find((run) => run.id === current.id)
          return updated
        },
        removal.kind === 'history' && !removal.run,
        'all',
        removal.kind === 'history' ? 'cleanup' : undefined,
      )
      setHistory(next)
      if (removal.kind === 'history' && !historyCleanupVerified(next))
        return notify(
          t(
            '仍有本地副本无法核实，请在设置中检查本地存储。',
            'Some local copies could not be verified. Review Local storage in Settings.',
          ),
        )
    } catch (error) {
      if (error instanceof CheckpointLimit)
        return notify(
          t(
            '删除这条续跑记录会重新打开上一个断点，超过 20 条上限。请先清理一个未完成任务。',
            'Deleting this continuation would reopen a checkpoint beyond the 20-task limit. Remove another unfinished task first.',
          ),
        )
      if (error instanceof HistoryConflict) {
        if (error.message === 'legacy')
          return notify(
            t(
              '旧版记录尚未合并，未删除。请在设置 → 本地存储中核对。',
              'Older history is pending. Nothing was deleted. Check Settings → Local storage.',
            ),
          )
        void changeHistory().then(setHistory, () => {})
        return notify(
          t('历史已更新，请核对后重新删除。', 'History changed. Review it again before deleting.'),
        )
      }
      return notify(
        t('无法更新浏览器历史，未保存更改。', 'Unable to update history. Your changes were not saved.'),
      )
    }
    if (reopened) {
      const parent = reopened
      setCurrent((shown) => (shown?.id === parent.id ? parent : shown))
    }
    if (removal.kind === 'history' && current && (!removal.run || current.id === removal.run.id)) {
      setCurrent(null)
      if (!active && view === 'results') nav('history')
    }
    notify(
      removal.kind === 'recent'
        ? removal.flow
          ? t('已从最近移除', 'Removed from recent setups')
          : t('已清空最近组合', 'Recent setups cleared')
        : removal.run
          ? t('已删除记录', 'Task deleted')
          : t('已清空历史记录', 'History cleared'),
    )
  }
  async function run(spec: Spec, source?: Run, backup?: Step, pins?: Record<string, string>) {
    if (!independent && spec.team?.independent)
      return notify(
        t(
          '独立首答需要更新本地服务，任务未发送。',
          'Update the local service for independent drafts. Nothing was sent.',
        ),
      )
    if (unwritten.current) return notify(t('请先处理未保存的回答。', 'Resolve the unsaved answer first.'))
    if (
      hasInputs(spec) &&
      (!materialKey || currentKey.current !== (source ? materialKey : previewKey.current))
    ) {
      setReview(null)
      return notify(
        t('附件连接已变化，请刷新并重新核对。', 'Attachment routes changed. Refresh and review again.'),
      )
    }
    if (boardBusy || workspaceBusy)
      return notify(t('请等待工作区任务结束。', 'Wait for the workspace task to finish.'))
    if (controller.current) return
    const approvedStamp = spec.limits ? budgetPlan.plan?.stamp : undefined
    if (spec.limits) {
      if (!budgetSupported)
        return notify(t('请更新本地服务后再使用任务预算。', 'Update the local service to use task budgets.'))
      if (!approvedStamp || !(await budgetPlan.verify()) || confirmation.current !== spec) return
      try {
        const comparison = source && comparisonPlan(source)
        const steps = comparison ? comparisonRequest(spec, comparison.remaining).steps : budgetSteps(spec)
        validateRoutes(validateLimits(spec.limits, spec.language), steps, spec.language)
        if (spec.tokenLimit && spec.limits.outputTokens)
          spec = { ...spec, tokenLimit: Math.min(spec.tokenLimit, spec.limits.outputTokens) }
      } catch (error) {
        return notify((error as Error).message)
      }
    }
    if (
      !spec.demo &&
      (!routeStamp || privacyRevision() !== routeStamp || (retry && retry.stamp !== routeStamp))
    )
      return notify(t('连接已变化，请重新核对。', 'Connection changed. Review again.'))
    setRetry(undefined)
    setReview(null)
    const start = () => {
      if (controller.current || unwritten.current) return
      const job = dispatchTask(spec, source, approvedStamp, source ? undefined : backup, pins)
      running.current = job
      return job.finally(() => {
        if (running.current === job) running.current = undefined
      })
    }
    try {
      await withRunLock(start)
    } catch (error) {
      notify(
        error instanceof HistoryConflict
          ? t('另一窗口正在执行任务，请稍后再试。', 'A task is running in another window. Try again later.')
          : t('无法确认任务状态，请检查本机存储。', 'Could not verify the task state. Check local storage.'),
      )
    }
  }
  async function dispatchTask(
    spec: Spec,
    source?: Run,
    approvedStamp?: string,
    backup?: Step,
    pins?: Record<string, string>,
  ) {
    if (controller.current) return
    const followId = !source && view === 'results' ? current?.id : undefined
    const ephemeral = !source && (followId ? transient.current.has(followId) : temporary)
    const submitted = revisionDraft.current
    setUndo(undefined)
    setMessage('')
    const cancel = new AbortController()
    controller.current = cancel
    setReplies({})
    const { resume, resumeTeam, thread = source?.thread, ...base } = spec
    // Earlier turns are already in the prompt. Keep the display copy in this browser.
    const { materialCounts, ...wire } = base
    const request: Spec = { ...wire, ...(resume && { resume }), ...(resumeTeam && { resumeTeam }) }
    const comparison = source && comparisonPlan(source)
    const carried: (Result | undefined)[] = resume
      ? carriedResults(resume, spec.language)
      : (comparison?.carried ?? [])
    if (source && resumeTeam) {
      for (const { index } of [...resumeTeam.rows, ...(resumeTeam.quiet ?? [])]) {
        const { inputTokens, outputTokens, ...row } = source.results[index]
        carried[index] = { ...row, carried: true }
      }
    }
    // Candidate routes stay local. The request above contains only approved participants.
    const pool = spec.automatic
      ? source
        ? source.autoPool
        : reviewed.current && autoPool(reviewed.current.draft)
      : undefined
    // A standalone review retry has one recipient. Keep its correction request
    // on the wire and the original question in the conversation and history.
    const reviewRetry =
      source?.automatic &&
      source.mode === 'single' &&
      source.steps.length === 2 &&
      !spec.automatic &&
      spec.mode === 'single' &&
      spec.steps.length === 1 &&
      spec.steps[0].provider === source.steps[1].provider &&
      spec.steps[0].model === source.steps[1].model
    let task: Run = {
      ...base,
      ...(reviewRetry && {
        prompt: source.prompt,
        correctionChecks: source.correctionChecks,
        reviewInput: spec.prompt === source.prompt ? 'original' : 'guided',
      }),
      ...(pool && { autoPool: pool }),
      ...(source && { prior: continuationTotals(source) }),
      ...(thread && { thread: followId ? { ...thread, parentId: followId } : thread }),
      time: Date.now(),
      id: crypto.randomUUID(),
      results: runRows(spec).map((_, i) => carried[i] ?? { status: 'waiting' }),
    }
    const priorRoom =
      followId && !thread
        ? undefined
        : source || followId
          ? runRooms.current.get(source?.id ?? followId!)
          : room.current
    // Keep the editor on screen until the conversation and stop controls are ready.
    const ticket = viewing.current
    let execution: typeof import('./taskExecution')
    const submittedPlan = reviewed.current
    try {
      ;[execution] = await Promise.all([import('./taskExecution'), Results.prepare()])
      const selection = source
        ? source.selection
        : !spec.demo && submittedPlan
          ? execution.selectionDetails(submittedPlan)
          : undefined
      if (selection?.length === task.steps.length) task.selection = selection
    } catch {
      controller.current = null
      notify(
        t(
          '对话加载失败，任务未发送。请检查本地服务并刷新。',
          'Conversation could not load. Nothing was sent. Check the local service and reload.',
        ),
      )
      return
    }
    const approval = execution.apiApproval(task, clients, source, backup)
    if (approval) {
      task.apiTaskId = approval.taskId
      task.apiCalls = approval.prior
      if (source) {
        try {
          await execution.checkContinuation(
            comparison ? comparisonRequest(spec, comparison.remaining) : request,
            approval,
            cancel.signal,
          )
        } catch (error) {
          controller.current = null
          return notify((error as Error).message)
        }
      }
    }
    let privacy: typeof import('./privacyGate')
    try {
      privacy = await import('./privacyGate')
      if (!(await privacy.safeToStore(JSON.stringify(task)))) {
        controller.current = null
        if (!ephemeral) void import('./privacyEvents').then((m) => m.recordPrivacyEvent('blocked'))
        notify(privacy.blockMessage())
        return
      }
      if (!ephemeral) {
        await flushDrafts()
        await prepareHistory()
      }
    } catch {
      controller.current = null
      notify(
        t(
          '无法打开本地任务记录，任务未发送。请检查本机存储后重试。',
          'Could not open local task history. Nothing was sent. Check storage and retry.',
        ),
      )
      return
    }
    if (!spec.demo && privacyRevision() !== routeStamp) {
      controller.current = null
      return notify(t('连接已变化，请重新核对。', 'Connection changed. Review again.'))
    }
    if (viewing.current !== ticket || cancel.signal.aborted) {
      controller.current = null
      return
    }
    if (ephemeral) transient.current.add(task.id)
    else if (priorRoom) runRooms.current.set(task.id, priorRoom)
    const box = source ? undefined : document.querySelector('.task-home .composer')?.getBoundingClientRect()
    const questionTop = followId
      ? document.querySelector('.chat-latest > .user-message')?.getBoundingClientRect().top
      : undefined
    setEntryPoint({ id: task.id, parent: followId, box, questionTop })
    setCurrent(null)
    setActive(task)
    nav('results')
    // Never dispatch a continuation until its source and the new run ID
    // have been committed together. Also protects clients without Web Locks.
    function persist(snapshot: Run, first = false) {
      return changeHistory(
        (all) => {
          if (first) {
            if (source && !unchangedSource(all, source)) throw new StaleCheckpoint()
          } else if (!all.some((item) => item.id === snapshot.id && !item.resumedBy)) {
            throw new StaleCheckpoint()
          }
          const next = recordTask(all, snapshot, first ? source?.id : undefined)
          if (first && overflowsCheckpoints(all, next)) throw new CheckpointLimit()
          return retainedHistory(next)
        },
        false,
        first && source ? [source.id] : [],
      )
    }
    try {
      if (!ephemeral) await persist(taskSnapshot(task), true)
    } catch (error) {
      controller.current = null
      setActive(null)
      const saved = readHistory()
      setHistory(saved)
      setCurrent(source ?? current)
      nav(view)
      if (error instanceof CheckpointLimit)
        return notify(
          t(
            '无法保存初始断点，任务未发送。已达到 20 个未完成任务上限，请先续跑或清理一个任务。',
            'Nothing was sent. All 20 checkpoint slots are in use. Resume or remove an unfinished task first.',
          ),
        )
      notify(
        error instanceof StaleCheckpoint
          ? t(
              '断点已更新或删除，请重新打开历史记录。',
              'The checkpoint changed or was deleted. Reopen it in History.',
            )
          : t(
              '无法保存初始断点，任务未发送。请检查本机存储或清理未完成任务。',
              'The initial checkpoint could not be saved. Nothing was sent. Check storage or clear unfinished tasks.',
            ),
      )
      return
    }
    const retire =
      !ephemeral && (source || submitted === revisionDraft.current)
        ? submittedDraft(followId ? 'follow:' + followId : 'compose', task.id, source?.id)
        : undefined
    // Paint partial text at most once per frame. Never put stream fragments
    // into the history, even while waiting for an earlier disk commit.
    let frame = 0
    let warned = false
    const protect = privacy.guardReplies()
    let writing = Promise.resolve()
    function checkpoint(snapshot: Run) {
      if (ephemeral) return Promise.resolve(history)
      // Preserve commit order even when two privacy checks take different times.
      const saved = writing.then(async () => persist(await protect(snapshot)))
      writing = saved.then(
        () => {},
        () => {},
      )
      return saved.catch(() => {
        if (!warned)
          notify(t('断点保存失败，请导出重要结果。', 'Checkpoint unavailable. Export any important results.'))
        warned = true
        return undefined
      })
    }
    function update(index: number, result: Result) {
      if (controller.current !== cancel || cancel.signal.aborted || !task.results[index]) return
      if (result.apiCalls) {
        const { apiCalls, ...row } = result
        task = { ...task, apiCalls }
        result = row
      }
      if (result.budget) {
        const { budget, ...row } = result
        task = { ...task, budget }
        result = row
      }
      const old = task.results[index]
      if (result.delta !== undefined) {
        if (old.status !== 'running' || typeof result.delta !== 'string') return
        if (!spec.team?.live && (spec.team || spec.mode === 'relay')) return
        const output = (old.output ?? '') + result.delta
        task = { ...task, results: task.results.map((r, i) => (i === index ? { ...old, output } : r)) }
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            if (controller.current === cancel && !cancel.signal.aborted) setActive(task)
          })
        return
      }
      // Accounting frames update an admitted call without replacing its draft.
      if (result.status === 'running' && old.status === 'running') result = { ...old, ...result }
      // A large continuation only transports the excerpts the reviewer sees.
      // The full source was checked under the history lock before dispatch.
      if (result.carried && old.carried && result.status === 'done' && old.output !== undefined)
        result = { ...result, output: old.output }
      task = { ...task, results: task.results.map((r, i) => (i === index ? result : r)) }
      setActive(task)
      if (
        !result.carried &&
        (result.status === 'done' ||
          result.status === 'error' ||
          // A provider can bill an uncapped request before any answer arrives.
          // Dispatch and accounting updates are durable, never streaming deltas.
          (result.status === 'running' && !task.demo) ||
          (result.status === 'skipped' && result.attempted))
      )
        void checkpoint(taskSnapshot(task))
    }
    function handoff(index: number, webPrompt: string) {
      return new Promise<string | null>((resolve, reject) => {
        const { signal } = cancel
        signal.throwIfAborted()
        function abort() {
          pendingReplies.current.delete(index)
          reject(signal.reason)
        }
        signal.addEventListener('abort', abort, { once: true })
        pendingReplies.current.set(index, (value) => {
          pendingReplies.current.delete(index)
          signal.removeEventListener('abort', abort)
          resolve(value)
        })
        update(index, { ...task.results[index], status: 'handoff', webPrompt })
      })
    }
    try {
      const originalIndex = (i: number) => comparison?.remaining[i] ?? i
      await execution.runMixed(
        comparison ? comparisonRequest(spec, comparison.remaining) : request,
        cancel.signal,
        (index, row) => update(originalIndex(index), row),
        (s, signal, update, reply) =>
          execution.stream(s, signal, update, reply, approvedStamp, materialKey, approval, routeStamp, pins),
        (index, prompt) => handoff(originalIndex(index), prompt),
        spec.team?.blind
          ? supportsBlind
          : adaptive || (!spec.team?.live && supportsDiscussions && !exceedsLegacyCapacity(spec)),
        englishService,
      )
      const correction = execution.correctionRequest(spec, task.results[0], backup)
      if (correction && !cancel.signal.aborted) {
        // Keep both calls and both usage records. Only the new, independently
        // constructed single request leaves this browser. No recursive retry.
        const first = task.results[0]
        task = {
          ...task,
          correctionChecks: execution.checkAnswer(spec.prompt, first.output ?? '').failed,
          reviewInput: correction.prompt === spec.prompt ? 'original' : 'guided',
          steps: [...task.steps, ...correction.steps],
          results: [first, { status: 'waiting' }],
        }
        setActive(task)
        if (!(await checkpoint(taskSnapshot(task))))
          throw Error(
            t('无法保存复核记录，未发起额外调用。', 'Could not save the review. No extra call was made.'),
          )
        cancel.signal.throwIfAborted()
        await execution.stream(
          correction,
          cancel.signal,
          (_, row) => update(1, row),
          undefined,
          undefined,
          undefined,
          approval,
          routeStamp,
          pins,
        )
      }
    } catch (e) {
      const error = cancel.signal.aborted ? t('已手动停止。', 'Stopped manually.') : (e as Error).message
      task = {
        ...task,
        results: taskSnapshot(task).results.map((r, i) =>
          ['running', 'waiting', 'handoff'].includes(task.results[i].status)
            ? {
                ...r,
                status: cancel.signal.aborted ? 'stopped' : 'error',
                ...(task.results[i].output &&
                  isCloud(runRows(task)[i].provider) && { output: task.results[i].output }),
                error,
              }
            : r,
        ),
      }
    } finally {
      if (frame) cancelAnimationFrame(frame)
      cancel.abort()
      pendingReplies.current.clear()
      setReplies({})
      await writing
      task = ephemeral ? taskSnapshot(task) : await protect(taskSnapshot(task))
      execution.recordDispatch(task)
      const recorded = await checkpoint(task)
      controller.current = null
      if (recorded && !ephemeral) setHistory(recorded)
      unwritten.current = recorded ? undefined : await protect(task)
      setUnsaved(unwritten.current)
      const finishDraft = () => {
        execution.rememberTask(task)
        if (task.interrupted) return
        if (source) {
          const restored = retire?.()
          if (restored?.startsWith('compose:')) setParked((all) => all.filter((p) => p.key !== restored))
          if (restored?.startsWith('follow:')) followDrafts.current.delete(restored.slice(7))
          if (restored === 'compose') unsent.current = false
          return
        }
        if (followId) forgetFollowUp(followId, true)
        else if (submitted === revisionDraft.current) {
          unsent.current = false
          releaseDraft('compose')
        }
      }
      if (ephemeral) {
        setTemporaryRuns((old) => [...old, task])
        if (followId) followDrafts.current.delete(followId)
        else if (submitted === revisionDraft.current) {
          unsent.current = false
          setDraft((old) => ({
            ...old,
            prompt: '',
            materials: undefined,
            turns: undefined,
            answerSelection: undefined,
            excludedRounds: undefined,
            keepShared: undefined,
            shareAnswers: undefined,
          }))
        }
      } else if (recorded) finishDraft()
      finalizeSaved.current = recorded ? undefined : finishDraft
      setCurrent(task)
      setActive(null)
      if (!spec.demo && spec.steps.some((s) => category(s.provider) !== '本机客户端')) void refresh()
    }
  }
  function start(draft: Draft, patch: (change: Partial<Draft>) => void, copy?: Spec) {
    if (unwritten.current) return notify(t('请先处理未保存的回答。', 'Resolve the unsaved answer first.'))
    if (controller.current || (!copy && (review || document.querySelector('dialog[open]')))) return
    const previous = copy ? reviewed.current : undefined
    if (copy && draft.materials?.length && previewKey.current !== currentKey.current) {
      setReview(null)
      return notify(t('资料连接已变化，请重新核对。', 'Material routes changed. Review again.'))
    }
    const limit = draft.turns?.length ? maxQuestion : maxPrompt
    if (!draft.prompt.trim() || draft.prompt.length > limit) {
      document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
      return notify(
        t(
          '请输入 1 到 ' + limit + ' 个字符的任务描述。',
          'Enter a task between 1 and ' + limit.toLocaleString('en') + ' characters.',
        ),
      )
    }
    const routing = routingContext(draft)
    const plan = draft.auto ? autoPlan(draft, routing) : undefined
    const requested = plan?.selected ?? draft.selected
    const steps = requested.map((id) => draft.slots.find((s) => s.id === id)!)
    if (plan && draft.selected.length) {
      try {
        autoPool(draft)
      } catch {
        return notify(t('请检查候选模型。', 'Check the candidate models.'))
      }
    }
    if (steps.some((s) => !s)) return notify(t('请重新选择模型。', 'Please select your models again.'))
    if (steps.length < (plan || draft.mode === 'single' ? 1 : 2))
      return notify(
        plan || draft.mode === 'single'
          ? t('请选择一个模型。', 'Choose one model.')
          : t('请至少选择两个模型。', 'Select at least two models.'),
      )
    const items = withAccounts(catalog?.items ?? builtins, clients)
    const selected: Step[] = []
    const notes: string[] = []
    try {
      for (const s of steps) {
        const { step: resolved, reason } = draft.demo
          ? { step: { provider: s.provider, model: s.model, instruction: s.instruction }, reason: '' }
          : chooseModelWithReason(s, items, clients, language())
        if (
          !draft.demo &&
          resolved.provider === 'openrouter' &&
          items.some((m) => m.router === resolved.model && inactive(m, new Date().toISOString().slice(0, 10)))
        )
          throw Error(
            resolved.model +
              t(' 已下架或到期，请更换模型。', ' is no longer available. Choose another model.'),
          )
        if (s.policy && s.policy !== 'fixed')
          notes.push(
            t('第 ', 'Step ') +
              (selected.length + 1) +
              t(' 步 · ', ' · ') +
              policyLabels[s.policy] +
              '　' +
              display(resolved) +
              (reason ? ' · ' + reason : ''),
          )
        else if (reason) notes.push(display(resolved) + ' · ' + reason)
        selected.push(resolved)
      }
    } catch (e) {
      return notify((e as Error).message)
    }
    if (
      new Set(selected.map((s) => s.provider + '|' + (plan ? s.model.toLowerCase() : s.model))).size <
      selected.length
    ) {
      if (plan)
        return notify(
          t(
            '自动协作需要不同的模型，请更换重复型号。',
            'Auto requires distinct models. Replace the duplicate selection.',
          ),
        )
      if (!draft.demo && draft.mode === 'parallel' && !draft.compare && draft.blind)
        return notify(systemText('匿名互评需要不同的模型，请更换重复的型号。'))
      notes.push(
        t(
          '有多个步骤选中了同一模型，将分别调用并计费。',
          'The same model appears more than once. Each call is billed separately.',
        ),
      )
    }
    const separate =
      !plan &&
      !draft.demo &&
      ((draft.mode === 'parallel' && draft.compare) ||
        (draft.mode === 'single' && draft.shareAnswers === false)) &&
      !draft.shareAnswers &&
      optionsOf(draft.turns?.at(-1))?.length
    const context =
      !separate && draft.turns?.length
        ? threadPrompt(draft.prompt, draft.turns, t, draft.answerSelection, {
            excludedRounds: draft.excludedRounds,
            keepShared: draft.keepShared,
            recipients: selected,
          })
        : undefined
    if (context?.error) return notify(context.error)
    if (context?.answers.length) {
      const previous = optionsOf(draft.turns?.at(-1)) ?? []
      const added = selected.filter(
        (step) =>
          !previous.some(
            (option) =>
              option.provider === step.provider &&
              option.model === step.model &&
              context.answers.some((answer) => answer.id === option.id),
          ),
      )
      if (added.length)
        notes.push(
          t(
            '以下模型也将收到其他模型的回答与引文 · ',
            'Additional recipients of other models’ answers and quotes · ',
          ) + added.map(display).join(t('、', ', ')),
        )
    }
    if (context && plan && !draft.demo)
      notes.push(
        t('本次接收历史上下文的模型：', 'Recipients of prior context · ') +
          selected.map(display).join(t('、', ', ')),
      )
    if (context)
      notes.unshift(
        (context.answers.length
          ? t('最近一轮引用回答 ', 'Answers from the latest turn ') +
            context.answers.map((a) => '#' + a.id).join(', ') +
            t('。', '. ')
          : t('会附上先前的问答。', 'Earlier turns are included. ')) +
          (context.warning
            ? context.warning +
              t('接收者 · ', 'Recipients · ') +
              selected.map(display).join(t('、', ', ')) +
              t('。', '. ')
            : '') +
          (context.filtered
            ? t('已按轮次与作者范围筛选上文。', 'History filtered by turn and author. ')
            : '') +
          (context.shortened
            ? t('内容较长，已节选或省略部分上下文。', 'Some context was shortened or omitted to fit.')
            : ''),
      )
    const routed = plan ? { ...draft, selected: requested } : draft
    let backup: Step | undefined
    if (plan?.backup && !draft.demo && !context && !draft.materials?.length) {
      const slot = draft.slots.find((s) => s.id === plan.backup)
      if (slot && !isWeb(slot.provider)) {
        try {
          const { step } = chooseModelWithReason(slot, items, clients, language())
          const available = routeAvailable(
            step,
            clients.find((c) => c.id === step.provider),
          )
          const same =
            step.provider === selected[0].provider &&
            step.model.toLowerCase() === selected[0].model.toLowerCase()
          const retired =
            step.provider === 'openrouter' &&
            items.some((m) => m.router === step.model && inactive(m, new Date().toISOString().slice(0, 10)))
          if (available && !same && !retired)
            backup = { provider: step.provider, model: step.model, instruction: '' }
        } catch {
          // An unavailable optional route must not block the selected model.
        }
      }
    }
    setAllowCorrection(
      !backup ||
        (!copy &&
          selected[0].provider === backup.provider &&
          !['openrouter', 'openwebui'].includes(backup.provider)),
    )
    const spec: Spec = {
      language: language(),
      mode: plan ? (steps.length === 1 ? 'single' : 'parallel') : draft.mode,
      ...(plan && { automatic: true, routing: plan.level }),
      demo: draft.demo,
      prompt: context?.prompt ?? draft.prompt.trim(),
      ...(context && {
        thread: {
          question: draft.prompt.trim(),
          turns: context.history.map((turn, i) => ({ ...turn, ...context.local[i] })),
          ...(context.answers.length && { sharedAnswers: context.answers.map((a) => a.id) }),
        },
      }),
      steps: selected.map((s) => ({ ...s, instruction: '' })),
    }
    if (plan && spec.mode === 'parallel') {
      if (!independent)
        return notify(
          t(
            '请先更新本地服务再使用自动协作。',
            'Update the local service before using Auto with multiple models.',
          ),
        )
      // The first row keeps existing checkpoint indices stable. It is local and never billed.
      spec.team = {
        auto: true,
        independent: true,
        lead: 0,
        reviewer: steps.length - 1,
        live: true,
        rounds: 2,
        callBudget: plan.maxCalls + 1,
      }
    } else if (spec.mode === 'parallel' && !draft.compare) {
      const lead = Math.max(0, draft.selected.indexOf(pickLead(draft, routing) ?? ''))
      const reviewer = draft.selected.indexOf(draft.reviewer ?? '')
      const rounds = draft.rounds ?? defaultRounds
      spec.team = {
        lead,
        reviewer: reviewer < 0 ? lead : reviewer,
        rounds,
        ...(rounds && independent && { independent: true }),
        ...(draft.blind && { blind: true }),
        ...(rounds &&
          draft.live !== false && {
            live: true,
            callBudget: draft.callBudget ?? maxCalls(steps.length, rounds),
          }),
      }
      try {
        validateBudget(spec.team, steps.length)
      } catch (error) {
        return notify((error as Error).message)
      }
    }
    if (spec.mode === 'relay') spec.tokenLimit = draft.tokenLimit ?? 4096
    if ((spec.team || spec.tokenLimit) && !supportsWorkflows)
      return notify(
        t(
          '本机服务需要更新，请重新运行新版 start.cmd。',
          'Restart the local service with the new start.cmd to continue.',
        ),
      )
    if (
      !adaptive &&
      spec.tokenLimit &&
      exceedsLegacyCapacity(spec) &&
      !spec.demo &&
      spec.steps.some((step) => !isWeb(step.provider))
    )
      return notify(
        t(
          '旧服务无法为这组接力设置 Token 上限。请重启新版服务后执行。',
          'Restart the updated service to enforce the token limit for this relay.',
        ),
      )
    if (draft.materials?.length) {
      if (!draft.materials.some((m) => m.to))
        return notify(
          t(
            '资料仍仅自己可见。请选择接收人或移除资料。',
            'All materials are local. Select recipients or remove them.',
          ),
        )
      if (spec.demo || !materialKey)
        return notify(
          t(
            '发送附件需要连接新版服务并退出离线演练。',
            'Attachments require an updated service and a real task.',
          ),
        )
      try {
        if (copy && previous) {
          const oldSlots = previous.plan?.selected ?? previous.draft.selected
          spec.sharedMaterial = copy.sharedMaterial
          if (copy.materialCounts)
            spec.materialCounts = [
              copy.materialCounts[0],
              ...requested.map((id) => copy.materialCounts![oldSlots.indexOf(id) + 1] ?? 0),
            ]
          spec.steps.forEach((step, i) => {
            const material = copy.steps[oldSlots.indexOf(requested[i])]?.material
            if (material) step.material = material
          })
        } else attachToSpec(routed, spec)
      } catch {
        return notify(inputError())
      }
      if (!spec.team && !spec.tokenLimit && spec.mode === 'relay')
        return notify(t('请使用新版接力。', 'Use a token-based relay.'))
      previewKey.current = materialKey
    }
    if (separate && draft.turns) {
      if (!materialKey)
        return notify(
          t('请连接新版服务再使用独立上文。', 'Connect to the updated service to keep histories separate.'),
        )
      try {
        const scoped = separateAnswers(
          draft.turns,
          draft.answerSelection,
          spec.steps,
          spec.sharedMaterial,
          t,
          draft.excludedRounds,
        )
        spec.steps = scoped.steps
        spec.thread = {
          question: spec.prompt,
          turns: scoped.history,
          isolated: true,
          attachmentLengths: scoped.sizes,
        }
        if (scoped.shortened || scoped.filtered)
          notes.unshift(
            (scoped.filtered
              ? t(
                  '已排除未选轮次、其他作者或来源不明的片段。',
                  'Unselected turns, other authors or unverified excerpts were omitted. ',
                )
              : '') +
              (scoped.shortened
                ? t(
                    '部分上文已按长度节选。请核对发送预览。',
                    'Some history was shortened to fit. Review the send preview.',
                  )
                : ''),
          )
        previewKey.current = materialKey
      } catch (e) {
        return notify((e as Error).message)
      }
    }
    if (copy?.limits) spec.limits = copy.limits
    const scope = (s: Spec) =>
      JSON.stringify([
        s.mode,
        s.routing,
        s.team,
        s.steps.map((step) => [step.provider, step.model, !!step.material]),
        !!s.sharedMaterial,
      ])
    const scopeChanged =
      !!copy && (scope(copy) !== scope(spec) || JSON.stringify(previous?.backup) !== JSON.stringify(backup))
    reviewed.current = { draft, patch, plan, backup, routing, redacted: !!copy, scopeChanged }
    setReviewNote(notes)
    // Warm the lazy view during review without starting a task.
    void import('./taskExecution').catch(() => {})
    void Results.prepare().catch(() => {})
    void import('./BudgetControls').catch(() => {})
    void FollowUp.prepare().catch(() => {})
    if (spec.demo) void run(spec)
    else setReview(spec)
  }
  useEffect(() => {
    if (view !== 'compose') return
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        start(draft, patch)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const connect = (provider?: Provider, mineOnly = false) => {
    setTarget(provider)
    setMineVisit((index) => (mineOnly ? index + 1 : 0))
    setReview(null)
    nav('connect')
    void refresh()
  }
  const missing =
    review?.steps.filter((s) => {
      const c = clients.find((c) => c.id === s.provider)
      return !routeAvailable(s, c, true)
    }) || []
  const result = active || current
  const transientView = view === 'compose' ? temporary : !!(result && transient.current.has(result.id))
  function acceptClient(c: Client) {
    ++scan.current
    scanning.current = false
    manualScan.current = false
    setLoading(false)
    setClients((list) => list.map((item) => (item.id === c.id ? c : item)))
    void refresh('change')
  }
  // New-tab shortcuts only move focus. In particular, never call newTask()
  // here because it can replace the draft that the user just left.
  const lastChat = useRef<'compose' | 'results'>('compose')
  const locateFile = useRef<((path: string, revision: string, all: boolean) => boolean) | null>(null)
  useEffect(() => {
    if (view === 'compose' || view === 'results') lastChat.current = view
    if (!desktop) return
    function launch(event: Event) {
      const choice = (event as CustomEvent).detail
      if (!choice || document.querySelector('dialog[open]')) return
      switch (choice.action) {
        case 'chat':
          // A native event can arrive just before paint. Mount the target
          // before focusing it so the first keystroke reaches the draft.
          flushSync(() => nav(result ? lastChat.current : 'compose'))
          document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
          break
        case 'search':
          nav('history')
          // The history field already autofocuses when it first mounts.
          document.querySelector<HTMLInputElement>('.history-search input')?.focus()
          break
        case 'workspace':
          nav('workspace')
          break
        case 'matches':
        case 'file':
          // Commit the filter and unhide the workspace together before its
          // pending scroll and focus callback runs.
          flushSync(() => {
            if (
              typeof choice.value !== 'string' ||
              typeof choice.revision !== 'string' ||
              !locateFile.current?.(choice.value, choice.revision, choice.action === 'matches')
            )
              notify(t('项目或文件列表已切换，请重新搜索。', 'Project or file list changed. Search again.'))
            else nav('workspace')
          })
          break
      }
    }
    window.addEventListener('concentus:home', launch)
    return () => window.removeEventListener('concentus:home', launch)
  }, [desktop, view, !!active, !!result, notify])
  // A partially completed comparison must never become the next question's context.
  const nextTurns = useMemo(
    () => (!active && current && view === 'results' ? continueThread(current, display, t) : undefined),
    [active, current, uiLanguage, view],
  )
  const interrupted = history.find((task) => task.interrupted && !task.resumedBy)
  const only = review?.steps.filter((s) => !missing.includes(s)) || []
  function useOnlineMembers(replacement = 0) {
    const source = reviewed.current
    if (!source || !review || review.automatic || !only.length) return
    if (hasInputs(review)) {
      setReview(null)
      return notify(
        t(
          '附件已绑定原接收人，请在原稿中调整参与者并重新确认。',
          'Files are bound to their recipients. Edit the participants in the draft and review again.',
        ),
      )
    }
    const selected = only.map((s) => source.draft.selected[review.steps.indexOf(s)])
    const team = only.length > 1 && review.team ? { ...review.team } : undefined
    if (team) {
      const lead = only.indexOf(review.steps[team.lead])
      const reviewer = only.indexOf(review.steps[team.reviewer])
      team.lead = lead < 0 ? replacement : lead
      team.reviewer = reviewer < 0 ? team.lead : reviewer
      if (team.callBudget !== undefined)
        team.callBudget = Math.min(team.callBudget, maxCalls(only.length, team.rounds ?? 0))
    }
    const mode = only.length === 1 ? 'single' : review.mode
    // A single model has no relay prompt. Carry its cap into the ordinary
    // budget so an unsupported route stays blocked until the user edits it.
    const relayCap =
      mode === 'single' && review.tokenLimit !== undefined
        ? Math.min(review.tokenLimit, review.limits?.outputTokens ?? Infinity)
        : undefined
    const change = {
      mode,
      selected,
      lead: team ? selected[team.lead] : undefined,
      reviewer: team ? selected[team.reviewer] : undefined,
      callBudget: team?.callBudget,
    }
    source.patch(change)
    source.draft = { ...source.draft, ...change }
    setReviewNote([
      ...(review.thread ? reviewNote.slice(0, 1) : []),
      ...only.flatMap((s, i) => {
        const { reason } = chooseModelWithReason(
          { ...s, id: selected[i], policy: 'fixed' },
          [],
          clients,
          language(),
        )
        return reason ? [display(s) + ' · ' + reason] : []
      }),
      ...(new Set(only.map((s) => s.provider + '|' + s.model)).size < only.length
        ? [t('同一模型将被多次调用，分别计费。', 'Duplicate models will be called and charged separately.')]
        : []),
      t('已移除不可用模型，请核对分工和预算。', 'Unavailable models removed. Review the roles and budget.'),
      ...(relayCap !== undefined
        ? [
            t(
              '已将接力上限转为单次输出上限。清空此项后，模型输出将不再受此限制。',
              'The relay limit is now a per-call cap. Clearing it removes that output limit.',
            ),
          ]
        : []),
    ])
    setReview({
      ...review,
      mode,
      steps: only,
      team,
      ...(relayCap !== undefined && { limits: { ...review.limits, outputTokens: relayCap } }),
      tokenLimit: mode === 'relay' ? review.tokenLimit : undefined,
    })
  }
  const subset = retry && comparisonPlan(retry.source)
  const checkedSpec =
    retry && subset ? comparisonRequest(retry.spec, subset.remaining) : (retry?.spec ?? review)
  const cappedSpec =
    checkedSpec?.tokenLimit && checkedSpec.limits?.outputTokens && checkedSpec.limits.outputTokens >= 256
      ? { ...checkedSpec, tokenLimit: Math.min(checkedSpec.tokenLimit, checkedSpec.limits.outputTokens) }
      : checkedSpec
  const budgetPlan = useBudgetPlan(budgetSupported ? cappedSpec : null, retry?.source.apiCalls)
  const budgetStatus = budgetPlan.error ? (
    <p role="alert" className="error">
      {budgetPlan.error}{' '}
      <button className="text" onClick={budgetPlan.retry}>
        {t('重新检查', 'Check again')}
      </button>
    </p>
  ) : budgetPlan.checking ? (
    <small role="status">{t('正在本机核对预算…', 'Checking budget locally…')}</small>
  ) : budgetPlan.plan && checkedSpec?.limits?.usd !== undefined ? (
    <p>
      {t('本次最多预留', 'Maximum reservation')} {'$'}
      {budgetPlan.plan.budget.reservedUsd}
    </p>
  ) : null
  async function acceptReview(run: Run) {
    if (controller.current || current !== run || run.resumedBy || run.id === unsaved?.id) return
    const accepted: Run = { ...run, acceptedReview: true }
    if (transient.current.has(run.id)) {
      setTemporaryRuns((rows) => rows.map((r) => (r === run ? accepted : r)))
    } else {
      try {
        const saved = await changeHistory(
          (rows) => {
            if (!unchangedSource(rows, run)) throw new HistoryConflict()
            return rows.map((r) => (r.id === run.id ? accepted : r))
          },
          false,
          [run.id],
        )
        setHistory(saved)
      } catch {
        return notify(
          t(
            '记录已变化或写入失败，请重新打开后核对。',
            'Record changed or save failed. Reopen and check it.',
          ),
        )
      }
    }
    setCurrent((shown) => (shown === run ? accepted : shown))
  }
  async function openRun(run: Run) {
    if (run.id === unsaved?.id) run = unsaved
    if (active)
      return notify(
        t(
          '任务执行中，结束后可查看历史详情。',
          'A task is running. You can view previous tasks when it finishes.',
        ),
      )
    if (isSummary(run)) {
      const ticket = ++viewing.current
      try {
        const loaded = await changeHistory(undefined, false, [run.id])
        if (viewing.current !== ticket || controller.current) return
        setHistory(loaded)
        const item = loaded.find((r) => r.id === run.id)
        if (!item || !sameRun(item, run)) throw new HistoryConflict()
        run = item
      } catch {
        return notify(
          t(
            '这条历史已变更或读取失败，请刷新后重试。',
            'Record changed or could not be read. Refresh and retry.',
          ),
        )
      }
    }
    if (!followDrafts.current.has(run.id) && !transient.current.has(run.id)) {
      const saved = portableDraft(readLocalDraft('follow:' + run.id), sources)
      if (saved?.prompt.trim()) followDrafts.current.set(run.id, saved)
    }
    setCurrent(run)
    nav('results')
  }
  function parkCurrent() {
    const previous = {
      key: composerKey,
      draft,
      flowId,
      roomId: room.current,
      temporary,
      source: composeSource.current,
    }
    if (unsent.current && hasContent(draft)) {
      setParked((all) => [...all, previous])
      if (!temporary && rememberDrafts)
        moveComposer('compose', composerKey, () => saveComposer(draft, previous.source, composerKey))
    }
    return previous
  }
  function replaceDraft(next: Draft, id?: string, source?: string, roomId = '') {
    changingDraft()
    composeSource.current = source
    // Board identity follows this draft, independently of files or the selected models.
    // Keep it in memory only, including during undo.
    room.current = roomId
    setDraft({ ...next, slots: reconcileSlots(next.slots, next.selected, clients) })
    setFlowId(id)
    nav('compose')
  }
  function loadFlow(flow: SavedFlow) {
    if (
      flow.prompt.trim() &&
      ((unsent.current && (draft.prompt.trim() || draft.turns?.length || draft.materials?.length)) ||
        ((unsent.current || view === 'compose') && room.current))
    ) {
      setPendingFlow(flow)
      return
    }
    applyFlow(flow, !flow.prompt.trim() && (unsent.current || view === 'compose'))
  }
  function applyFlow(flow: SavedFlow, keep: boolean) {
    setPendingFlow(undefined)
    const source = composeSource.current
    const roomId = room.current
    const next = restoreFlow(flow)
    const previous = keep ? { key: composerKey, draft, flowId, source, roomId, temporary } : parkCurrent()
    if (!keep) setComposerKey('compose:' + crypto.randomUUID())
    if (keep) {
      next.prompt = draft.prompt
      next.turns = draft.turns
      next.answerSelection = draft.answerSelection
      next.excludedRounds = draft.excludedRounds
      Object.assign(next, { materials: unshare(draft.materials) })
    }
    const unavailable =
      !next.demo &&
      next.slots.some(
        (s) =>
          (!s.policy || s.policy === 'fixed') &&
          !routeAvailable(
            s,
            clients.find((c) => c.id === s.provider),
          ),
      )
    replaceDraft(next, flow.id, keep ? source : undefined, keep ? roomId : '')
    notify(
      unavailable
        ? t(
            '组合已载入，部分模型需重新连接或更换。',
            'Preset loaded. Some models need to be reconnected or replaced.',
          )
        : t('已载入「', 'Loaded “') +
            (flow.id.startsWith('recent:') ? systemText(flow.name) : flow.name) +
            t('」', '”'),
    )
    setUndo(previous)
  }
  function newTask() {
    if (
      view !== 'compose' &&
      (unsent.current || view === 'guide' || view === 'connect' || view === 'workspace')
    )
      return nav('compose')
    const roomId = room.current
    const previous = parkCurrent()
    setComposerKey('compose:' + crypto.randomUUID())
    replaceDraft({
      ...draft,
      missingCards: undefined,
      materials: undefined,
      prompt: '',
      turns: undefined,
      answerSelection: undefined,
      excludedRounds: undefined,
      keepShared: undefined,
      shareAnswers: undefined,
      demo: false,
      slots: draft.slots.map((s) => ({ ...s, instruction: '' })),
    })
    if (draft.prompt || draft.demo || draft.turns || draft.materials?.length || flowId || roomId) {
      notify(t('已新建任务', 'New task created'))
      setUndo(previous)
    } else if (undo) {
      setMessage('')
      setUndo(undefined)
    }
  }
  async function saveAgain() {
    if (!unsaved || saving) return
    setSaving(true)
    try {
      const saved = await changeHistory((all) => {
        if (!all.some((r) => r.id === unsaved.id && !r.resumedBy)) throw new StaleCheckpoint()
        return retainedHistory(recordTask(all, unsaved))
      })
      setHistory(saved)
      unwritten.current = undefined
      finalizeSaved.current?.()
      finalizeSaved.current = undefined
      setUnsaved(undefined)
      notify(t('回答已保存，未重新调用模型。', 'Answer saved without another model call.'))
    } catch (error) {
      notify(
        error instanceof StaleCheckpoint
          ? t('原断点已变更，请导出这份回答。', 'The checkpoint has changed. Export this answer.')
          : t(
              '仍无法保存，请导出回答或清理本地存储。',
              'Still unable to save. Export the answer or free local storage.',
            ),
      )
    } finally {
      setSaving(false)
    }
  }
  const quoting = view === 'results' ? result : undefined
  const boardDraft = quoting && boardOpen ? followUpDraft(quoting) : draft
  function privateBoundary() {
    notify(
      t(
        '临时任务不写入留言板、工作区或常用组合。',
        'Temporary tasks cannot be saved to boards, workspaces or presets.',
      ),
    )
  }
  function showBoard() {
    if (transientView) return privateBoundary()
    if (quoting) {
      const key = runRooms.current.get(quoting.id) ?? crypto.randomUUID()
      runRooms.current.set(quoting.id, key)
      setBoardOpen(key)
    } else {
      room.current ||= crypto.randomUUID()
      setBoardOpen(room.current)
    }
  }
  function project(pick: boolean, decision?: string) {
    if (transientView) return privateBoundary()
    if (active || workspaceBusy || workspacePending || boardBusy || !hasWorkspace)
      return notify(
        t(
          '请先连接工作区并处理正在运行或待确认的任务。',
          'Connect Workspace and finish running or pending tasks first.',
        ),
      )
    const prompt = decision ?? (quoting ? followUpDraft(quoting).prompt : draft.prompt)
    setBoardOpen(undefined)
    setEntry({ id: crypto.randomUUID(), prompt, pick, decision: !!decision })
    nav('workspace')
    if (!decision && boardDraft.materials?.length)
      notify(
        t(
          '已保留原稿。项目仅带入任务描述，请在项目内另选资料。',
          'Draft kept. Only the description was copied. Select project materials separately.',
        ),
      )
  }
  function useNote(text: string) {
    if ((boardDraft.materials?.length ?? 0) >= 12)
      return notify(t('请先移除一份资料。', 'Remove an attachment first.'))
    const materials = [
      ...(boardDraft.materials ?? []),
      localMaterial(t('留言摘录', 'Board excerpt'), text, 'board'),
    ]
    if (quoting) {
      if (!continueThread(quoting, display, t))
        return notify(t('请在回答完成后引用。', 'Quote this after the answer is complete.'))
      const { turns, ...pending } = boardDraft
      const next = { ...pending, materials, missingCards: undefined }
      followDrafts.current.set(quoting.id, next)
      if (rememberDrafts && !clearedFollow.current.has(quoting.id)) saveFollowUp(quoting.id, next)
      draftChanged()
      setFollowRefresh((v) => v + 1)
      requestAnimationFrame(() => document.querySelector('.follow-up')?.scrollIntoView({ block: 'center' }))
    } else patch({ materials })
    setBoardOpen(undefined)
    notify(
      t(
        '已作为仅自己可见的引用加入，请核对接收人。',
        'Added as a local-only reference. Pick recipients before sending.',
      ),
    )
  }
  const items: WorkItem[] = []
  const disabled = !!(active || workspaceBusy || boardBusy)
  const ordinaryFollow = [...followDrafts.current].filter(
    ([id, d]) => !transient.current.has(id) && hasContent(d),
  )
  const liveTemporary = temporaryRuns.find((x) => current?.id === x.id) ?? temporaryRuns.at(-1)
  const composing = !!(temporary || unsent.current) && hasContent(draft)
  const activeInput = Object.values(draftReplies).some((text) => text.trim())
  const previousRun = activeInput && active
  function go(page: View) {
    nav(page)
  }
  if (composing)
    items.push({
      key: composerKey,
      label: temporary ? t('临时输入', 'Temporary input') : t('新建任务草稿', 'Task draft'),
      open: () => go('compose'),
      text: () => draft.prompt,
      recovery: { id: temporary ? undefined : 'compose', materials: draft.materials?.length },
      disabled,
      discard: () => {
        patch({
          prompt: '',
          materials: undefined,
          turns: undefined,
          answerSelection: undefined,
          excludedRounds: undefined,
          keepShared: undefined,
          shareAnswers: undefined,
          slots: draft.slots.map((s) => ({ ...s, instruction: '' })),
        })
        if (!temporary) releaseDraft('compose')
      },
    })
  for (const saved of parked)
    items.push({
      key: saved.key,
      label: saved.temporary ? t('临时输入', 'Temporary input') : t('上一份草稿', 'Previous draft'),
      text: () => saved.draft.prompt,
      recovery: { id: saved.temporary ? undefined : saved.key, materials: saved.draft.materials?.length },
      disabled,
      open: () => resumeDraft(saved),
      discard: () => {
        releaseDraft(saved.key)
        setParked((all) => all.filter((p) => p !== saved))
        if (undo?.key === saved.key) {
          setUndo(undefined)
          setMessage('')
        }
      },
    })
  if (unsaved)
    items.push({
      key: 'unsaved:' + unsaved.id,
      label: t('未保存的回答', 'Unsaved result'),
      run: unsaved,
      disabled,
      open: () => void openRun(unsaved),
      discard: () => askDiscardAnswer(true),
    })
  if (previousRun)
    items.push({ key: 'manual', label: t('待回填回复', 'Manual reply'), open: () => go('results') })
  for (const run of temporaryRuns) {
    items.push({
      key: 'temporary:' + run.id,
      label: t('临时回答', 'Temporary answer'),
      run,
      disabled,
      open: () => void openRun(run),
      discard: () => {
        forgetFollowUp(run.id)
        runRooms.current.delete(run.id)
        transient.current.delete(run.id)
        setTemporaryRuns((list) => list.filter((r) => r.id !== run.id))
        if (current?.id === run.id) {
          setCurrent(null)
          if (view === 'results') go('compose')
        }
      },
    })
  }
  const followItems = ordinaryFollow.slice()
  for (const [id, entry] of followDrafts.current)
    if (transient.current.has(id) && hasContent(entry)) followItems.push([id, entry])
  if (pendingFollowUp && current && !followItems.some(([id]) => id === current.id)) {
    const pending = followUpDraft(current)
    if (pending.prompt || pending.materials?.length) followItems.push([current.id, pending])
  }
  for (const [id, entry] of followItems) {
    const run = temporaryRuns.find((r) => r.id === id) ?? history.find((r) => r.id === id)
    if (!run) continue
    items.push({
      key: 'follow:' + id,
      parent: 'temporary:' + id,
      label: transient.current.has(id)
        ? t('临时追问', 'Temporary follow-up')
        : t('追问草稿', 'Follow-up draft'),
      open: () => void openRun(run),
      disabled,
      text: () => followDrafts.current.get(id)?.prompt ?? entry.prompt,
      recovery: {
        id: transient.current.has(id) ? undefined : 'follow:' + id,
        materials: entry.materials?.length,
      },
      discard: () => {
        forgetFollowUp(id, !transient.current.has(id))
        if (current?.id === id) setFollowRefresh((v) => v + 1)
        syncDraftState((n) => n + 1)
      },
    })
  }
  if (workspacePending)
    items.push({
      key: 'proposal',
      label: t('工作区待审方案', 'Workspace review'),
      open: () => go('workspace'),
    })
  if (workspaceDraft)
    for (const type of ['task', 'memory'] as const) {
      if (!workspaceDraft[type]) continue
      items.push({
        key: 'workspace:' + type,
        label:
          type === 'task'
            ? t('工作区输入与文件选择', 'Workspace input and files')
            : t('项目记忆草稿', 'Project notes'),
        open: () => {
          go('workspace')
          workspaceDraft.open(type)
        },
        disabled,
        text: () => workspaceDraft.text(type),
        recovery:
          type === 'task' ? { id: 'workspace:' + workspaceDraft.key, materials: workspaceDraft.files } : {},
        discard: workspacePending ? undefined : () => workspaceDraft.remove(type),
      })
    }
  for (const key of boardKeys) {
    const task = key.startsWith('task:')
    const roomKey = task ? key.slice(5) : undefined
    const attached = !task && key === workspaceDraft?.key
    items.push({
      key: 'board:' + key,
      label: task ? t('任务留言', 'Task board draft') : t('项目留言', 'Project board draft'),
      disabled,
      text: () => readBoardDraft(key)?.text,
      edit:
        !attached && !task
          ? (text) => {
              const old = readBoardDraft(key)
              if (old) writeBoardDraft(key, { ...old, text, receipt: undefined })
            }
          : undefined,
      open: roomKey
        ? () => {
            if (room.current === roomKey && !temporary) {
              go('compose')
              setBoardOpen(roomKey)
            } else if (current && runRooms.current.get(current.id) === roomKey) {
              go('results')
              setBoardOpen(roomKey)
            } else setPreviousBoard(roomKey)
          }
        : attached
          ? () => {
              go('workspace')
              workspaceDraft?.open('board')
            }
          : undefined,
      discard: () => writeBoardDraft(key),
    })
  }
  const known = new Set(items.map((item) => item.key))
  for (const key of savedKeys) {
    if (known.has(key) || key === composerKey) continue
    if (key.startsWith('workspace:conflict:')) {
      if (workspaceDraft?.key && key.startsWith('workspace:conflict:' + workspaceDraft.key + ':'))
        items.push({ key, label: t('工作区草稿副本', 'Workspace draft copy'), stored: true })
      continue
    }
    const follow = key.startsWith('follow:')
    const id = key.slice(7)
    if (follow && followDrafts.current.has(id)) continue
    const run = follow && history.find((r) => r.id === id)
    if (follow && !run) continue
    items.push({
      key,
      stored: true,
      disabled,
      label: key.startsWith('compose:conflict:')
        ? t('冲突副本', 'Conflict copy')
        : follow
          ? t('追问草稿', 'Follow-up draft')
          : t('上一份草稿', 'Previous draft'),
      open: () => {
        if (run) return void openRun(run)
        const saved = restoreComposer(key)
        if (!saved) return notify(t('草稿已过期或无法读取。', 'Draft expired or unavailable.'))
        resumeDraft({ key, draft: saved.draft, source: saved.source, temporary: false, roomId: '' })
        if (saved.detached)
          notify(
            t(
              '未加载原对话，已恢复为独立任务。',
              'Original thread unavailable. Restored as a separate task.',
            ),
          )
      },
    })
  }
  const numbered = useWorkNumbers(items)
  function resumeDraft(saved: ParkedDraft, swap = true) {
    if (swap && composing) parkCurrent()
    setTemporary(saved.temporary)
    setComposerKey(saved.key)
    setParked((all) => all.filter((p) => p.key !== saved.key))
    replaceDraft(saved.draft, saved.flowId, saved.source, saved.roomId)
    if (swap || parked.some((p) => p.key === saved.key)) {
      if (!swap) releaseDraft('compose')
      if (!saved.temporary) moveComposer(saved.key, 'compose', () => saveComposer(saved.draft, saved.source))
      savedRevision.current = revisionDraft.current
    }
    setUndo(undefined)
    setMessage('')
  }
  function undoTask() {
    if (undo) resumeDraft(undo, false)
  }
  const content = (
    <BrowserQuotes desktop={desktop} notify={notify}>
      {pendingOpen && <PendingWork items={numbered} close={() => setPendingOpen(false)} />}
      {editChoice && (
        <Modal
          title={t('保留未发送的草稿？', 'Keep your unsent draft?')}
          close={() => setEditChoice(undefined)}
        >
          <p>
            {t(
              '另开任务后，可从待处理内容返回原稿。替换将放弃原稿和文件选择。',
              'Open separately to keep the original in Pending work. Replacing discards your draft and file selections.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => setEditChoice(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button className="danger replace-draft" onClick={() => startEdit(editChoice)}>
              {t('替换原稿', 'Replace draft')}
            </button>
            <button className="primary edit-separately" onClick={() => startEdit(editChoice, true)}>
              {t('另开任务', 'Open separately')}
            </button>
          </div>
        </Modal>
      )}
      {previousBoard && (
        <TaskBoard
          taskId={previousBoard}
          mode="single"
          demo={readBoardDraft('task:' + previousBoard)?.demo}
          suggested={[]}
          clients={clients}
          quoteUnavailable={t(
            '已返回原留言板。未关联当前任务。',
            'Original board reopened without linking the current task.',
          )}
          draft=""
          busy={!!active || workspaceBusy || workspacePending}
          onBusy={setBoardBusy}
          onUse={() => {}}
          close={() => setPreviousBoard(undefined)}
        />
      )}

      {boardOpen && (view === 'compose' || quoting) && (
        <TaskBoard
          key={boardOpen}
          taskId={boardOpen}
          mode={quoting?.mode ?? draft.mode}
          auto={quoting ? quoting.automatic || quoting.team?.auto : draft.auto}
          compare={quoting ? quoting.mode === 'parallel' && !quoting.team : draft.compare}
          demo={quoting?.demo ?? draft.demo}
          clients={clients}
          run={quoting ?? undefined}
          suggested={quoting?.steps ?? draft.selected.map((id) => draft.slots.find((s) => s.id === id)!)}
          quoteUnavailable={
            (boardDraft.materials?.length ?? 0) >= 12
              ? t('请先移除一份资料。', 'Remove an attachment first.')
              : undefined
          }
          draft={boardDraft.prompt}
          busy={!!active || workspaceBusy || workspacePending}
          onBusy={setBoardBusy}
          onUse={useNote}
          onDecision={(text) => project(false, text)}
          close={() => setBoardOpen(undefined)}
        />
      )}
      {projectFiles && view === 'workspace' && (
        <Materials
          project
          prompt={projectFiles.prompt}
          files={projectFiles.files}
          items={[]}
          steps={[]}
          close={() => setProjectFiles(undefined)}
          commit={(items) =>
            projectFiles.append(items.map((m) => '[' + m.name + ']\n' + m.text.trim()).join('\n\n'))
          }
        />
      )}
      {unsaved && (
        <section className="save-warning" role="alert">
          <strong>{t('最新进度未能保存', 'Latest result not saved')}</strong>
          <button className="text" onClick={() => openRun(unsaved)}>
            {t('查看', 'View')}
          </button>
          <button className="text" disabled={saving} onClick={() => void saveAgain()}>
            {t('重试保存', 'Retry save')}
          </button>
          {unsavedExport.control}
          <button
            className="text"
            disabled={unsavedExport.blocked}
            title={unsavedExport.notice}
            onClick={() =>
              void import('./executionReport')
                .then((m) => m.exportRun(unsaved, unsavedExport.scope))
                .catch(() => notify(t('未能导出，请重试。', 'Export failed. Try again.')))
            }
          >
            {t('导出回答', 'Export answer')}
          </button>
          <button className="text" onClick={() => setStorageOpen(true)}>
            {t('管理存储', 'Manage storage')}
          </button>
          <button className="text" disabled={saving} onClick={() => askDiscardAnswer(true)}>
            {t('放弃', 'Discard')}
          </button>
        </section>
      )}
      {discardAnswer && unsaved && (
        <Modal
          title={t('放弃未保存的回答？', 'Discard unsaved answer?')}
          close={() => askDiscardAnswer(false)}
        >
          <p>
            {t(
              '此回答可能无法恢复。上次成功保存的断点会保留。',
              'This answer may be lost. The last saved checkpoint will remain.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => askDiscardAnswer(false)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="danger"
              onClick={() => {
                askDiscardAnswer(false)
                unwritten.current = undefined
                discardUnsavedHistory()
                finalizeSaved.current = undefined
                setUnsaved(undefined)
                if (current?.id === unsaved.id) {
                  setCurrent(null)
                  nav('history')
                }
              }}
            >
              {t('确认放弃', 'Discard answer')}
            </button>
          </div>
        </Modal>
      )}
      {storageOpen && (
        <Modal title={t('本地存储', 'Local storage')} close={() => setStorageOpen(false)}>
          <LocalStoragePanel
            runs={history}
            changed={setHistory}
            busy={!!active || saving}
            protectedId={unsaved?.id}
          />
        </Modal>
      )}
      {visitedWorkspace && (
        <div hidden={view !== 'workspace'}>
          {hasWorkspace ? (
            <Workspace
              visible={view === 'workspace'}
              locateFile={desktop ? locateFile : undefined}
              entry={entry}
              onEntry={(id) => setEntry((old) => (old?.id === id ? undefined : old))}
              tools={(prompt, append) => (
                <button
                  type="button"
                  className="outline project-add"
                  onClick={() => setProjectFiles({ files: [], prompt, append })}
                >
                  <Plus />
                  {t('添加资料', 'Add material')}
                </button>
              )}
              onFiles={(files, append, prompt) => setProjectFiles({ files, append, prompt })}
              clients={clients}
              items={catalog?.items}
              previewSupported={previewSupported && budgetSupported}
              busy={!!active}
              onBusy={setWorkspaceBusy}
              onPending={setWorkspacePending}
              onDraft={setWorkspaceDraft}
              connect={() => connect()}
            />
          ) : (
            <p className="feature-status" role="status">
              {t(
                '请启动 v0.21.0 或更高版本的本地服务以使用工作区速度策略。',
                'Start the local service with v0.21.0 or later to use workspace speed settings.',
              )}
            </p>
          )}
        </div>
      )}
      {view === 'compose' && (
        <Composer
          temporary={temporary}
          toggleTemporary={() => {
            if (!temporary) releaseDraft('compose')
            else if (hasContent(draft)) return setConfirmStorage(true)
            else changingDraft()
            setTemporary(!temporary)
          }}
          openBoard={showBoard}
          openProject={(pick) => project(pick)}
          recovery={
            interrupted &&
            !active &&
            !draft.prompt && (
              <div className="recovery-notice">
                <button onClick={() => openRun(interrupted)}>
                  <span>{t('未完成', 'Interrupted')}</span>
                  <b>{question(interrupted)}</b>
                  <strong>{t('查看断点', 'Review progress')} →</strong>
                </button>
              </div>
            )
          }
          draft={draft}
          patch={patch}
          clients={clients}
          start={() => start(draft, patch)}
          saveFlow={() => library.saveFlow(draft, selectedFlow, (f) => setFlowId(f.id))}
          connect={connect}
          busy={!!active || workspaceBusy}
          notify={notify}
          outdated={!!online && !supportsWorkflows}
        />
      )}
      {view === 'connect' && (
        <Connections
          desktop={desktop}
          key={mineVisit}
          mine={mineVisit > 0}
          catalog={catalog}
          change={acceptCatalog}
          loading={loading}
          clients={clients}
          canLogin={canLogin}
          target={target}
          watching={watching}
          rescan={() => void refresh('manual')}
          update={acceptClient}
          refresh={refresh}
          use={useClient}
          useRanked={useRanked}
          webGroup={webGroup}
          demo={demo}
          notify={notify}
        />
      )}
      {view === 'guide' && <Guide connect={() => connect()} demo={demo} />}
      {view === 'history' && (
        <History
          runs={history}
          remove={(run) => askRemoval({ kind: 'history', run })}
          create={newTask}
          select={openRun}
        />
      )}
      {view === 'results' && result && (
        <Results
          entryPoint={entryPoint?.id === result.id ? entryPoint : undefined}
          run={result}
          temporary={transientView}
          unsaved={result.id === unsaved?.id}
          resumeProps={{
            clients,
            native: supportsResume,
            teamSupported: supportsTeamResume,
            execute: (spec, pins) => {
              if (spec.limits || result.limits)
                setRetry({
                  spec: { ...spec, limits: spec.limits ?? result.limits },
                  source: result,
                  stamp: routeStamp,
                })
              else void run(spec, result, undefined, pins)
            },
          }}
          desktop={desktop}
          drafts={draftReplies}
          setDraft={(index, value) => {
            draftChanged()
            setReplies((old) => ({ ...old, [index]: value }))
          }}
          submit={(index, value) => pendingReplies.current.get(index)?.(value)}
          active={!!active}
          acceptReview={() => void acceptReview(result)}
          edit={() => edit(result)}
          saveFlow={() => library.saveFlow(draftFromRun(result))}
          followUp={
            <>
              {active &&
                !active.demo &&
                clients
                  .filter((c) => c.apiStatus && active.steps.some((step) => step.provider === c.id))
                  .map((c) => <ApiRunPause key={c.id} client={c} onUpdate={acceptClient} />)}
              <FollowUp
                turns={nextTurns}
                onPending={setPendingFollowUp}
                stop={active ? () => controller.current?.abort() : undefined}
                key={'follow-' + result.id + '-' + followRefresh}
                openBoard={showBoard}
                openProject={(pick) => project(pick)}
                remember={(draft) => {
                  draftChanged()
                  const { turns: _history, ...pending } = draft
                  const before = followDrafts.current.get(result.id)
                  if (before?.prompt !== pending.prompt) clearedFollow.current.delete(result.id)
                  followDrafts.current.set(result.id, pending)
                  if (
                    !!(before && hasContent(before)) !== !!hasContent(pending) ||
                    before?.materials?.length !== pending.materials?.length
                  )
                    syncDraftState((n) => n + 1)
                  if (rememberDrafts && !transientView && !clearedFollow.current.has(result.id))
                    saveFollowUp(result.id, pending)
                }}
                initial={() => followUpDraft(result, nextTurns ?? [])}
                clients={clients}
                start={start}
                saveFlow={(next) => (transientView ? privateBoundary() : library.saveFlow(next))}
                connect={connect}
                busy={!!active || workspaceBusy}
                notify={notify}
                outdated={!!online && !supportsWorkflows}
              />
            </>
          }
        />
      )}
      {retry && checkedSpec && (
        <RetryBudget
          retry={retry}
          setRetry={setRetry}
          checkedSpec={checkedSpec}
          routeStamp={routeStamp}
          budgetSupported={budgetSupported}
          budgetPlan={budgetPlan}
          budgetStatus={budgetStatus}
          catalog={catalog}
          clients={clients}
          run={(spec, source, pins) => void run(spec, source, undefined, pins)}
        />
      )}
      {review && (
        <RunReview
          baseline={reviewed.current?.draft.turns?.at(-1)?.baseline}
          redacted={reviewed.current?.redacted}
          scopeChanged={reviewed.current?.scopeChanged}
          applyCopy={(next) => {
            const src = reviewed.current
            if (src)
              start(
                {
                  ...src.draft,
                  prompt: next.prompt.trim(),
                  turns: undefined,
                  answerSelection: undefined,
                  excludedRounds: undefined,
                  keepShared: undefined,
                },
                src.patch,
                next,
              )
          }}
          review={review}
          temporary={transientView}
          setReview={setReview}
          missing={missing}
          only={only}
          useOnlineMembers={useOnlineMembers}
          demo={() => {
            if (view !== 'results') return demo()
            reviewed.current?.patch({ demo: true })
            setReview(null)
          }}
          connect={connect}
          plan={reviewed.current?.plan}
          backup={review.automatic ? reviewed.current?.backup : undefined}
          allowCorrection={allowCorrection}
          setAllowCorrection={setAllowCorrection}
          clients={clients}
          budgetSupported={budgetSupported}
          budgetStatus={budgetStatus}
          budgetPlan={budgetPlan}
          catalog={catalog}
          adaptive={adaptive}
          supportsBlind={supportsBlind}
          supportsDiscussions={supportsDiscussions}
          englishService={englishService}
          reviewNote={reviewNote}
          submit={(backup, pins) => void run(review, undefined, backup, pins)}
        />
      )}
      {(pendingFlow || removal || confirmStorage) && (
        <TaskDialogs
          pendingFlow={pendingFlow}
          cancelFlow={() => setPendingFlow(undefined)}
          applyFlow={applyFlow}
          removal={removal}
          cancelRemoval={() => askRemoval(undefined)}
          confirmRemoval={confirmRemoval}
          history={history}
          confirmStorage={confirmStorage}
          storage={(allow) => {
            if (allow) {
              changingDraft()
              setTemporary(false)
            }
            setConfirmStorage(false)
          }}
        />
      )}
      {library.dialog}
      {message && (
        <div role="status" className="toast">
          {message}
          {undo && <button onClick={undoTask}>{t('撤销', 'Undo')}</button>}
        </div>
      )}
    </BrowserQuotes>
  )
  const shell = (
    <Shell
      catalog={catalog}
      changeCatalog={acceptCatalog}
      view={view}
      conversationTitle={
        view === 'results' && result
          ? transientView
            ? t('临时任务', 'Temporary task')
            : (result.thread?.turns[0]?.question ?? question(result)).slice(0, 80)
          : undefined
      }
      menu={menu}
      mobile={mobile}
      toggleMenu={() => setMenu(!menu)}
      dark={dark}
      online={online}
      failedScan={failedScan}
      desktop={desktop}
      desktopUpdates={desktopUpdates}
      clients={clients}
      watching={watching}
      checkHealth={async () => {
        const force = canForceRefresh.current !== false
        await refresh('manual')
        return force && canForceRefresh.current !== false
      }}
      loginPending={loginPending}
      unsaved={!!unsaved}
      pendingCount={items.length}
      workItems={numbered}
      openPending={() => setPendingOpen(true)}
      temporaryResult={liveTemporary}
      openDraft={
        !!(
          workspaceDraft?.task ||
          workspaceDraft?.memory ||
          boardKeys.length ||
          (pendingFollowUp && !transientView) ||
          (composing && !temporary) ||
          parked.some((p) => !p.temporary) ||
          activeInput ||
          ordinaryFollow.length
        )
      }
      temporaryDraft={
        !!(
          (composing && temporary) ||
          (pendingFollowUp && transientView) ||
          parked.some((p) => p.temporary) ||
          [...followDrafts.current].some(([id, d]) => transient.current.has(id) && hasContent(d))
        )
      }
      manageStorage={() => setStorageOpen(true)}
      workspacePending={workspacePending}
      active={!!active}
      workspaceBusy={workspaceBusy || boardBusy}
      toggle={() => {
        try {
          localStorage.setItem('concentus:theme', dark ? 'light' : 'dark')
        } catch {
          notify(t('主题仅本次生效。', 'Theme changed for this session only.'))
        }
        setDark(!dark)
      }}
      nav={(page) =>
        page === 'connect' ? connect(undefined, true) : page === 'compose' ? newTask() : nav(page)
      }
      history={history}
      openRun={openRun}
      removeRun={(run) => askRemoval({ kind: 'history', run })}
      removeRecent={(flow) => askRemoval({ kind: 'recent', flow })}
      currentId={active ? entryPoint?.parent : current?.id}
      flows={library.flows}
      selectedFlow={selectedFlow}
      loadFlow={loadFlow}
      addFlow={(recent) => {
        if (recent) library.saveFlow(restoreFlow(recent))
        else library.create()
      }}
      manageFlow={(flow) =>
        library.manage(flow, (saved) => {
          if (flow.id !== flowId) return
          if (!sameSetup(flow, saved)) {
            let unchanged = false
            try {
              unchanged = sameSetup(flow, snapshotFlow(draft, flow.name, flow.id))
            } catch {
              // An incomplete selection also belongs to the unsaved task.
            }
            if (!unchanged) return setFlowId(undefined)
            const next = restoreFlow(saved)
            if (draft.prompt !== flow.prompt) next.prompt = draft.prompt
            patch({ ...next, slots: reconcileSlots(next.slots, next.selected, clients) })
          } else if (draft.prompt === flow.prompt && saved.prompt !== flow.prompt) {
            patch({ prompt: saved.prompt })
          }
        })
      }
    >
      {content}
    </Shell>
  )
  return <PublisherImages.Provider value={publisherImages}>{shell}</PublisherImages.Provider>
}

// Resolve the committed version before any composer, history entry or
// continuation dialog can read an older snapshot left by an abrupt exit.
const root = createRoot(document.getElementById('root')!)
const sourceDraft = linkedSource(readLocalDraft<SavedComposer>('compose'))
void Promise.all([languageReady, changeHistory(undefined, false, sourceDraft ? [sourceDraft] : [])]).then(
  () => root.render(<App historyUnavailable={false} />),
  () => root.render(<App historyUnavailable={true} />),
)
