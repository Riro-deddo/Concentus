import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  api,
  available,
  display,
  fromList,
  isCloud,
  category,
  initialSlots,
  readHistory,
  saveHistory,
  slot,
  sources,
  stream,
  templates,
  type Client,
  type Provider,
  type Run,
  type Spec,
  type View,
} from './data'
import { Composer, type Draft } from './Composer'
import { Connections, Guide, History, Results } from './Pages'
import { Modal, Shell } from './ui'
import './style.css'
import './views.css'

const initial: Draft = { prompt: '', mode: 'parallel', slots: [], selected: [], demo: false }
const narrow = () => window.matchMedia('(max-width: 850px)').matches

function App() {
  const [view, show] = useState<View>('compose')
  const [target, setTarget] = useState<Provider>()
  const [menu, setMenu] = useState(!narrow())
  const [dark, setDark] = useState(() => localStorage.getItem('concentus:theme') === 'dark')
  const [clients, setClients] = useState<Client[]>([])
  const [canLogin, setLogin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [online, setOnline] = useState<boolean>()
  const [draft, setDraft] = useState<Draft>(initial)
  const [history, setHistory] = useState(readHistory)
  const [current, setCurrent] = useState<Run | null>(null)
  const [active, setActive] = useState<Run | null>(null)
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<Spec | null>(null)
  const timer = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const seeded = useRef(false)
  const notify = useCallback((msg: string) => {
    setMessage(msg)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setMessage(''), 3800)
  }, [])
  function nav(page: View) {
    if (page === 'results' && active) setCurrent(null)
    show(page)
    if (narrow()) setMenu(false)
    window.scrollTo(0, 0)
  }
  function patch(change: Partial<Draft>) {
    setDraft((old) => ({ ...old, ...change }))
  }
  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const data = await (await api('clients')).json()
      setClients(data.clients)
      setLogin(data.canLogin)
      setOnline(true)
      if (!seeded.current) {
        const slots = initialSlots(data.clients)
        setDraft((d) => ({
          ...d,
          slots,
          selected: slots.slice(0, d.mode === 'single' ? 1 : 2).map((s) => s.id),
        }))
        seeded.current = true
      } else {
        setDraft((d) => ({
          ...d,
          slots: d.slots.map((s) =>
            fromList(s.provider) && !s.model
              ? { ...s, model: data.clients.find((c: Client) => c.id === s.provider)?.models[0] || '' }
              : s,
          ),
        }))
      }
    } catch {
      setOnline(false)
      notify('无法连接本地服务，请检查启动窗口并重新检测。')
    } finally {
      setLoading(false)
    }
  }, [notify])
  useEffect(() => {
    void refresh()
    const onResize = () => setMenu(!narrow())
    const mq = window.matchMedia('(max-width: 850px)')
    mq.addEventListener('change', onResize)
    return () => mq.removeEventListener('change', onResize)
  }, [refresh])
  useEffect(() => {
    const next = Math.min(...clients.map((c) => c.expiresAt ?? Infinity))
    if (!Number.isFinite(next)) return
    const id = window.setTimeout(() => void refresh(), Math.max(0, next - Date.now()) + 100)
    return () => clearTimeout(id)
  }, [clients, refresh])
  useEffect(() => {
    const id = setInterval(async () => {
      try {
        setOnline((await fetch('/mark.svg', { cache: 'no-store' })).ok)
      } catch {
        setOnline(false)
      }
    }, 15000)
    return () => clearInterval(id)
  }, [])

  function useClient(provider: Provider) {
    const c = clients.find((item) => item.id === provider)!
    const existing = draft.slots.find(
      (s) =>
        s.provider === provider &&
        (!fromList(provider) || c.models.includes(s.model)) &&
        (!isCloud(provider) || s.model === c.models[0]),
    )
    const s = existing || slot(provider, c.models[0])
    const selected = draft.selected.filter((id) => {
      const current = draft.slots.find((t) => t.id === id)
      return id !== s.id && available(clients.find((c) => c.id === current?.provider))
    })
    const ids = draft.mode === 'single' ? [s.id] : [...selected.slice(0, 5), s.id]
    patch({
      slots: existing ? draft.slots : [...draft.slots, s],
      selected: ids,
      demo: false,
      mode: ids.length === 1 ? 'single' : draft.mode,
    })
    nav('compose')
    notify('已选择 ' + sources[provider].name)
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
      prompt: draft.prompt || '为周末读书会拟三个有趣的主题。',
    })
    setReview(null)
    nav('compose')
  }
  function template(i: number) {
    const t = templates[i]
    const selected = [...draft.selected]
    for (const s of draft.slots) {
      if (selected.length >= 2) break
      if (!selected.includes(s.id) && (draft.demo || available(clients.find((c) => c.id === s.provider))))
        selected.push(s.id)
    }
    const slots = draft.slots.map((s) => ({ ...s, instruction: t.roles[selected.indexOf(s.id)] || '' }))
    const existing = templates.find((t) => draft.prompt.startsWith(t.text))
    const text = existing ? draft.prompt.slice(existing.text.length).trimStart() : draft.prompt
    patch({ mode: t.mode, prompt: t.text + (text ? '\n' + text : ''), slots, selected })
    nav('compose')
  }
  function edit(run: Run) {
    const slots = run.steps.map((s) => slot(s.provider, s.model, s.instruction))
    patch({ prompt: run.prompt, mode: run.mode, demo: run.demo, slots, selected: slots.map((s) => s.id) })
    nav('compose')
  }
  function save(runs: Run[]) {
    try {
      setHistory(saveHistory(runs))
    } catch {
      notify('无法写入浏览器历史，请导出重要结果。')
    }
  }
  async function run(spec: Spec) {
    if (controller.current) return
    setReview(null)
    const cancel = new AbortController()
    controller.current = cancel
    let task: Run = {
      ...spec,
      time: Date.now(),
      id: crypto.randomUUID(),
      results: spec.steps.map(() => ({ status: 'waiting' })),
    }
    setCurrent(null)
    setActive(task)
    nav('results')
    try {
      await stream(spec, cancel.signal, (index, result) => {
        task = { ...task, results: task.results.map((r, i) => (i === index ? result : r)) }
        setActive(task)
      })
    } catch (e) {
      const error = cancel.signal.aborted ? '已手动停止。' : (e as Error).message
      task = {
        ...task,
        results: task.results.map((r) =>
          ['running', 'waiting'].includes(r.status)
            ? { status: cancel.signal.aborted ? 'stopped' : 'error', error }
            : r,
        ),
      }
    } finally {
      controller.current = null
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
    const spec: Spec = {
      mode: draft.mode,
      demo: draft.demo,
      prompt: draft.prompt.trim(),
      steps: steps.map(({ provider, model, instruction }) => ({ provider, model, instruction })),
    }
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
  const connect = (provider?: Provider) => {
    setTarget(provider)
    setReview(null)
    nav('connect')
    void refresh()
  }
  const missing =
    review?.steps.filter((s) => {
      const c = clients.find((c) => c.id === s.provider)
      return !available(c) || (fromList(s.provider) && !c?.models.includes(s.model))
    }) || []
  const result = active || current
  const only = review?.steps.filter((s) => !missing.includes(s)) || []
  function newTask() {
    if (view === 'results' || view === 'history') {
      patch({ prompt: '', demo: false, slots: draft.slots.map((s) => ({ ...s, instruction: '' })) })
    }
    nav('compose')
  }
  return (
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
      nav={(page) => (page === 'connect' ? connect() : page === 'compose' ? newTask() : nav(page))}
      template={template}
    >
      {view === 'compose' && (
        <Composer
          draft={draft}
          patch={patch}
          clients={clients}
          start={start}
          connect={connect}
          busy={!!active}
          notify={notify}
        />
      )}
      {view === 'connect' && (
        <Connections
          loading={loading}
          clients={clients}
          canLogin={canLogin}
          target={target}
          update={(c) => setClients((list) => list.map((item) => (item.id === c.id ? c : item)))}
          refresh={refresh}
          use={useClient}
          demo={demo}
          notify={notify}
        />
      )}
      {view === 'guide' && <Guide connect={() => connect()} demo={demo} />}
      {view === 'history' && (
        <History
          runs={history}
          save={save}
          create={newTask}
          select={(r) => {
            if (active) return notify('任务执行中，结束后可查看历史详情。')
            setCurrent(r)
            nav('results')
          }}
        />
      )}
      {view === 'results' && result && (
        <Results
          run={result}
          active={!!active}
          stop={() => controller.current?.abort()}
          edit={() => edit(result)}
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
                    setReview({ ...review, mode: 'single', steps: only })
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
              <p>将发起 {review.steps.length} 次模型调用，可能消耗账号额度或产生 API 费用。</p>
              <p className="summary">
                {review.steps.map(display).join(review.mode === 'relay' ? ' → ' : ' ／ ')}
              </p>
              <p>
                每个模型都会收到任务全文。{review.mode === 'relay' && '接力还会将上一棒的输出发给下一棒。'}
                {review.steps.some((s) => s.provider !== 'ollama' && s.provider !== 'openwebui') &&
                  '云端模型将收到所选内容。'}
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
      {message && (
        <div role="status" className="toast">
          {message}
        </div>
      )}
    </Shell>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
