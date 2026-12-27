import { context, queuedRisks } from '../shared/board-turn.mjs'
import { scanPrivacy, sensitiveText } from '../shared/privacy-review.mjs'
import { createHmac, randomUUID } from 'node:crypto'
import { translator } from '../shared/language.mjs'
import { validWorkspaceStep, workspaceChoices } from '../shared/workspace-models.mjs'
import { createBoardStore } from './board-store.mjs'
import { createBoardInvoker } from './board-invoke.mjs'
import { BudgetError } from './task-budget.mjs'
import { apiNotice } from './api-dispatch.mjs'

const key = ({ provider, model }) => provider + ':' + model
const initial = () => ({ revision: 0, seq: 0, members: [], messages: [], read: {} })
const integer = (n) => Number.isSafeInteger(n) && n >= 0
const amount = (n) => Number.isFinite(n) && n >= 0
const money = (n) =>
  n === undefined || (amount(n) && n >= 0.000001 && n <= 1000 && Math.round(n * 1e6) / 1e6 === n)
const uuid = (s) => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s)
const owned = new Set()
const receiptLimit = 512
const validTickets = (items, count) =>
  items === undefined ||
  (Array.isArray(items) && items.length <= count && items.every(uuid) && new Set(items).size === items.length)
const displayMoney = (n) => Number(n.toPrecision(15))

