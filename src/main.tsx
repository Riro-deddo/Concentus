import { correctionRequest } from '../shared/answer-review.mjs'
import { routingContext, rememberTask } from './modelProfiles'
import { autoDescription, autoPlan, pickLead } from '../shared/auto-plan.mjs'
import { language, systemText, t, useLanguage } from './i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { fetchClients, startScan } from './clientRefresh'
import { carriedResults } from '../shared/relay-checkpoint.mjs'
import {
  comparisonPlan,
  comparisonRequest,
  overflowsCheckpoints,
  recordTask,
  retainedHistory,
  removeTask,
  reopensCheckpoint,
  taskSnapshot,
  unchangedSource,
} from '../shared/task-checkpoint.mjs'
import { TokenEstimate } from './TokenEstimate'
import { maxCalls, validateBudget } from '../shared/budget.mjs'
import { exceedsLegacyCapacity, runMixed } from '../shared/web-tasks.mjs'
import { budgetSteps, validateLimits, validateRoutes } from '../shared/budget-controls.mjs'
import { useBudgetPlan } from './useWorkspacePlan'
import { hideRecent } from '../shared/recent-combinations.mjs'
import { autoPool, restoreFlow, snapshotFlow, type SavedFlow } from '../shared/saved-flows.mjs'
import { useFlowLibrary } from './Flows'
import { continueThread, maxPrompt, maxQuestion, question, threadPrompt } from '../shared/conversation.mjs'
import { BrowserQuotes } from './BrowserQuote'
import { chooseModelWithReason } from '../shared/policy.mjs'
import { portableDraft } from '../shared/draft-cache.mjs'
import {
  draftChanged,
  dropLocalDraft,
  releaseDraft,
  readLocalDraft,
  reviewOpen,
  saveLocalDraft,
  submittedDraft,
  useDraftPreference,
} from './draftStorage'
import { builtins, withAccounts, policyLabels, inactive, type Catalog } from './catalog'
import {
  api,
  continuationTotals,
  defaultRounds,
  display,
  exportRun,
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
  stream,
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
} from './historyStore'
import { Plus } from 'lucide-react'
import {
  attachToSpec,
  cascading,
  hasInputs,
  inputError,
  localMaterial,
  mergeDraft,
  unshare,
} from './materialDraft'
import { MaterialSummary } from './MaterialSummary'
import { Composer, type Draft } from './Composer'
import { onDemand } from './onDemand'
import { Modal, Shell } from './ui'
import { PublisherImages, usePublisherImages } from './ModelLogo'
import './style.css'
import './views.css'
import './composer.css'

const FollowUp = onDemand(() => import('./FollowUp').then((m) => m.FollowUp))
const BudgetControls = onDemand(() => import('./BudgetControls').then((m) => m.BudgetControls))
const BudgetReport = onDemand(() => import('./BudgetControls').then((m) => m.BudgetReport))
const RelayLimitPreview = onDemand(() => import('./BudgetControls').then((m) => m.RelayLimitPreview))
const Materials = onDemand(() => import('./Materials').then((m) => m.default))
const TaskBoard = onDemand(() => import('./TaskBoard').then((m) => m.default))
const Connections = onDemand(() => import('./Connections').then((m) => m.Connections))
const Workspace = onDemand(() => import('./Workspace').then((m) => m.default))
const Guide = onDemand(() => import('./Guide').then((m) => m.Guide))
const History = onDemand(() => import('./History').then((m) => m.History))
const Results = onDemand(() => import('./Results').then((m) => m.Results))
const LocalStoragePanel = onDemand(() => import('./LocalStoragePanel').then((m) => m.default))

type Removal = { kind: 'history'; run?: Run } | { kind: 'recent'; flow?: SavedFlow }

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

type SavedComposer = { draft?: unknown; source?: string; context?: 'thread' | 'independent' }
function linkedSource(value?: SavedComposer) {
  // Older drafts saved a stale source even after Start separately.
  return value?.context === 'thread' && typeof value.source === 'string' ? value.source : undefined
}
function restoreComposer() {
  const value = readLocalDraft<SavedComposer>('compose')
  const draft = portableDraft(value?.draft, sources)
  if (!draft) return
  const source = linkedSource(value)
  const turns = source ? readHistory().find((r) => r.id === source)?.thread?.turns : undefined
  if (turns?.length) return { draft: { ...draft, turns }, source }
  return { draft: { ...draft, answerSelection: undefined }, detached: !!value?.source }
}

function saveComposer(draft: Draft, source?: string) {
  if (!draft.prompt.trim()) return releaseDraft('compose')
  const stored = portableDraft(draft, sources)
  if (!stored) return
  if (source && draft.turns?.length) saveLocalDraft('compose', { draft: stored, context: 'thread', source })
  else {
    delete stored.answerSelection
    saveLocalDraft('compose', { draft: stored, context: 'independent' })
  }
}

