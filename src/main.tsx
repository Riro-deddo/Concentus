import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { maxCalls, validateBudget } from '../shared/budget.mjs'
import { exceedsLegacyCapacity, runMixed } from '../shared/web-tasks.mjs'
import { hideRecent } from '../shared/recent-combinations.mjs'
import { restoreFlow, snapshotFlow, type SavedFlow } from '../shared/saved-flows.mjs'
import { useFlowLibrary } from './Flows'
import { chooseModel } from '../shared/policy.mjs'
import { builtins, withAccounts, policyLabels, inactive, type Catalog } from './catalog'
import {
  api,
  defaultRounds,
  display,
  fromList,
  isCloud,
  isWeb,
  webClients,
  webIds,
  category,
  historyKey,
  initialSlots,
  readHistory,
  runRows,
  reconcileSlots,
  routeAvailable,
  saveHistory,
  writeHistory,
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
import { Composer, type Draft } from './Composer'
import { Connections, Guide, History, Results } from './Pages'
import { Modal, Shell } from './ui'
import { PublisherImages, usePublisherImages } from './ModelLogo'
import './style.css'
import './views.css'
import './web.css'
import './leaderboard.css'
import './catalog.css'
import './composer.css'
import './flows.css'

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

function App() {
  const [view, show] = useState<View>('compose')
  const [target, setTarget] = useState<Provider>()
  const [mineVisit, setMineVisit] = useState(0)
  const [menu, setMenu] = useState(!narrow())
  const [dark, setDark] = useState(() => localStorage.getItem('concentus:theme') === 'dark')
  const [clients, setClients] = useState<Client[]>([])
  const [catalog, setCatalog] = useState<Catalog>()
  const publisherImages = usePublisherImages(catalog?.iconSync?.revision)
  const [reviewNote, setReviewNote] = useState<string[]>([])
  const [canLogin, setLogin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [online, setOnline] = useState<boolean>()
  const [draft, setDraft] = useState<Draft>(initial)
  const [history, setHistory] = useState(readHistory)
  const [removal, askRemoval] = useState<Removal>()
  useEffect(() => {
    function syncHistory(event: StorageEvent) {
      if (event.key === historyKey || event.key === null) setHistory(readHistory())
    }
    window.addEventListener('storage', syncHistory)
    return () => window.removeEventListener('storage', syncHistory)
  }, [])
  const [current, setCurrent] = useState<Run | null>(null)
  const [active, setActive] = useState<Run | null>(null)
  const [draftReplies, setReplies] = useState<Record<number, string>>({})
  const pendingReplies = useRef(new Map<number, (value: string | null) => void>())
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<Spec | null>(null)
  const timer = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const seeded = useRef(false)
  const revision = useRef<string | undefined>(undefined)
  const scan = useRef(0)
  const scanning = useRef(false)
  const [watching, setWatching] = useState(false)
  const [supportsWorkflows, setSupportsWorkflows] = useState(false)
  const [supportsDiscussions, setSupportsDiscussions] = useState(false)
  const [adaptive, setAdaptive] = useState(false)
  const [flowId, setFlowId] = useState<string>()
  const [undo, setUndo] = useState<{ draft: Draft; flowId?: string }>()
  const notify = useCallback((msg: string) => {
    setUndo(undefined)
    setMessage(msg)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setMessage('')
      setUndo(undefined)
    }, 5200)
  }, [])
  const library = useFlowLibrary(notify, clients, draft.slots)
  const selectedFlow = library.flows.find((f) => f.id === flowId)
  function nav(page: View) {
    if (page === 'results' && active) setCurrent(null)
    show(page)
    if (narrow()) setMenu(false)
    window.scrollTo(0, 0)
  }
  function patch(change: Partial<Draft>) {
    if (undo) {
      setUndo(undefined)
      setMessage('')
    }
    setDraft((old) => ({ ...old, ...change }))
  }
  const refresh = useCallback(
    async (reason: 'normal' | 'return' | 'manual' | 'change' = 'normal') => {
      const ticket = ++scan.current
      scanning.current = true
      const manual = reason === 'manual'
      if (manual || !seeded.current) setLoading(true)
      try {
        const force = (manual || reason === 'return') && !!revision.current
        const data = await (
          await (force ? api('clients/refresh', { accounts: manual }) : api('clients'))
        ).json()
        if (ticket !== scan.current) return
        revision.current = data.revision
        setWatching(!!data.revision)
        setSupportsWorkflows(data.workflows === true)
        setSupportsDiscussions(data.discussions === true)
        setAdaptive(data.adaptiveDiscussion === true)
        const list = [...data.clients, ...webClients]
        setClients(list)
        setCatalog(data.catalog)
        setLogin(data.canLogin)
        setOnline(true)
        if (manual)
          notify(
            list.some((c: Client) => c.discoveryError)
              ? '已刷新，部分账号清单暂时不可用。'
              : '已刷新客户端和模型列表。',
          )
        const first = !seeded.current
        seeded.current = true
        setDraft((d) => {
          if (!first || d.slots.length) return { ...d, slots: reconcileSlots(d.slots, d.selected, list) }
          const slots = initialSlots(list)
          return {
            ...d,
            slots,
            mode: slots.length === 1 ? 'single' : d.mode,
            selected: slots.slice(0, d.mode === 'single' ? 1 : 2).map((s) => s.id),
          }
        })
      } catch {
        if (ticket !== scan.current) return
        setOnline(false)
        setWatching(false)
        revision.current = undefined
        setClients([])
        if (reason !== 'change') notify('无法连接本地服务，请检查启动窗口后刷新。')
      } finally {
        if (ticket === scan.current) {
          scanning.current = false
          setLoading(false)
        }
      }
    },
    [notify],
  )
  useEffect(() => {
    void refresh()
    const onResize = () => setMenu(!narrow())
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
      if (!document.hidden)
        focusTimer = window.setTimeout(() => {
          if (!scanning.current) void refresh('return')
        }, 180)
    }
    const id = window.setInterval(check, watching ? 5000 : 20000)
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      disposed = true
      window.clearInterval(id)
      window.clearTimeout(focusTimer)
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [refresh, watching])

  function useClient(provider: Provider) {
    const c = clients.find((item) => item.id === provider)!
    const existing = draft.slots.find(
      (s) =>
        s.provider === provider && routeAvailable(s, c) && (!isCloud(provider) || s.model === c.models[0]),
    )
    const s = existing || slot(provider, c.verifiedModels?.[0] || c.models[0])
    const selected = draft.selected.filter((id) => {
      const current = draft.slots.find((t) => t.id === id)
      return (
        id !== s.id &&
        current &&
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
      mode: ids.length === 1 ? 'single' : draft.mode,
    })
    nav('compose')
    notify('已选择 ' + sources[provider].name)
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
      rounds: draft.rounds ?? defaultRounds,
      live: draft.live ?? true,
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
        ? '已选择三个网页版，分别回填即可对比。'
        : '已安排三棒，回填未完成的交接内容后继续。',
    )
  }
  function demo() {
    let slots = draft.slots.filter((s) => !fromList(s.provider) || s.model)
    if (slots.length < 2) slots = initialSlots([])
    const ids = draft.selected.filter((id) => slots.some((s) => s.id === id))
    const count = draft.mode === 'single' ? 1 : 2
    patch({
      demo: true,
      slots,
      selected: ids.length >= count ? ids : slots.slice(0, count).map((s) => s.id),
      prompt: draft.prompt || '为周末读书会拟一个主题和讨论问题。',
    })
    setReview(null)
    nav('compose')
  }
  function draftFromRun(run: Run): Draft {
    const slots = run.steps.map((s) => slot(s.provider, s.model, s.instruction))
    const selected = slots.map((s) => s.id)
    return {
      prompt: run.prompt,
      mode: run.mode,
      demo: run.demo,
      slots: reconcileSlots(slots, selected, clients),
      selected,
      compare: run.mode === 'parallel' && !run.team,
      lead: run.team && slots[run.team.lead].id,
      rounds: run.team ? (run.team.rounds ?? 0) : defaultRounds,
      live: run.team ? !!run.team.live : true,
      callBudget: run.team?.callBudget,
      reviewer: run.team && run.team.reviewer !== run.team.lead ? slots[run.team.reviewer].id : undefined,
      tokenLimit: run.tokenLimit,
    }
  }
  function edit(run: Run) {
    setDraft(draftFromRun(run))
    setFlowId(undefined)
    if (run.mode === 'relay' && !run.tokenLimit)
      notify('已切换到按 Token 预算续写，旧版分步要求只在历史中保留。')
    nav('compose')
  }
  function save(runs: Run[]) {
    try {
      setHistory(saveHistory(runs))
    } catch {
      notify('无法写入浏览器历史，请导出重要结果。')
    }
  }
  function confirmRemoval() {
    if (!removal) return
    const all = readHistory()
    const next =
      removal.kind === 'recent'
        ? hideRecent(all, sources, removal.flow)
        : removal.run
          ? all.filter((r) => r.id !== removal.run!.id)
          : []
    askRemoval(undefined)
    try {
      setHistory(writeHistory(next))
    } catch {
      return notify('无法更新浏览器历史，未保存更改。')
    }
    if (removal.kind === 'history' && current && (!removal.run || current.id === removal.run.id)) {
      setCurrent(null)
      if (!active && view === 'results') nav('history')
    }
    notify(
      removal.kind === 'recent'
        ? removal.flow
          ? '已从最近移除'
          : '已清空最近组合'
        : removal.run
          ? '已删除记录'
          : '已清空历史记录',
    )
  }
  async function run(spec: Spec) {
    if (controller.current) return
    setReview(null)
    setUndo(undefined)
    setMessage('')
    const cancel = new AbortController()
    controller.current = cancel
    setReplies({})
    let task: Run = {
      ...spec,
      time: Date.now(),
      id: crypto.randomUUID(),
      results: runRows(spec).map(() => ({ status: 'waiting' })),
    }
    setCurrent(null)
    setActive(task)
    nav('results')
    // Paint partial text at most once per frame. The terminal event always replaces the preview.
    let frame = 0
    function update(index: number, result: Result) {
      if (controller.current !== cancel || cancel.signal.aborted || !task.results[index]) return
      const old = task.results[index]
      if (result.delta !== undefined) {
        if (!spec.team?.live || old.status !== 'running' || typeof result.delta !== 'string') return
        const output = (old.output ?? '') + result.delta
        task = { ...task, results: task.results.map((r, i) => (i === index ? { ...old, output } : r)) }
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            if (controller.current === cancel && !cancel.signal.aborted) setActive(task)
          })
        return
      }
      task = { ...task, results: task.results.map((r, i) => (i === index ? result : r)) }
      setActive(task)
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
      await runMixed(
        spec,
        cancel.signal,
        update,
        stream,
        handoff,
        adaptive || (!spec.team?.live && supportsDiscussions && !exceedsLegacyCapacity(spec)),
      )
    } catch (e) {
      const error = cancel.signal.aborted ? '已手动停止。' : (e as Error).message
      task = {
        ...task,
        results: task.results.map((r) =>
          ['running', 'waiting', 'handoff'].includes(r.status)
            ? {
                status: cancel.signal.aborted ? 'stopped' : 'error',
                error,
                attempted: r.status !== 'waiting',
              }
            : r,
        ),
      }
    } finally {
      if (frame) cancelAnimationFrame(frame)
      cancel.abort()
      controller.current = null
      pendingReplies.current.clear()
      setReplies({})
      setCurrent(task)
      setActive(null)
      save([task, ...readHistory()])
      if (!spec.demo && spec.steps.some((s) => category(s.provider) !== '本机客户端')) void refresh()
    }
  }
  function start() {
    if (controller.current || review || document.querySelector('dialog[open]')) return
    if (!draft.prompt.trim() || draft.prompt.length > 12000) {
      document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
      return notify('请输入 1 到 12000 个字符的任务描述。')
    }
    const steps = draft.selected.map((id) => draft.slots.find((s) => s.id === id)!)
    if (steps.length < (draft.mode === 'single' ? 1 : 2))
      return notify(draft.mode === 'single' ? '请选择一个模型。' : '请至少选择两个模型。')
    const items = withAccounts(catalog?.items ?? builtins, clients)
    const selected: Step[] = []
    const notes: string[] = []
    try {
      for (const s of steps) {
        const resolved = draft.demo
          ? { provider: s.provider, model: s.model, instruction: s.instruction }
          : chooseModel(s, items, clients)
        if (
          !draft.demo &&
          resolved.provider === 'openrouter' &&
          items.some((m) => m.router === resolved.model && inactive(m, new Date().toISOString().slice(0, 10)))
        )
          throw Error(resolved.model + ' 已下架或到期，请更换模型。')
        if (s.policy && s.policy !== 'fixed')
          notes.push(
            '第 ' + (selected.length + 1) + ' 步 · ' + policyLabels[s.policy] + '　' + display(resolved),
          )
        selected.push(resolved)
      }
    } catch (e) {
      return notify((e as Error).message)
    }
    if (new Set(selected.map((s) => s.provider + '|' + s.model)).size < selected.length)
      notes.push('有多个步骤选中了同一模型，将分别调用并计费。')
    setReviewNote(notes)
    const spec: Spec = {
      mode: draft.mode,
      demo: draft.demo,
      prompt: draft.prompt.trim(),
      steps: selected.map((s) => ({ ...s, instruction: '' })),
    }
    if (spec.mode === 'parallel' && !draft.compare) {
      const lead = Math.max(0, draft.selected.indexOf(draft.lead ?? ''))
      const reviewer = draft.selected.indexOf(draft.reviewer ?? '')
      const rounds = draft.rounds ?? defaultRounds
      spec.team = {
        lead,
        reviewer: reviewer < 0 ? lead : reviewer,
        rounds,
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
      return notify('本机服务需要更新，请重新运行新版 start.cmd。')
    if (
      !adaptive &&
      spec.tokenLimit &&
      exceedsLegacyCapacity(spec) &&
      !spec.demo &&
      spec.steps.some((step) => !isWeb(step.provider))
    )
      return notify('旧服务无法为这组接力设置 Token 上限。请重启新版服务后执行。')
    if (spec.demo) void run(spec)
    else setReview(spec)
  }
  useEffect(() => {
    if (view !== 'compose') return
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        start()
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
      return !routeAvailable(s, c)
    }) || []
  const result = active || current
  const only = review?.steps.filter((s) => !missing.includes(s)) || []
  const calls = review ? runRows(review) : []
  // Reserve opening, proposals and review before counting optional replies in each channel.
  const fixed = review?.team?.live ? [calls[0], ...review.steps, calls[calls.length - 1]] : calls
  const budget = Math.min(review?.team?.callBudget ?? calls.length, calls.length)
  const manual = calls.filter((s) => isWeb(s.provider)).length
  const fixedManual = fixed.filter((s) => isWeb(s.provider)).length
  const manualCount = Math.min(manual, budget - fixed.length + fixedManual)
  const autoCount = Math.min(calls.length - manual, budget - fixedManual)
  function openRun(run: Run) {
    if (active) return notify('任务执行中，结束后可查看历史详情。')
    setCurrent(run)
    nav('results')
  }
  function replaceDraft(next: Draft, id?: string) {
    setDraft({ ...next, slots: reconcileSlots(next.slots, next.selected, clients) })
    setFlowId(id)
    nav('compose')
  }
  function loadFlow(flow: SavedFlow) {
    const next = restoreFlow(flow)
    if (!next.prompt.trim() && view === 'compose') next.prompt = draft.prompt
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
    replaceDraft(next, flow.id)
    notify(unavailable ? '组合已载入，部分模型需重新连接或更换。' : '已载入「' + flow.name + '」')
    setUndo({ draft, flowId })
  }
  function newTask() {
    if (view === 'guide' || view === 'connect') return nav('compose')
    replaceDraft({
      ...draft,
      prompt: '',
      demo: false,
      slots: draft.slots.map((s) => ({ ...s, instruction: '' })),
    })
    if (draft.prompt || draft.demo || flowId) {
      notify('已新建任务')
      setUndo({ draft, flowId })
    } else if (undo) {
      setMessage('')
      setUndo(undefined)
    }
  }
  const shell = (
    <Shell
      view={view}
      menu={menu}
      toggleMenu={() => setMenu(!menu)}
      dark={dark}
      online={online}
      active={!!active}
      toggle={() => {
        localStorage.setItem('concentus:theme', dark ? 'light' : 'dark')
        setDark(!dark)
      }}
      nav={(page) =>
        page === 'connect' ? connect(undefined, true) : page === 'compose' ? newTask() : nav(page)
      }
      history={history}
      openRun={openRun}
      removeRun={(run) => askRemoval({ kind: 'history', run })}
      removeRecent={(flow) => askRemoval({ kind: 'recent', flow })}
      currentId={current?.id}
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
      {view === 'compose' && (
        <Composer
          draft={draft}
          patch={patch}
          clients={clients}
          start={start}
          saveFlow={() => library.saveFlow(draft, selectedFlow, (f) => setFlowId(f.id))}
          connect={connect}
          busy={!!active}
          notify={notify}
          outdated={!!online && !supportsWorkflows}
        />
      )}
      {view === 'connect' && (
        <Connections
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
          run={result}
          drafts={draftReplies}
          setDraft={(index, value) => setReplies((old) => ({ ...old, [index]: value }))}
          submit={(index, value) => pendingReplies.current.get(index)?.(value)}
          active={!!active}
          stop={() => controller.current?.abort()}
          edit={() => edit(result)}
          saveFlow={() => library.saveFlow(draftFromRun(result))}
        />
      )}
      {review && (
        <Modal title={missing.length ? '还有模型未连接' : '确认执行'} close={() => setReview(null)}>
          {missing.length ? (
            <>
              <p>{missing.map(display).join('、')} 尚不可用。请先连接，或返回任务页改选已连接的模型。</p>
              <p>也可以先用离线演练查看流程，不会调用模型或消耗额度。</p>
              {only.length === 1 && (
                <button
                  className="text"
                  onClick={() => {
                    const id = draft.selected[review.steps.indexOf(only[0])]
                    patch({ mode: 'single', selected: [id] })
                    setReviewNote([])
                    setReview({ prompt: review.prompt, demo: false, mode: 'single', steps: only })
                  }}
                >
                  仅用 {display(only[0])} 执行
                </button>
              )}
              <div className="actions">
                <button className="outline" onClick={demo}>
                  离线演练
                </button>
                <button className="primary" onClick={() => connect(missing[0].provider)}>
                  模型连接
                </button>
              </div>
            </>
          ) : (
            <>
              {review.team && (
                <div className="run-plan">
                  <span>{review.team.rounds ? '主模型开场' : '主模型分工'}</span>
                  <b>{display(review.steps[review.team.lead])}</b>
                  <span>{review.team.rounds ? '各自提案' : '并行执行'}</span>
                  <b>{review.steps.map(display).join('、')}</b>
                  {!!review.team.rounds && (
                    <>
                      <span>{review.team.live ? '实时讨论' : '相互讨论'}</span>
                      <b>
                        {review.team.live
                          ? '每人最多回应 ' + review.team.rounds + ' 次，整场最多 ' + budget + ' 次调用'
                          : review.team.rounds + ' 轮，每轮每个模型回应一次'}
                      </b>
                    </>
                  )}
                  <span>检验与汇总</span>
                  <b>{display(review.steps[review.team.reviewer])}</b>
                </div>
              )}
              {review.team?.live && (
                <p>
                  仅发布新观点。全员同意、没有新观点或用尽讨论预算后，进入最终检验。预算含开场和检验，表态、跳过和失败也各占一次。
                </p>
              )}
              {review.team?.live && autoCount > 0 && (
                <p>
                  {!adaptive
                    ? '兼容模式下自动模型依次调用，发言完成后立即显示。启动新版服务可同时调用多个模型。'
                    : review.steps.every((s) => isWeb(s.provider) || s.provider === 'codex')
                      ? '工作台会自动调节并发数。Codex 在发言完成后整条显示回复。'
                      : '工作台会自动调节并发数。支持流式输出的接口会逐段显示，其他模型完成后整条显示。'}
                </p>
              )}
              {review.team &&
                !review.team.live &&
                !adaptive &&
                (exceedsLegacyCapacity(review) || (!!review.team.rounds && !supportsDiscussions)) &&
                autoCount > 0 && (
                  <p>
                    当前服务为兼容模式，同一轮的自动模型依次发言，彼此只看到前几轮的内容。重启新版服务后可同时发言。
                  </p>
                )}
              {review.tokenLimit && (
                <p>
                  每棒输出预算 {review.tokenLimit}{' '}
                  Token。任务完成即停止。支持限额的接口会设置输出上限，其他客户端和网页依靠模型主动交接，可能超过预算。
                </p>
              )}
              {manualCount > 0 && (
                <p>
                  {(review.tokenLimit || !!review.team?.rounds) && '最多 '}
                  {manualCount}{' '}
                  {review.steps.some((s) => s.provider === 'museManual')
                    ? '个步骤需在官网或 Muse Code 手动发送并回填。'
                    : '个网页步骤由你在官网发送，再将回复粘贴回来。工作台不会读取网页登录信息或自动发送。'}
                </p>
              )}
              {autoCount > 0 && <p>最多发起 {autoCount} 次自动调用，可能消耗账号额度或产生 API 费用。</p>}
              {reviewNote.map((text) => (
                <small key={text}>{text}</small>
              ))}
              {review.steps.some((s) => s.provider === 'openrouter') && (
                <p>OpenRouter 会把任务转发给模型服务商。单价上限用于筛选，实际费用取决于用量和供应商。</p>
              )}
              {!review.team && (
                <p className="summary">
                  {review.steps.map(display).join(review.mode === 'relay' ? ' → ' : ' ／ ')}
                </p>
              )}
              <p>
                执行时会发送任务全文。{review.mode === 'relay' && '后续模型还会收到已有正文和交接进度。'}
                {review.team &&
                  (review.team.live
                    ? '完整发言会共享给后续发言的模型和检验模型。长文会节选。'
                    : review.team.rounds
                      ? '提案和每轮发言会在参与模型间共享，最后交给检验模型汇总。过长的内容会节选。'
                      : '主模型也参与并行。分工会发给各参与者，检验模型会收到分工和各方报告。')}
                {review.steps.some(
                  (s) => !isWeb(s.provider) && s.provider !== 'ollama' && s.provider !== 'openwebui',
                ) && '云端模型将收到所选内容。'}
                {review.steps.some((s) => s.provider === 'openwebui') &&
                  '本机 Open WebUI 也可能将内容转发到云端。'}
              </p>
              <div className="actions">
                <button className="outline" onClick={() => setReview(null)}>
                  取消
                </button>
                <button className="primary" onClick={() => run(review)}>
                  确认执行
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
      {removal && (
        <Modal
          title={
            removal.kind === 'recent'
              ? removal.flow
                ? '从最近移除这个组合？'
                : '清空最近组合？'
              : removal.run
                ? '删除这条记录？'
                : '清空所有历史记录？'
          }
          close={() => askRemoval(undefined)}
        >
          {removal.kind === 'recent' ? (
            <p>历史记录和常用组合会保留。下次使用后，搭配会重新出现在「最近」中。</p>
          ) : (
            <>
              {removal.run && (
                <p className="summary">
                  {removal.run.prompt.slice(0, 100)}
                  {removal.run.prompt.length > 100 && '…'}
                </p>
              )}
              <p>删除后无法恢复。{!removal.run && '「最近」也会清空。'}常用组合和已导出的文件不受影响。</p>
            </>
          )}
          <div className="actions">
            <button className="outline" onClick={() => askRemoval(undefined)}>
              取消
            </button>
            <button className="outline danger" onClick={confirmRemoval}>
              {removal.kind === 'recent' ? (removal.flow ? '确认移除' : '确认清空') : '确认删除'}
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
                replaceDraft(undo.draft, undo.flowId)
                setUndo(undefined)
                setMessage('')
              }}
            >
              撤销
            </button>
          )}
        </div>
      )}
    </Shell>
  )
  return <PublisherImages.Provider value={publisherImages}>{shell}</PublisherImages.Provider>
}

createRoot(document.getElementById('root')!).render(<App />)