// Two local service instances can share application data. An interrupted
// approval never authorizes work, and a live one cannot be replaced.
function inUse(run) {
  if (run?.status !== 'active') return false
  if (run.pid === process.pid) return owned.has(run.token)
  if (!Number.isSafeInteger(run.pid) || run.pid < 1 || run.pid > 2147483647) invalid()
  try {
    process.kill(run.pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}
const validText = (s) =>
  typeof s === 'string' &&
  s.length <= 4000 &&
  !!s.trim() &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF]/u.test(s)
const validMembers = (m) =>
  Array.isArray(m) && m.length <= 100 && m.every(validWorkspaceStep) && new Set(m.map(key)).size === m.length
function validAuthor(id) {
  if (id === 'user') return true
  if (typeof id !== 'string' || !id.includes(':')) return false
  const i = id.indexOf(':')
  return validWorkspaceStep({ provider: id.slice(0, i), model: id.slice(i + 1) })
}
function invalid() {
  throw Error('Invalid board')
}

// Fold an approval into the previous batches only when the next one starts.
// While it is current, receipts can still settle after stop. No per-message
// information, model identifiers, prices or spending limits enter this sum.
function totals({ previous, run }) {
  const base = previous ?? {
    batches: 0,
    calls: 0,
    spent: 0,
    reserved: 0,
    unknown: 0,
    silent: 0,
    ...(run && { partial: true }), // Older versions kept the latest batch only.
  }
  if (!run) return base
  return {
    batches: base.batches + 1,
    calls: base.calls + run.calls,
    spent: base.spent + run.spent,
    reserved: base.reserved + run.reserved,
    unknown: base.unknown + run.unknown,
    silent: base.silent + (run.silent ?? 0),
    ...(base.partial && { partial: true }),
  }
}

function validate(board, task = false) {
  const { revision, seq, members, messages, read, run, previous } = board
  if (
    !integer(revision) ||
    !integer(seq) ||
    !validMembers(members) ||
    !read ||
    typeof read !== 'object' ||
    Array.isArray(read) ||
    Object.entries(read).some(([id, n]) => !validAuthor(id) || !integer(n) || n > seq) ||
    !Array.isArray(messages) ||
    messages.length > 500
  )
    invalid()
  const requests = new Set()
  let last = 0
  for (const { id, at, from, to, text, replyTo, pinned, requestId } of messages) {
    if (
      !integer(id) ||
      id <= last ||
      id > seq ||
      !integer(at) ||
      !validAuthor(from) ||
      from === to ||
      (to !== '*' && !(task && to === 'local') && !validAuthor(to)) ||
      !validText(text) ||
      (requestId !== undefined && (from !== 'user' || !uuid(requestId) || requests.has(requestId))) ||
      (replyTo !== undefined && (!integer(replyTo) || replyTo >= id || !replyTo)) ||
      (pinned !== undefined && typeof pinned !== 'boolean')
    )
      invalid()
    last = id
    if (requestId !== undefined) requests.add(requestId)
  }
  if (
    previous !== undefined &&
    (!run ||
      !previous ||
      Array.isArray(previous) ||
      Object.keys(previous).some(
        (k) => !['batches', 'calls', 'spent', 'reserved', 'unknown', 'silent', 'partial'].includes(k),
      ) ||
      !integer(previous.batches) ||
      previous.batches > revision ||
      !integer(previous.calls) ||
      previous.calls > previous.batches * 100 ||
      !integer(previous.unknown) ||
      previous.unknown > previous.calls ||
      !integer(previous.silent) ||
      previous.silent > previous.calls ||
      !amount(previous.spent) ||
      !amount(previous.reserved) ||
      (previous.partial !== undefined && previous.partial !== true))
  )
    invalid()
  if (
    run !== undefined &&
    (!uuid(run.token) ||
      !integer(run.calls) ||
      !integer(run.limit) ||
      run.limit < 1 ||
      run.limit > 100 ||
      run.calls > run.limit ||
      (run.once !== undefined && (run.once !== true || run.limit !== 1)) ||
      !money(run.usd) ||
      !amount(run.spent) ||
      !amount(run.reserved) ||
      !integer(run.unknown) ||
      !validTickets(run.awaiting, run.unknown) ||
      !validTickets(run.earlier, Math.min(receiptLimit, previous?.unknown ?? 0)) ||
      !integer(run.silent ?? 0) ||
      (run.silent ?? 0) > run.calls ||
      run.unknown > run.calls ||
      !['active', 'stopped', 'budget', 'limit', 'error', 'interrupted'].includes(run.status))
  )
    invalid()
}

function append(board, from, to, text, replyTo, requestId) {
  if (!validText(text) || board.messages.length >= 500) invalid()
  board.messages.push({
    id: ++board.seq,
    at: Date.now(),
    from,
    to,
    text: text.trim(),
    ...(replyTo && { replyTo }),
    ...(requestId && { requestId }),
  })
}
class Notice extends Error {}
const conflict = () => Object.assign(Error(), { code: 'conflict' })
const full = (t) => t('留言已达 500 条，请先删除部分留言。', 'Board is full. Delete some messages first.')
function edit(board, body, t, task) {
  const { action, to, text, replyTo } = body
  const ids = new Set(board.members.map(key))
  if (action === 'clear') {
    delete board.run
    delete board.previous
    Object.assign(board, initial(), { revision: board.revision })
  } else if (action === 'members') {
    if (!validMembers(body.members)) invalid()
    board.members = body.members.map(({ provider, model }) => ({ provider, model }))
    // Preserve delivery cursors when a previously selected member comes back.
    const retained = new Set([...board.members.map(key), ...board.messages.flatMap((m) => [m.from, m.to])])
    for (const id of Object.keys(board.read))
      if (!retained.has(id) && !board.messages.some((m) => m.to === '*')) delete board.read[id]
  } else if (action === 'post') {
    if (body.requestId !== undefined && !uuid(body.requestId)) invalid()
    if (board.messages.length >= 500) throw new Notice(full(t))
    if (!validText(text) || (to !== '*' && !(task && to === 'local') && !ids.has(to)))
      throw new Notice(t('请核对留言和收件人。', 'Check the message and recipient.'))
    if (replyTo !== undefined) {
      const ref = board.messages.find((m) => m.id === replyTo)
      if (!ref || (ref.to !== '*' && ![ref.from, ref.to].includes(to)))
        throw new Notice(
          t('定向留言只能回复给原参与者。', 'Only original participants can receive a directed reply.'),
        )
    }
    append(board, 'user', to, text, replyTo, body.requestId)
  } else if (action === 'pin' || action === 'delete') {
    const index = board.messages.findIndex((m) => m.id === body.message)
    if (index < 0) throw conflict()
    if (action === 'pin') board.messages[index].pinned = !board.messages[index].pinned
    else {
      board.messages.splice(index, 1)
      for (const m of board.messages) if (m.replyTo === body.message) delete m.replyTo
    }
  } else invalid()
}

// Exactly one unread trigger per call. Never advance over a private message
// when processing a later public post, even when history has been shortened.
function nextTurn(state, available, cursor, through = Infinity) {
  for (let i = 0; i < state.members.length; i++) {
    const index = (cursor + i) % state.members.length
    const member = state.members[index],
      id = key(member)
    if (available && !available.has(id)) continue
    const read = state.read[id] ?? 0
    const trigger = state.messages.find(
      (m) => m.id <= through && m.id > read && m.from !== id && (m.to === '*' || m.to === id),
    )
    if (trigger) return { member, id, read, trigger, index }
  }
}
// Only an explicit approval in a live view can start a turn. The durable
// record contains receipts, never a reusable authorization or provider key.
export function createBoardService({
  dataDir,
  clients,
  resolve: resolveFolder,
  acquire,
  now = Date.now,
  heartbeatMs = 30000,
  lifetimeMs = 1800000,
  delayMs = 900,
  probeMs = 5000,
}) {
  const folders = createBoardStore(dataDir, { initial, validate })
  // Task IDs are fresh client capabilities, never paths or persisted history
  // IDs. The project resolver and durable storage only accept project keys.
  const tasks = new Map()
  function resolve(id, touch) {
    if (typeof id === 'string' && id.startsWith('task:')) {
      if (!uuid(id.slice(5))) invalid()
      return id
    }
    return resolveFolder(id, touch)
  }
  // Use the exact same approval, account binding, cancellation and billing
  // pipeline as project boards. Mutations here are synchronous and atomic.
  // Clone both ways: presenting a snapshot removes the private run token.
  const store = {
    async read(id) {
      if (!id.startsWith('task:')) return folders.read(id)
      const state = tasks.get(id)
      if (!state) return initial()
      tasks.delete(id)
      tasks.set(id, state)
      return structuredClone(state)
    },
    async change(id, revision, mutate) {
      if (!id.startsWith('task:')) return folders.change(id, revision, mutate)
      if (closed) throw conflict()
      const state = structuredClone(tasks.get(id) ?? initial())
      if (state.revision !== revision) throw conflict()
      mutate(state)
      state.revision++
      validate(state, true)
      if (!tasks.has(id) && tasks.size >= 24) {
        const idle = [...tasks.keys()].find((key) => !approvals.has(key) && !inUse(tasks.get(key).run))
        if (!idle) throw conflict()
        tasks.delete(idle)
      }
      tasks.delete(id)
      tasks.set(id, structuredClone(state))
      return state
    },
  }
  const approvals = new Map()
  const starting = new Set()
  const stampKey = randomUUID()
  const privateMessage = (text) => (clients.privacyRisk ?? sensitiveText)(text)
  const identities = (board) =>
    board.messages.filter((m) => clients.privacyIdentity?.(m.text)).map((m) => m.id)
  function noSecret(text, t) {
    if (typeof text === 'string' && privateMessage(text))
      throw new Notice(
        t(
          '留言含疑似凭据，已停止。请移除敏感内容后重试。',
          'Possible credential in a message. Remove it before trying again.',
        ),
      )
  }
  let closed = false
  function connectionStamp(project, members) {
    const routes = members.map((m) => [key(m), clients.connectionRevision?.(m.provider)])
    return createHmac('sha256', stampKey)
      .update(JSON.stringify([project, routes]))
      .digest('hex')
  }
  function changed(s) {
    return s.connectionStamp !== connectionStamp(s.project, s.members)
  }
  const changedReason = (t) =>
    t(
      '成员连接已变化，请重新核对并确认启动。',
      'A member connection changed. Review the members and confirm again.',
    )
  const expiredReason = (t) =>
    t('讨论授权已过期，请重新确认。', 'Discussion approval expired. Confirm again to continue.')
  const movedReason = (t) =>
    t('项目已关闭或已更改，请重新打开。', 'Project closed or changed. Reopen the folder.')
  function live(session) {
    return (
      !closed &&
      approvals.get(session.project) === session &&
      !session.controller.signal.aborted &&
      now() < session.until &&
      now() - session.seen < heartbeatMs
    )
  }
  function renew(session) {
    session.seen = now()
    clearTimeout(session.timer)
    session.timer = setTimeout(
      () => void stop(session, 'stopped', expiredReason(translator(session.language))).catch(() => {}),
      Math.max(1, Math.min(heartbeatMs, session.until - now())),
    ).unref()
  }
  // A rolled-over approval accepts only its first outstanding bill. Consume
  // the matching ticket in the same revision as the prior ledger change.
  async function record(session, mutate, accounting, bill) {
    const receipt = accounting === 'receipt'
    const matches = (run) => run?.token === session.token && (receipt || run.status === 'active')
    const outstanding = (run) => receipt && bill?.ticket && run?.earlier?.includes(bill.ticket)
    for (let n = 0; n < 8; n++) {
      const state = await store.read(session.project)
      const rolled = !matches(state.run)
      if (rolled && !outstanding(state.run)) throw conflict()
      if (receipt && !rolled) {
        const due = session.invoker.receipts()
        if (state.run.calls !== session.sent || Object.keys(due).every((k) => state.run[k] === due[k])) return
      }
      try {
        const saved = await store.change(session.project, state.revision, (b) => {
          if (rolled) {
            if (!outstanding(b.run) || !b.previous?.unknown) throw conflict()
            b.run.earlier = b.run.earlier.filter((ticket) => ticket !== bill.ticket)
            b.previous.unknown--
            b.previous.spent += bill.reportedUsd
            b.previous.reserved = Math.max(0, Math.round(b.previous.reserved * 1e9) - bill.reserved) / 1e9
            return
          }
          if (!matches(b.run)) throw conflict()
          mutate(b, b.run)
          const awaiting = session.invoker.unsettled()
          if (awaiting.length) b.run.awaiting = awaiting
          else delete b.run.awaiting
        })
        // Only consecutive accounting writes may be transparent to a
        // concurrent post. A message, pin or read cursor breaks the range.
        const owner = rolled ? approvals.get(session.project) : session
        if (accounting && owner?.token === saved.run.token)
          owner.ledger = {
            from: owner.ledger?.to === state.revision ? owner.ledger.from : state.revision,
            to: saved.revision,
          }
        return saved
      } catch (error) {
        if (error.code !== 'conflict') throw error
      }
    }
    throw conflict()
  }
  function release(session) {
    owned.delete(session.token)
    clearTimeout(session.timer)
    if (approvals.get(session.project) === session) approvals.delete(session.project)
    session.controller.abort()
  }
  async function stop(session, status, reason) {
    if (session.stopping) return session.stopping
    session.controller.abort()
    clearTimeout(session.timer)
    session.stopping = record(session, (_, run) => {
      run.calls = session.sent
      Object.assign(run, session.invoker.receipts())
      run.status = status
      if (reason) run.reason = reason
    }).finally(() => release(session))
    return session.stopping
  }
  function inspect(session) {
    const t = translator(session.language)
    if (!live(session)) throw new Notice(expiredReason(t))
    if (changed(session)) throw new Notice(changedReason(t))
  }
  async function checkProject(session) {
    try {
      if ((await resolve(session.id)) === session.project) return
    } catch {
      // Never send the old board's context after replacement or closure.
    }
    throw new Notice(movedReason(translator(session.language)))
  }
  async function dispatch(s) {
    const { project, controller, language } = s
    const signal = controller.signal,
      t = translator(language)
    let releaseLock
    try {
      const state = await store.read(project)
      inspect(s)
      if (state.run?.token !== s.token || state.run.status !== 'active') return release(s)
      if (state.run.calls >= state.run.limit) return await stop(s, 'limit')
      if (!nextTurn(state, null, s.cursor, s.through)) {
        s.waiting = 'empty'
        return
      }
      if (state.messages.length >= 500) return await stop(s, 'error', full(t))
      releaseLock = acquire()
      if (!releaseLock) {
        s.waiting = 'busy'
        return
      }
      s.waiting = 'scanning'
      await checkProject(s)
      let choices
      try {
        choices = workspaceChoices(await clients.discover())
      } catch {
        s.next = now() + probeMs
        s.online = undefined
        s.waiting = 'offline'
        return
      }
      inspect(s)
      const available = new Set(choices.map(key))
      s.online = s.members.map(key).filter((id) => available.has(id))
      const turn = nextTurn(state, available, s.cursor, s.through)
      if (!turn) {
        s.next = now() + probeMs
        s.waiting = 'offline'
        return
      }
      const { member, id, read, trigger, index } = turn
      s.current = id
      s.currentMessage = trigger.id
      s.waiting = undefined
      let sent = false
      const reply = await s.invoker.invoke({
        member,
        read,
        messages: context(state, turn),
        checkSource(source, prompt) {
          noSecret(prompt, t)
          for (const message of source) {
            noSecret(message.text, t)
            const reviewed = s.reviewed.get(id)?.get(message.id) ?? []
            if (
              scanPrivacy(message.text).some((risk) => !reviewed.includes(risk)) ||
              (clients.privacyIdentity?.(message.text) && !reviewed.includes('identity'))
            )
              throw new Notice(
                t(
                  '发现新增敏感内容或接收范围变化。已暂停，未发送本条留言，请重新核对并启动。',
                  'New sensitive content or a wider audience. Paused before sending. Review the queue and restart.',
                ),
              )
          }
        },
        signal,
        onStart: async () => {
          inspect(s)
          await checkProject(s)
          await record(
            s,
            (b, run) => {
              inspect(s)
              if (
                run.calls >= run.limit ||
                b.messages.length >= 500 ||
                (b.read[id] ?? 0) !== read ||
                !b.messages.some((m) => m.id === trigger.id) ||
                !b.members.some((m) => key(m) === id)
              )
                throw conflict()
              run.calls++
              Object.assign(run, s.invoker.projected())
            },
            'reservation',
          )
          await checkProject(s)
        },
        onSent: () => {
          // Persistence can outlast a heartbeat or a system suspend.
          // Recheck synchronously at the final admission point.
          inspect(s)
          s.sent++
          sent = true
        },
        onCharge: (_, bill) => {
          if (sent && !closed) {
            void record(
              s,
              (_, run) => {
                Object.assign(run, s.invoker.receipts())
                // A late bill can exhaust an idle approval. Let any in-flight
                // answer finish and settle at the normal completion point.
                if (!s.current && run.status === 'active' && s.invoker.atLimit()) run.status = 'budget'
              },
              'receipt',
              bill,
            )
              .then((saved) => {
                if (saved?.run.token === s.token && saved.run.status === 'budget') release(s)
              })
              .catch(() => {})
          }
        },
      })
      inspect(s)
      await checkProject(s)
      if (reply) noSecret(reply.text, t)
      const saved = await record(s, (b, run) => {
        inspect(s)
        Object.assign(run, s.invoker.receipts())
        if (reply) append(b, id, reply.to, reply.text, trigger.id)
        else run.silent = (run.silent ?? 0) + 1
        b.read[id] = trigger.id
        if (s.invoker.atLimit()) run.status = 'budget'
        else if (run.calls >= run.limit) run.status = 'limit'
      })
      s.cursor = index + 1
      s.next = now() + delayMs
      if (saved.run.status !== 'active') release(s)
      else if (!nextTurn(saved, null, s.cursor, s.through)) s.waiting = 'empty'
    } catch (error) {
      if (!signal.aborted)
        await stop(
          s,
          error instanceof BudgetError ? 'budget' : error instanceof Notice ? 'stopped' : 'error',
          error instanceof BudgetError || error instanceof Notice
            ? error.message
            : (apiNotice(error, language) ??
                t(
                  '回复未完成，未读留言已保留。请检查连接和用量后再启动。',
                  'No reply was saved. Check the connection and usage before restarting.',
                )),
        ).catch(() => {})
    } finally {
      releaseLock?.()
      s.current = undefined
      s.currentMessage = undefined
      s.pending = false
    }
  }
  function tick(s) {
    if (s.pending || !live(s) || now() < s.next) return
    s.pending = true
    void dispatch(s)
  }
  function present(project, board, s, owner) {
    // Older boards may predate credential checks or a newly connected account.
    const hidden = []
    const identity = identities(board)
    for (const m of board.messages) {
      if (!privateMessage(m.text)) continue
      m.text = '••••••'
      hidden.push(m.id)
    }
    const { run } = board
    const active = !!s && live(s) && run?.token === s.token && run.status === 'active'
    if (run) {
      if (!active && run.status === 'active' && !inUse(run)) run.status = 'interrupted'
      const sum = totals(board)
      // Normalize floating-point display noise without rounding stored bills.
      board.totals = {
        ...sum,
        spent: displayMoney(sum.spent),
        reserved: displayMoney(sum.reserved),
      }
      run.spent = displayMoney(run.spent)
      run.reserved = displayMoney(run.reserved)
      delete board.previous
      delete run.awaiting
      delete run.earlier
      delete run.token
      delete run.pid
    }
    return {
      board,
      ...(hidden.length && { hidden: hidden.join(',') }),
      ...(identity.length && { identity: identity.join(',') }),
      active,
      mine: active && owner === s.owner,
      connectionStamp: connectionStamp(project, board.members),
      ...(active && {
        current: s.current,
        currentMessage: s.currentMessage,
        waiting: s.waiting,
        online: s.online,
      }),
    }
  }
  async function handle(body) {
    const t = translator(body?.language)
    let project,
      pending,
      stopped = false
    try {
      const { id, owner, revision, action, language } = body
      if (closed || !uuid(owner) || !['en', 'zh'].includes(language)) invalid()
      // Publish a cancellable intent before the first await. Page unload
      // can race project resolution, the price check or the durable write.
      if (action === 'start') {
        pending = { id, owner, at: now(), stoppedProjects: new Set() }
        starting.add(pending)
      }
      if (action === 'leave' || action === 'stop') {
        for (const request of starting)
          if (request.id === id && (action === 'stop' || request.owner === owner)) request.cancelled = true
        // A previously authenticated owner can always withdraw permission.
        // Reading back the board still requires a valid workspace.
        const ownedSession = [...approvals.values()].find((s) => s.id === id && s.owner === owner)
        if (ownedSession) {
          await stop(ownedSession, 'stopped')
          stopped = true
        }
        if (action === 'leave') return {}
      }
      project = await resolve(
        id,
        ['start', 'members', 'post', 'clear', 'pin', 'stop', 'delete'].includes(action),
      )
      if (action === 'stop') for (const request of starting) request.stoppedProjects.add(project)
      function stopping(s) {
        if (s && (!live(s) || changed(s)))
          return stop(s, 'stopped', live(s) ? changedReason(t) : expiredReason(t))
      }
      const ending = stopping(approvals.get(project))
      if (ending) await ending
      const session = approvals.get(project)
      function guard(board) {
        if (board.run?.token !== approvals.get(project)?.token && inUse(board.run))
          throw new Notice(
            t(
              '另一个本地服务正在运行此讨论，请先在原窗口停止。',
              'Another local service is running this discussion. Stop it there first.',
            ),
          )
      }
      const mine = !!session && session.owner === owner && session.id === id
      if (session && action === 'stop') await stop(session, 'stopped')
      if (['read', 'stop'].includes(action)) {
        if (mine && action === 'read' && live(session)) {
          renew(session)
          tick(session)
        }
        let board = await store.read(project)
        // A stop can begin during the read. Do not return active:false
        // alongside the previous active run and its provisional invoice.
        const current = approvals.get(project)
        const finishing = stopping(current)
        if (finishing || current !== session) {
          if (finishing) await finishing
          board = await store.read(project)
        }
        guard(board)
        const result = present(project, board, approvals.get(project), owner)
        // Credentials can change without a change to the board itself.
        if (
          action === 'read' &&
          body.knownRevision === board.revision &&
          body.knownHidden === result.hidden
        ) {
          delete result.board
          result.unchanged = true
        }
        return result
      }
      if (!integer(revision)) throw conflict()
      if (action === 'start') {
        const { calls, usd, once = false } = body
        if (
          !integer(calls) ||
          calls < 1 ||
          calls > 100 ||
          !money(usd) ||
          typeof once !== 'boolean' ||
          (once && calls !== 1)
        )
          throw new Notice(t('请检查调用次数和费用上限。', 'Check the call and spending limits.'))
        const prior = await store.read(project)
        guard(prior)
        if (prior.revision !== revision || approvals.has(project)) throw conflict()
        if (!prior.members.length) throw new Notice(t('请先添加成员。', 'Add at least one member.'))
        if (prior.messages.length >= 500) throw new Notice(full(t))
        if (once && !nextTurn(prior, null, 0))
          throw new Notice(t('暂无未读留言。', 'There are no unread messages.'))
        const identity = identities(prior)
        const reviewed = queuedRisks(prior, once, undefined, new Set(identity))
        // A proxy can be changed without editing any messages. Only ask for
        // fresh approval when the reviewed queue actually includes its ID.
        const identityInQueue = [...reviewed.values()].some((messages) =>
          [...messages.values()].some((risks) => risks.includes('identity')),
        )
        if (
          (reviewed.size && body.reviewedQueue !== true) ||
          (identityInQueue && body.identity !== identity.join(','))
        )
          throw new Notice(
            t('请重新检查待发送留言和接收成员。', 'Review pending messages and recipients again.'),
          )
        const stamp = connectionStamp(project, prior.members)
        if (
          (clients.connectionRevision || body.connectionStamp !== undefined) &&
          body.connectionStamp !== stamp
        )
          throw new Notice(changedReason(t))
        function blocked() {
          if (closed || pending.cancelled || pending.stoppedProjects.has(project))
            return t('讨论已取消。', 'Discussion cancelled.')
          if (now() - pending.at >= Math.min(heartbeatMs, lifetimeMs)) return expiredReason(t)
          if (stamp !== connectionStamp(project, prior.members)) return changedReason(t)
        }
        function checkStart() {
          const reason = blocked()
          if (reason) throw new Notice(reason)
        }
        checkStart()
        const invoker = createBoardInvoker({ members: prior.members, language, calls, usd, clients })
        const token = randomUUID()
        const board = await store.change(project, revision, (b) => {
          checkStart()
          // Bound local identifiers independently of the cumulative amounts.
          // Older unresolved charges remain unknown even after ticket expiry.
          const earlier = [...(b.run?.earlier ?? []), ...(b.run?.awaiting ?? [])].slice(-receiptLimit)
          b.previous = totals(b)
          b.run = {
            token,
            ...(earlier.length && { earlier }),
            pid: process.pid,
            status: 'active',
            limit: calls,
            calls: 0,
            spent: 0,
            reserved: 0,
            unknown: 0,
            ...(once && { once }),
            ...(usd !== undefined && { usd }),
          }
        })
        const s = {
          project,
          id,
          owner,
          token,
          controller: new AbortController(),
          language,
          invoker,
          members: prior.members,
          connectionStamp: stamp,
          reviewed,
          through: once ? prior.seq : Infinity,
          next: 0,
          until: pending.at + lifetimeMs,
          cursor: 0,
          sent: 0,
        }
        if (closed) throw conflict()
        owned.add(token)
        approvals.set(project, s)
        const reason = blocked()
        if (reason) {
          await stop(s, 'stopped', reason)
          throw new Notice(reason)
        }
        renew(s)
        tick(s)
        return present(project, board, s, owner)
      }
      function update(b) {
        guard(b)
        if (action === 'post' && body.requestId && b.messages.some((m) => m.requestId === body.requestId))
          throw conflict()
        if (approvals.has(project) && !['post', 'pin'].includes(action))
          throw new Notice(t('请先停止自动回复。', 'Stop automatic replies first.'))
        if (!approvals.has(project) && b.run?.status === 'active') b.run.status = 'interrupted'
        // Keep room for the answer being generated.
        if (action === 'post' && approvals.has(project) && b.messages.length >= 499) throw new Notice(full(t))
        if (action === 'post') noSecret(body.text, t)
        edit(b, body, t, project.startsWith('task:'))
      }
      let board
      try {
        board = await store.change(project, revision, update)
      } catch (error) {
        // A lost reply can be retried with its original revision. Return
        // the existing receipt only for the exact same post in this project.
        if (action !== 'post' || !uuid(body.requestId) || error.code !== 'conflict') throw error
        board = await store.read(project)
        guard(board)
        const message = board.messages.find((m) => m.requestId === body.requestId)
        if (message) {
          if (
            !validText(body.text) ||
            message.text !== body.text.trim() ||
            message.to !== body.to ||
            message.replyTo !== body.replyTo
          )
            throw conflict()
          return present(project, board, approvals.get(project), owner)
        }
        const ledger = session?.ledger
        if (
          !mine ||
          !ledger ||
          revision < ledger.from ||
          ledger.to !== board.revision ||
          revision >= board.revision
        )
          throw conflict()
        board = await store.change(project, board.revision, (b) => {
          if (
            !live(session) ||
            changed(session) ||
            b.run?.token !== session.token ||
            b.run.status !== 'active'
          )
            throw conflict()
          update(b)
        })
      }
      if (mine && action === 'post') tick(session)
      return present(project, board, approvals.get(project), owner)
    } catch (error) {
      if (!project && !closed) {
        const session = [...approvals.values()].find((s) => s.owner === body?.owner && s.id === body?.id)
        if (session) {
          await stop(session, 'stopped', movedReason(t)).catch(() => {})
          stopped = true
        }
      }
      const message =
        error instanceof Notice || error instanceof BudgetError
          ? error.message
          : error?.code === 'conflict'
            ? t('留言板有更新，请核对后重试。', 'Board changed. Review the latest messages and try again.')
            : !project
              ? movedReason(t)
              : t(
                  '留言板操作失败，请检查本地存储及输入。',
                  'Board request failed. Check local storage and input.',
                )
      return { error: message, ...(stopped && { active: false, stopped: true }) }
    } finally {
      if (pending) starting.delete(pending)
    }
  }
  return {
    handle,
    close() {
      closed = true
      for (const s of approvals.values()) release(s)
      tasks.clear()
    },
  }
}