function saveFollowUp(id: string, draft: Draft) {
  const stored = portableDraft(draft, sources)
  if (stored) saveLocalDraft('follow:' + id, stored)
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
  const [entry, setEntry] = useState<{ id: string; prompt: string; pick: boolean; decision?: boolean }>()
  const [projectFiles, setProjectFiles] = useState<{
    files: File[]
    append: (text: string) => void
    prompt: string
  }>()
  const [boardOpen, setBoardOpen] = useState<string>()
  const [boardBusy, setBoardBusy] = useState(false)
  const [followRefresh, setFollowRefresh] = useState(0)
  const [consent, setConsent] = useState<Spec>()
  const room = useRef<string>('')
  const runRooms = useRef(new Map<string, string>())
  const [materialKey, setMaterialKey] = useState('')
  const previewKey = useRef('')
  const currentKey = useRef('')

  const [hasWorkspace, setHasWorkspace] = useState(false)
  const [previewSupported, setPreviewSupported] = useState(false)
  const [budgetSupported, setBudgetSupported] = useState(false)
  const [retry, setRetry] = useState<{ spec: Spec; source: Run }>()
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
  const publisherImages = usePublisherImages(catalog?.iconSync?.revision)
  const [reviewNote, setReviewNote] = useState<string[]>([])
  const [canLogin, setLogin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [desktop, setDesktop] = useState(false)
  const [desktopUpdates, setDesktopUpdates] = useState(false)
  const [online, setOnline] = useState<boolean>()
  const rememberDrafts = useDraftPreference()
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
  useEffect(() => watchHistory(setHistory), [])
  const [current, setCurrent] = useState<Run | null>(null)
  const followDrafts = useRef(new Map<string, Draft>())
  useEffect(() => {
    const cleared = () => {
      followDrafts.current.clear()
      savedRevision.current = revisionDraft.current
    }
    window.addEventListener('concentus:drafts-cleared', cleared)
    return () => window.removeEventListener('concentus:drafts-cleared', cleared)
  }, [])
  function forgetFollowUp(id: string, submitted = false) {
    followDrafts.current.delete(id)
    if (submitted) releaseDraft('follow:' + id)
    else dropLocalDraft('follow:' + id)
  }
  // Retire drafts when history is trimmed for space or deleted in another window.
  const previousHistory = useRef(history)
  useEffect(() => {
    const kept = new Set(history.map((item) => item.id))
    for (const item of previousHistory.current) if (!kept.has(item.id)) forgetFollowUp(item.id)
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
        backup?: Step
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
  const [undo, setUndo] = useState<{ draft: Draft; flowId?: string; source?: string; roomId: string }>()
  const [pendingFlow, setPendingFlow] = useState<SavedFlow>()
  const [unsaved, setUnsaved] = useState<Run>()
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
    if (!current || active || unsaved?.id === current.id) return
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
    window.addEventListener('concentus:review-open', openReview)
    window.addEventListener('concentus:draft-error', failed)
    return () => {
      window.removeEventListener('concentus:review-open', openReview)
      window.removeEventListener('concentus:draft-error', failed)
    }
  }, [notify])
  useEffect(() => {
    // Background model scans reconcile slots without extending a draft's lifetime.
    if (!rememberDrafts) return
    if (unsent.current && savedRevision.current !== revisionDraft.current) {
      savedRevision.current = revisionDraft.current
      saveComposer(draft, composeSource.current)
    }
  }, [draft, rememberDrafts])
  useEffect(() => {
    if (rememberDrafts) for (const [id, pending] of followDrafts.current) saveFollowUp(id, pending)
  }, [rememberDrafts])
  function changingDraft() {
    revisionDraft.current++
    unsent.current = true
    draftChanged()
  }
  const selectedFlow = library.flows.find((f) => f.id === flowId)
  function nav(page: View) {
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
    async (reason: 'normal' | 'return' | 'manual' | 'change' = 'normal') => {
      const ticket = ++scan.current
      const trace = startScan(ticket, reason)
      scanning.current = true
      const manual = reason === 'manual'
      manualScan.current = manual
      if (manual || !seeded.current) setLoading(true)
      try {
        const force = (manual || reason === 'return') && !!revision.current
        const data = await fetchClients(force, manual, (row) => {
          trace.record(row, true)
          if (ticket !== scan.current) return
          setClients((previous) => {
            if (ticket !== scan.current) return previous
            return previous.some((c) => c.id === row.id)
              ? previous.map((c) => (c.id === row.id ? row : c))
              : [...previous, row]
          })
        })
        if (ticket !== scan.current) return trace.finish('stale')
        for (const row of data.clients) trace.record(row)
        trace.finish('applied')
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
          setDraft((old) => (old.materials?.length ? { ...old, materials: unshare(old.materials) } : old))
          for (const [id, row] of followDrafts.current)
            if (row.materials?.length)
              followDrafts.current.set(id, { ...row, materials: unshare(row.materials) })
          setFollowRefresh((v) => v + 1)
        }
        currentKey.current = key
        setMaterialKey(key)
        setSupportsDiscussions(data.discussions === true)
        setSupportsResume(data.resumeRelay === true)
        setSupportsTeamResume(data.resumeTeam === true)
        setIndependent(data.independent === true)
        setSupportsBlind(data.blindReview === true)
        setAdaptive(data.adaptiveDiscussion === true)
        setEnglishService(data.languages?.includes('en') === true)
        const list = [...data.clients, ...webClients]
        setClients(list)
        setCatalog(data.catalog)
        setLogin(data.canLogin)
        setOnline(true)
        if (manual)
          notify(
            list.some(
              (c: Client) =>
                c.probeReason || c.discoveryError || c.qwenLogin === 'failed' || c.browserLogin === 'failed',
            )
              ? t(
                  '已刷新，部分账号清单暂时不可用。',
                  'Refreshed. Some account model lists are temporarily unavailable.',
                )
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
      } catch {
        if (ticket !== scan.current) return trace.finish('stale')
        trace.finish('failed')
        setOnline(false)
        setWatching(false)
        revision.current = undefined
        setClients([])
        if (reason !== 'change')
          notify(
            t(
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
        void api('catalog')
          .then((r) => r.json())
          .then(setCatalog)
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
      run.autoPool?.map((s) => ({ ...slot(s.provider, s.model), policy: s.policy, budget: s.budget })) ??
      run.steps.map((s) => slot(s.provider, s.model, s.instruction))
    const selected = slots.map((s) => s.id)
    return {
      prompt: question(run),
      turns: run.thread?.turns,
      mode: run.automatic || run.team?.auto ? 'parallel' : run.mode,
      auto: run.automatic || run.team?.auto,
      demo: run.demo,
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
      )
      setHistory(next)
    } catch (error) {
      if (error instanceof CheckpointLimit)
        return notify(
          t(
            '删除这条续跑记录会重新打开上一个断点，超过 20 条上限。请先清理一个未完成任务。',
            'Deleting this continuation would reopen a checkpoint beyond the 20-task limit. Remove another unfinished task first.',
          ),
        )
      if (error instanceof HistoryConflict) {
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
  async function run(spec: Spec, source?: Run, backup?: Step) {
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
    setRetry(undefined)
    setReview(null)
    const start = () => {
      if (controller.current || unwritten.current) return
      const job = dispatchTask(spec, source, approvedStamp, source ? undefined : backup)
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
  async function dispatchTask(spec: Spec, source?: Run, approvedStamp?: string, backup?: Step) {
    if (controller.current) return
    const followId = !source && view === 'results' ? current?.id : undefined
    const submitted = revisionDraft.current
    setUndo(undefined)
    setMessage('')
    const cancel = new AbortController()
    controller.current = cancel
    setReplies({})
    const { resume, resumeTeam, thread = source?.thread, ...base } = spec
    // Earlier turns are already in the prompt. Keep the display copy in this browser.
    const request: Spec = { ...base, ...(resume && { resume }), ...(resumeTeam && { resumeTeam }) }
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
    const pool = source
      ? source.autoPool
      : spec.automatic && reviewed.current
        ? autoPool(reviewed.current.draft)
        : undefined
    let task: Run = {
      ...base,
      ...(pool && { autoPool: pool }),
      ...(source && { prior: continuationTotals(source) }),
      ...(thread && { thread: followId ? { ...thread, parentId: followId } : thread }),
      time: Date.now(),
      id: crypto.randomUUID(),
      results: runRows(spec).map((_, i) => carried[i] ?? { status: 'waiting' }),
    }
    const priorRoom = source || followId ? runRooms.current.get(source?.id ?? followId!) : room.current
    // Keep the editor on screen until the conversation and stop controls are ready.
    const ticket = viewing.current
    try {
      await Results.prepare()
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
    try {
      await prepareHistory()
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
    if (viewing.current !== ticket || cancel.signal.aborted) {
      controller.current = null
      return
    }
    if (priorRoom) runRooms.current.set(task.id, priorRoom)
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
      await persist(taskSnapshot(task), true)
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
      source || submitted === revisionDraft.current
        ? submittedDraft(followId ? 'follow:' + followId : 'compose', task.id, source?.id)
        : undefined
    // Paint partial text at most once per frame. Never put stream fragments
    // into the history, even while waiting for an earlier disk commit.
    let frame = 0
    let warned = false
    async function checkpoint(snapshot: Run) {
      try {
        return await persist(snapshot)
      } catch {
        if (!warned)
          notify(t('断点保存失败，请导出重要结果。', 'Checkpoint unavailable. Export any important results.'))
        warned = true
      }
    }
    function update(index: number, result: Result) {
      if (controller.current !== cancel || cancel.signal.aborted || !task.results[index]) return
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
      await runMixed(
        comparison ? comparisonRequest(spec, comparison.remaining) : request,
        cancel.signal,
        (index, row) => update(originalIndex(index), row),
        (s, signal, update, reply) => stream(s, signal, update, reply, approvedStamp, materialKey),
        (index, prompt) => handoff(originalIndex(index), prompt),
        spec.team?.blind
          ? supportsBlind
          : adaptive || (!spec.team?.live && supportsDiscussions && !exceedsLegacyCapacity(spec)),
        englishService,
      )
      const correction = correctionRequest(spec, task.results[0], backup)
      if (correction && !cancel.signal.aborted) {
        // Keep both calls and both usage records. Only the new, independently
        // constructed single request leaves this browser. No recursive retry.
        const first = task.results[0]
        task = {
          ...task,
          steps: [...task.steps, ...correction.steps],
          results: [first, { status: 'waiting' }],
        }
        setActive(task)
        if (!(await checkpoint(taskSnapshot(task))))
          throw Error(
            t('无法保存复核记录，未发起额外调用。', 'Could not save the review. No extra call was made.'),
          )
        cancel.signal.throwIfAborted()
        await stream(correction, cancel.signal, (_, row) => update(1, row))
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
      task = taskSnapshot(task)
      const recorded = await checkpoint(task)
      controller.current = null
      if (recorded) setHistory(recorded)
      unwritten.current = recorded ? undefined : task
      setUnsaved(unwritten.current)
      const finishDraft = () => {
        rememberTask(task)
        if (task.interrupted) return
        if (source) {
          const restored = retire?.()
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
      if (recorded) finishDraft()
      finalizeSaved.current = recorded ? undefined : finishDraft
      setCurrent(task)
      setActive(null)
      if (!spec.demo && spec.steps.some((s) => category(s.provider) !== '本机客户端')) void refresh()
    }
  }
  function start(draft: Draft, patch: (change: Partial<Draft>) => void) {
    if (unwritten.current) return notify(t('请先处理未保存的回答。', 'Resolve the unsaved answer first.'))
    if (controller.current || review || document.querySelector('dialog[open]')) return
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
    const context = draft.turns?.length
      ? threadPrompt(draft.prompt, draft.turns, t, draft.answerSelection)
      : undefined
    if (context?.error) return notify(context.error)
    if (context && plan && !draft.demo)
      notes.push(
        t('本次接收历史上下文的模型：', 'Recipients of prior context · ') +
          selected.map(display).join(t('、', ', ')),
      )
    if (context)
      notes.unshift(
        (context.answers.length
          ? t('本次引用回答 ', 'Selected answers ') +
            context.answers.map((a) => '#' + a.id).join(', ') +
            t('。', '. ')
          : t('会附上先前的问答。', 'Earlier turns are included. ')) +
          (context.shortened
            ? t('内容较长，已节选或省略部分上下文。', 'Some context was shortened or omitted to fit.')
            : ''),
      )
    const routed = plan ? { ...draft, selected: requested } : draft
    setReviewNote(notes)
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
        (selected[0].provider === backup.provider && !['openrouter', 'openwebui'].includes(backup.provider)),
    )
    reviewed.current = { draft, patch, plan, backup }
    const spec: Spec = {
      language: language(),
      mode: plan ? (steps.length === 1 ? 'single' : 'parallel') : draft.mode,
      ...(plan && { automatic: true, routing: plan.level }),
      demo: draft.demo,
      prompt: context?.prompt ?? draft.prompt.trim(),
      ...(context && { thread: { question: draft.prompt.trim(), turns: context.history } }),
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
        attachToSpec(routed, spec)
      } catch {
        return notify(inputError())
      }
      if (!spec.team && !spec.tokenLimit && spec.mode === 'relay')
        return notify(t('请使用新版接力。', 'Use a token-based relay.'))
      previewKey.current = materialKey
      setConsent(undefined)
    }
    // Warm the lazy view during review without starting a task.
    void Results.prepare().catch(() => {})
    void BudgetControls.prepare().catch(() => {})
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
  // New-tab shortcuts only move focus. In particular, never call newTask()
  // here because it can replace the draft that the user just left.
  const lastChat = useRef<'compose' | 'results'>('compose')
  const locateFile = useRef<((path: string) => boolean) | null>(null)
  useEffect(() => {
    if (view === 'compose' || view === 'results') lastChat.current = view
    if (!desktop) return
    function launch(event: Event) {
      const choice = (event as CustomEvent).detail
      if (!choice || document.querySelector('dialog[open]')) return
      switch (choice.action) {
        case 'chat':
          nav(result ? lastChat.current : 'compose')
          requestAnimationFrame(() =>
            document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus(),
          )
          break
        case 'search':
          nav('history')
          // The history field already autofocuses when it first mounts.
          document.querySelector<HTMLInputElement>('.history-search input')?.focus()
          break
        case 'workspace':
          nav('workspace')
          break
        case 'file':
          nav('workspace')
          if (typeof choice.value !== 'string' || !locateFile.current?.(choice.value))
            notify(t('文件不在当前项目中，请刷新文件列表。', 'File not in this project. Refresh the file list.'))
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
  const leadMissing = !!review?.team && !only.includes(review.steps[review.team.lead])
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
  const localPlan = review?.team?.auto ? 1 : 0
  const calls = review ? runRows(review).slice(localPlan) : []
  const subset = retry && comparisonPlan(retry.source)
  const checkedSpec =
    retry && subset ? comparisonRequest(retry.spec, subset.remaining) : (retry?.spec ?? review)
  const cappedSpec =
    checkedSpec?.tokenLimit && checkedSpec.limits?.outputTokens
      ? { ...checkedSpec, tokenLimit: Math.min(checkedSpec.tokenLimit, checkedSpec.limits.outputTokens) }
      : checkedSpec
  const budgetPlan = useBudgetPlan(budgetSupported ? cappedSpec : null)
  const offlineRoutes =
    retry && checkedSpec && !checkedSpec.demo
      ? budgetSteps(checkedSpec).filter(
          (s) =>
            !routeAvailable(
              s,
              clients.find((c) => c.id === s.provider),
            ),
        )
      : []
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
  // Reserve opening, proposals and review before counting optional replies in each channel.
  const legacyEnglish = review?.language === 'en' && !englishService
  const fixed = review?.team?.live
    ? [...(localPlan ? [] : [calls[0]]), ...review.steps, calls[calls.length - 1]]
    : calls
  const budget = Math.min(
    (review?.team?.callBudget ?? calls.length) - localPlan,
    calls.length,
    budgetPlan.plan?.budget.calls ?? Infinity,
  )
  const confirmRecipients = !!review && (cascading(review) || (review.automatic && hasInputs(review)))
  const proposedPlan = review?.automatic ? reviewed.current?.plan : undefined
  const backup = proposedPlan?.backup ? reviewed.current?.backup : undefined
  const approvedBackup =
    allowCorrection &&
    !review?.limits &&
    backup &&
    routeAvailable(
      backup,
      clients.find((c) => c.id === backup.provider),
    )
      ? backup
      : undefined
  const recipients = review ? [...review.steps, ...(approvedBackup ? [approvedBackup] : [])] : []
  const manual = calls.filter((s) => isWeb(s.provider)).length
  const fixedManual = fixed.filter((s) => isWeb(s.provider)).length
  const manualCount = Math.min(manual, budget - fixed.length + fixedManual)
  const autoCount = Math.min(calls.length - manual, budget - fixedManual) + (approvedBackup ? 1 : 0)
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
    setCurrent(run)
    nav('results')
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
    if (keep) {
      next.prompt = draft.prompt
      next.turns = draft.turns
      next.answerSelection = draft.answerSelection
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
    setUndo({ draft, flowId, source, roomId })
  }
  function newTask() {
    if (
      view !== 'compose' &&
      (unsent.current || view === 'guide' || view === 'connect' || view === 'workspace')
    )
      return nav('compose')
    const source = composeSource.current
    const roomId = room.current
    replaceDraft({
      ...draft,
      materials: undefined,
      prompt: '',
      turns: undefined,
      answerSelection: undefined,
      demo: false,
      slots: draft.slots.map((s) => ({ ...s, instruction: '' })),
    })
    if (draft.prompt || draft.demo || draft.turns || draft.materials?.length || flowId || roomId) {
      notify(t('已新建任务', 'New task created'))
      setUndo({ draft, flowId, source, roomId })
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
  function showBoard() {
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
      followDrafts.current.set(quoting.id, { ...pending, materials })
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
  const content = (
    <BrowserQuotes desktop={desktop} notify={notify}>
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
          <button className="text" onClick={() => exportRun(unsaved)}>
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
          change={setCatalog}
          loading={loading}
          clients={clients}
          canLogin={canLogin}
          target={target}
          watching={watching}
          rescan={() => void refresh('manual')}
          update={(c) => {
            ++scan.current
            scanning.current = false
            manualScan.current = false
            setLoading(false)
            setClients((list) => list.map((item) => (item.id === c.id ? c : item)))
          }}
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
          unsaved={result.id === unsaved?.id}
          resumeProps={{
            clients,
            native: supportsResume,
            teamSupported: supportsTeamResume,
            execute: (spec) => {
              if (spec.limits || result.limits)
                setRetry({ spec: { ...spec, limits: spec.limits ?? result.limits }, source: result })
              else void run(spec, result)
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
          edit={() => edit(result)}
          saveFlow={() => library.saveFlow(draftFromRun(result))}
          followUp={
            <FollowUp
              turns={nextTurns}
              stop={active ? () => controller.current?.abort() : undefined}
              key={'follow-' + result.id + '-' + followRefresh}
              openBoard={showBoard}
              openProject={(pick) => project(pick)}
              remember={(draft) => {
                draftChanged()
                const { turns: _history, ...pending } = draft
                followDrafts.current.set(result.id, pending)
                if (rememberDrafts) saveFollowUp(result.id, pending)
              }}
              initial={() => followUpDraft(result, nextTurns ?? [])}
              clients={clients}
              start={start}
              saveFlow={(next) => library.saveFlow(next)}
              connect={connect}
              busy={!!active || workspaceBusy}
              notify={notify}
              outdated={!!online && !supportsWorkflows}
            />
          }
        />
      )}
      {retry && (
        <Modal title={t('确认续跑预算', 'Confirm a new budget')} close={() => setRetry(undefined)}>
          <p>
            {t(
              '上次调用可能已计费。下方额度只计算这次续跑，清空后将不再限制。',
              'Previous calls may already have been charged. These limits apply only to the new run. Clearing them removes the caps.',
            )}
          </p>
          {retry.source.budget && <BudgetReport summary={retry.source.budget} />}
          <BudgetControls
            steps={checkedSpec ? budgetSteps(checkedSpec) : undefined}
            items={catalog?.items}
            value={retry.spec.limits}
            onChange={(limits) => setRetry({ ...retry, spec: { ...retry.spec, limits } })}
          />
          {budgetStatus}
          <RelayLimitPreview spec={checkedSpec} budget={budgetPlan.plan?.budget} items={catalog?.items} />
          {!!offlineRoutes.length && (
            <p className="error" role="alert">
              {t('请调整额度或重新连接以下模型。', 'Adjust the budget or reconnect these models.')}{' '}
              {offlineRoutes.map(display).join(t('、', ', '))}
            </p>
          )}
          <div className="actions confirm-actions">
            <button className="outline" onClick={() => setRetry(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="primary"
              disabled={!budgetSupported || budgetPlan.blocked || !!offlineRoutes.length}
              onClick={() => void run(retry.spec, retry.source)}
            >
              {t('批准并继续', 'Approve and resume')}
            </button>
          </div>
          {!budgetSupported && (
            <p role="alert">{t('请更新本地服务后再继续。', 'Update the local service to resume.')}</p>
          )}
        </Modal>
      )}
      {review && (
        <Modal
          title={
            missing.length ? t('还有模型未连接', 'Some models are unavailable') : t('确认执行', 'Confirm run')
          }
          close={() => setReview(null)}
        >
          {missing.length ? (
            <>
              <p>
                {missing.map(display).join(t('、', ', '))}{' '}
                {t(
                  '尚不可用。请先连接，或返回任务页改选已连接的模型。',
                  ' unavailable. Connect first or return and choose other models.',
                )}
              </p>
              <p>
                {t(
                  '也可以先用离线演练查看流程，不会调用模型或消耗额度。',
                  'You can also try an offline demo without calling any models or using credits.',
                )}
              </p>
              {!review.automatic && only.length === 1 && (
                <button className="text" onClick={() => useOnlineMembers()}>
                  {t('仅用', 'Run with')} {display(only[0])} {t('执行', 'only')}
                </button>
              )}
              {!review.automatic &&
                only.length > 1 &&
                (leadMissing ? (
                  <div className="replacement-list">
                    <p>
                      {t(
                        '保留已连接的成员，选择新的主模型。',
                        'Keep connected members and choose a new lead.',
                      )}
                    </p>
                    {only.map((s, i) => (
                      <button key={i} className="outline" onClick={() => useOnlineMembers(i)}>
                        {display(s)}
                      </button>
                    ))}
                  </div>
                ) : (
                  <button className="text" onClick={() => useOnlineMembers()}>
                    {t('仅用剩余模型重新核算', 'Review with connected models only')}
                  </button>
                ))}
              <div className="actions">
                <button
                  className="outline"
                  onClick={() => {
                    if (view !== 'results') return demo()
                    reviewed.current?.patch({ demo: true })
                    setReview(null)
                  }}
                >
                  {t('离线演练', 'Offline demo')}
                </button>
                <button className="primary" onClick={() => connect(missing[0].provider)}>
                  {t('模型连接', 'Connections')}
                </button>
              </div>
            </>
          ) : (
            <>
              {proposedPlan && (
                <p className="auto-plan">
                  {t('自动 · ', 'Auto · ')}
                  {autoDescription(
                    {
                      ...proposedPlan,
                      backup: approvedBackup ? proposedPlan.backup : undefined,
                      maxCalls: approvedBackup
                        ? 2
                        : Math.max(proposedPlan.base, Math.min(proposedPlan.maxCalls, budget)),
                    },
                    t,
                  )}
                </p>
              )}
              {backup && (
                <label className="material-consent">
                  <input
                    type="checkbox"
                    checked={!!approvedBackup}
                    disabled={
                      !!review.limits ||
                      !routeAvailable(
                        backup,
                        clients.find((c) => c.id === backup.provider),
                      )
                    }
                    onChange={(e) => setAllowCorrection(e.target.checked)}
                  />
                  <span>
                    {t('本地校验失败时，允许以下模型复核一次', 'If a local check fails, allow one review by')}{' '}
                    <b>{display(backup)}</b>
                    <br />
                    <small>
                      {review.limits
                        ? t('任务预算已启用，不追加调用。', 'Disabled while task limits are set.')
                        : t(
                            '仅发送原题与纠错提示，不转发首答。',
                            'Only the question and check instructions will be sent.',
                          )}
                    </small>
                  </span>
                </label>
              )}
              <MaterialSummary spec={review} />
              {confirmRecipients && (
                <label className="material-consent">
                  <input
                    type="checkbox"
                    checked={consent === review}
                    onChange={(e) => setConsent(e.target.checked ? review : undefined)}
                  />
                  {review.automatic
                    ? t(
                        '确认本次资料接收范围，允许回复在以下模型间流转：',
                        'Confirm the material scope and allow replies to circulate among these models · ',
                      ) + review.steps.map(display).join(t('、', ', '))
                    : t(
                        '允许回复和交接内容在本组内流转。',
                        'Allow answers and handoffs to circulate in this group.',
                      )}
                </label>
              )}
              <TokenEstimate
                text={[review.prompt, review.sharedMaterial, ...review.steps.map((s) => s.material)]
                  .filter(Boolean)
                  .join('\n')}
              />
              {budgetSupported && (
                <BudgetControls
                  steps={recipients}
                  items={catalog?.items}
                  value={review.limits}
                  onChange={(limits) => setReview({ ...review, limits })}
                />
              )}
              {budgetStatus}
              <RelayLimitPreview spec={checkedSpec} budget={budgetPlan.plan?.budget} items={catalog?.items} />
              {review.team && (
                <div className="run-plan">
                  <span>
                    {review.team.auto
                      ? t('本地规划', 'Local plan')
                      : review.team.blind
                        ? t('评判标准', 'Criteria')
                        : review.team.independent
                          ? t('审查重点', 'Review focus')
                          : review.team.rounds
                            ? t('主模型开场', 'Opening')
                            : t('主模型分工', 'Task assignment')}
                  </span>
                  <b>
                    {review.team.auto
                      ? t('不调用模型', 'No model call')
                      : display(review.steps[review.team.lead])}
                  </b>
                  <span>
                    {review.team.independent
                      ? t('独立首答', 'Independent drafts')
                      : review.team.blind
                        ? t('独立作答', 'Answers')
                        : review.team.rounds
                          ? t('各自提案', 'Proposals')
                          : t('并行执行', 'In parallel')}
                  </span>
                  <b>{review.steps.map(display).join(t('、', ', '))}</b>
                  {!!review.team.rounds && (
                    <>
                      <span>
                        {review.team.blind
                          ? t('匿名互评', 'Blind review')
                          : review.team.live
                            ? t('实时讨论', 'Live discussion')
                            : t('相互讨论', 'Discussion')}
                      </span>
                      <b>
                        {review.team.auto
                          ? t(
                              '按需追加最多 ' +
                                Math.max(0, budget - review.steps.length - 1) +
                                ' 次核对，含检验共不超过 ' +
                                budget +
                                ' 次调用',
                              'Up to ' +
                                Math.max(0, budget - review.steps.length - 1) +
                                ' additional checks, ' +
                                budget +
                                ' calls including review',
                            )
                          : review.team.blind
                            ? t('每人一次，只评其他答案', 'One review each, excluding own answer')
                            : review.team.live
                              ? t('每人最多回应 ', 'Up to ') +
                                review.team.rounds +
                                t(
                                  ' 次，整场最多 ',
                                  review.team.rounds === 1
                                    ? ' reply per model and '
                                    : ' replies per model and ',
                                ) +
                                budget +
                                t(' 次调用', ' calls in total')
                              : review.team.rounds +
                                t(
                                  ' 轮，每轮每个模型回应一次',
                                  review.team.rounds === 1
                                    ? ' round, one reply per model'
                                    : ' rounds, one reply per model per round',
                                )}
                      </b>
                    </>
                  )}
                  <span>{t('检验与汇总', 'Final review')}</span>
                  <b>{display(review.steps[review.team.reviewer])}</b>
                </div>
              )}
              {review.team?.independent && (
                <p>
                  {t(
                    '首答阶段不共享本轮分工或其他回答。首答结束后再交叉核对，网页模型请另开对话。',
                    'Drafts receive no current assignments or peer answers. Cross-checks start after drafting. Use fresh web chats.',
                  )}
                </p>
              )}
              {review.team?.live && (
                <p>
                  {review.team.auto
                    ? t(
                        '为最终检验保留一次调用。必要时追加反例检查，未发言的请求和失败也计入预算。',
                        'One call is reserved for review. Additional checks run as needed. Passes and failures count too.',
                      )
                    : t(
                        '仅发布新观点。全员同意、没有新观点或用尽讨论预算后，进入最终检验。预算含开场和检验，表态、跳过和失败也各占一次。',
                        'Only new ideas are shared. Review starts when everyone agrees, no one has more to add or the discussion budget runs out. The opening, review, votes, skipped requests and failures all count toward the limit.',
                      )}
                </p>
              )}
              {review.team?.live && autoCount > 0 && (
                <p>
                  {!adaptive || legacyEnglish
                    ? t(
                        '兼容模式下自动模型依次调用，发言完成后立即显示。启动新版服务可同时调用多个模型。',
                        'The older service runs models one at a time and shows each reply when complete. Restart the updated service for concurrent calls.',
                      )
                    : review.steps.every((s) => isWeb(s.provider) || s.provider === 'codex')
                      ? t(
                          '工作台会自动调节并发数。Codex 在发言完成后整条显示回复。',
                          'Concurrency adjusts automatically. Codex replies appear when complete.',
                        )
                      : t(
                          '工作台会自动调节并发数。支持流式输出的接口会逐段显示，其他模型完成后整条显示。',
                          'Concurrency adjusts automatically. Supported providers stream replies as they are written. Other replies appear when complete.',
                        )}
                </p>
              )}
              {review.team &&
                !review.team.live &&
                (legacyEnglish ||
                  (review.team.blind && !supportsBlind) ||
                  (!adaptive &&
                    (exceedsLegacyCapacity(review) || (!!review.team.rounds && !supportsDiscussions)))) &&
                autoCount > 0 && (
                  <p>
                    {t(
                      '当前服务为兼容模式，同一轮的自动模型依次发言，彼此只看到前几轮的内容。重启新版服务后可同时发言。',
                      'The older service calls one model at a time. Models see only previous rounds. Restart the updated service for concurrent calls.',
                    )}
                  </p>
                )}
              {legacyEnglish && review.tokenLimit && autoCount > 0 && (
                <p>
                  Restart the updated local service for English relay instructions. The current service still
                  uses Chinese handoff instructions.
                </p>
              )}
              {review.tokenLimit && (
                <p>
                  {t('每棒申请预算', 'Requested per step ·')}{' '}
                  {Math.min(review.tokenLimit, review.limits?.outputTokens ?? Infinity)}{' '}
                  {t(
                    'Token。任务完成即停止。支持限额的接口会设置输出上限，其他客户端和网页依靠模型主动交接，可能超过预算。',
                    'tokens. The relay ends when the task is complete. Supported APIs enforce the limit. Other clients and web models follow instructions and may exceed it.',
                  )}
                </p>
              )}
              {manualCount > 0 && (
                <p>
                  {(review.tokenLimit || !!review.team?.rounds) && t('最多 ', 'Up to ')}
                  {manualCount}{' '}
                  {recipients.some((s) => s.provider === 'museManual')
                    ? t(
                        '个步骤需在官网或 Muse Code 手动发送并回填。',
                        manualCount === 1
                          ? ' step requires manual submission on the website or in Muse Code. Paste the reply here.'
                          : ' steps require manual submission on the website or in Muse Code. Paste each reply here.',
                      )
                    : t(
                        '个网页步骤由你在官网发送，再将回复粘贴回来。工作台不会读取网页登录信息或自动发送。',
                        (manualCount === 1 ? ' web step requires' : ' web steps require') +
                          ' you to send the task and paste the reply. Concentus never reads your sign-in details or sends messages on your behalf.',
                      )}
                </p>
              )}
              {autoCount > 0 && (
                <p>
                  {t('最多发起', 'Up to')} {autoCount}{' '}
                  {t(
                    '次自动调用，可能消耗账号额度或产生 API 费用。',
                    autoCount === 1
                      ? 'automatic call may use account credits or incur API charges.'
                      : 'automatic calls may use account credits or incur API charges.',
                  )}
                </p>
              )}
              {reviewNote.map((text) => (
                <small key={text}>{text}</small>
              ))}
              {recipients.some((s) => s.provider === 'openrouter') && (
                <p>
                  {t(
                    'OpenRouter 会把任务转发给模型服务商。单价上限用于筛选，实际费用取决于用量和供应商。',
                    'OpenRouter forwards the task to model providers. Price caps filter models. Actual charges depend on usage and provider rates.',
                  )}
                </p>
              )}
              {!review.team && (
                <p className="summary">
                  {review.steps.map(display).join(review.mode === 'relay' ? ' → ' : ' / ')}
                </p>
              )}
              <p>
                {t('执行时会发送任务全文。', 'Each call includes the full task. ')}
                {review.mode === 'relay' &&
                  t(
                    '后续模型还会收到已有正文和交接进度。',
                    'Later models also receive the draft and handoff notes. ',
                  )}
                {review.team &&
                  (review.team.live
                    ? t(
                        '完整发言会共享给后续发言的模型和检验模型。长文会节选。',
                        'Completed messages are shared with subsequent speakers and the reviewer. Long messages may be shortened. ',
                      )
                    : review.team.blind
                      ? t(
                          '工作台用随机代号分享其他人的答案，检验模型会收到匿名答案和评语。长文可能节选。原文中的身份线索会保留，网页端请为每一步新建对话。',
                          'Participants see other answers under random labels. The reviewer sees anonymous answers and feedback. Long replies may be shortened. Text can still reveal identity. Start a fresh web chat at each step. ',
                        )
                      : review.team.rounds
                        ? t(
                            '提案和每轮发言会在参与模型间共享，最后交给检验模型汇总。过长的内容会节选。',
                            'Proposals and replies are shared with participants and the reviewer. Long messages may be shortened. ',
                          )
                        : t(
                            '主模型也参与并行。分工会发给各参与者，检验模型会收到分工和各方报告。',
                            'The lead also completes a subtask. Each participant gets their own assignment. The reviewer receives all assignments and reports. ',
                          ))}
                {recipients.some(
                  (s) => !isWeb(s.provider) && s.provider !== 'ollama' && s.provider !== 'openwebui',
                ) && t('云端模型将收到所选内容。', 'Cloud models receive the selected content. ')}
                {recipients.some((s) => s.provider === 'openwebui') &&
                  t(
                    '本机 Open WebUI 也可能将内容转发到云端。',
                    'Local Open WebUI may also forward content to cloud services.',
                  )}
              </p>
              <div className="actions confirm-actions">
                <button className="outline" onClick={() => setReview(null)}>
                  {t('取消', 'Cancel')}
                </button>
                <button
                  className="primary"
                  disabled={budgetPlan.blocked || (confirmRecipients && consent !== review)}
                  onClick={() => run(review, undefined, approvedBackup)}
                >
                  {t('确认执行', 'Confirm run')}
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
      {pendingFlow && (
        <Modal
          title={t('要保留当前任务内容吗？', 'Keep the current task?')}
          close={() => setPendingFlow(undefined)}
        >
          <p>
            {t(
              '这个组合带有任务内容。保留当前内容会沿用未发送的正文和追问上下文，只切换模型和执行设置。',
              'This preset has its own prompt. Keep your draft and earlier turns to change just the models and execution settings.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => applyFlow(pendingFlow, false)}>
              {t('使用组合内容', 'Use preset prompt')}
            </button>
            <button className="primary" onClick={() => applyFlow(pendingFlow, true)}>
              {t('保留当前内容', 'Keep my draft')}
            </button>
          </div>
        </Modal>
      )}
      {removal && (
        <Modal
          title={
            removal.kind === 'recent'
              ? removal.flow
                ? t('从最近移除这个组合？', 'Remove this setup from Recent?')
                : t('清空最近组合？', 'Clear recent setups?')
              : removal.run
                ? t('删除这条记录？', 'Delete this task?')
                : t('清空所有历史记录？', 'Clear all history?')
          }
          close={() => askRemoval(undefined)}
        >
          {removal.kind === 'recent' ? (
            <p>
              {t(
                '历史记录和常用组合会保留。下次使用后，搭配会重新出现在「最近」中。',
                'Your history and presets will stay intact. The setup will return to Recent next time you use it.',
              )}
            </p>
          ) : (
            <>
              {removal.run && (
                <p className="summary">
                  {question(removal.run).slice(0, 100)}
                  {question(removal.run).length > 100 && '…'}
                </p>
              )}
              {removal.run && reopensCheckpoint(history, removal.run.id) && (
                <p>
                  {t(
                    '删除这条续跑记录后，可以从上一条未完成记录继续。不会自动调用模型。',
                    'Deleting this continuation makes its previous checkpoint available again. No models will run automatically.',
                  )}
                </p>
              )}
              <p>
                {t('删除后无法恢复。', 'This cannot be undone. ')}
                {removal.run &&
                  t(
                    '由它继续的对话会保留这段问答，需另行删除。',
                    'Later turns keep their own copy of this exchange. Delete them separately. ',
                  )}
                {!removal.run && t('「最近」也会清空。', 'Recent setups will also be cleared. ')}
                {!removal.run &&
                  !!unreadableHistory().length &&
                  t('隔离的记录也将删除。', 'Isolated records will also be deleted. ')}
                {t('常用组合和已导出的文件不受影响。', 'Presets and exported files will stay intact.')}
              </p>
            </>
          )}
          <div className="actions">
            <button className="outline" onClick={() => askRemoval(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button className="outline danger" onClick={confirmRemoval}>
              {removal.kind === 'recent'
                ? removal.flow
                  ? t('确认移除', 'Remove')
                  : t('确认清空', 'Clear')
                : t('确认删除', 'Delete')}
            </button>
          </div>
        </Modal>
      )}
      {library.dialog}
      {message && (
        <div role="status" className="toast">
          {message}
          {undo && (
            <button
              onClick={() => {
                replaceDraft(undo.draft, undo.flowId, undo.source, undo.roomId)
                setUndo(undefined)
                setMessage('')
              }}
            >
              {t('撤销', 'Undo')}
            </button>
          )}
        </div>
      )}
    </BrowserQuotes>
  )
  const shell = (
    <Shell
      view={view}
      conversationTitle={
        view === 'results' && result
          ? (result.thread?.turns[0]?.question ?? question(result)).slice(0, 80)
          : undefined
      }
      menu={menu}
      mobile={mobile}
      toggleMenu={() => setMenu(!menu)}
      dark={dark}
      online={online}
      desktop={desktop}
      desktopUpdates={desktopUpdates}
      clients={clients}
      watching={watching}
      checkHealth={() => refresh('manual')}
      loginPending={loginPending}
      unsaved={!!unsaved}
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
void changeHistory(undefined, false, sourceDraft ? [sourceDraft] : []).then(
  () => root.render(<App historyUnavailable={false} />),
  () => root.render(<App historyUnavailable={true} />),
)
