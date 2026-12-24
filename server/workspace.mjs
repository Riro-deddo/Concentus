import { createHash, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { validNotes } from '../shared/project-memory.mjs'
import { contextKey } from '../shared/context-plan.mjs'
import {
  WorkspaceFileError,
  applyChanges,
  openFolder,
  pickFolder,
  snapshotFiles,
  validateChanges,
} from './workspace-files.mjs'
import { expandEdits } from './workspace-edits.mjs'
import { createTimings } from './workspace-routing.mjs'
import { validModel } from '../shared/model-id.mjs'
import { prepareWorkspace, runModels, workspacePaths } from './workspace-team.mjs'
import { createTaskBudget, BudgetError } from './task-budget.mjs'
import { checkVerification, verificationSummary, verifyWorkspace } from './workspace-verify.mjs'
import { runTerminal } from './workspace-terminal.mjs'
import { cleanReviews, loadReview, requireReviewCheck, saveReview } from './workspace-reviews.mjs'

function fail(zh, en) {
  throw new WorkspaceFileError(zh, en)
}
function invalid() {
  fail('工作区请求无效。', 'Invalid workspace request.')
}
function expired() {
  fail('工作区已过期，请重新打开项目。', 'Workspace expired. Open the project again.')
}
function stale() {
  fail('这次修改已失效，请重新检查。', 'These changes are no longer current. Review again.')
}

// Use the validated canonical path and directory identity, not a user-supplied
// project label. Replacing a folder at the same path must not inherit its notes.
async function identity(root) {
  const stats = await lstat(root, { bigint: true })
  if (!stats.isDirectory() || stats.isSymbolicLink()) expired()
  const created = process.platform === 'linux' ? '' : stats.birthtimeNs
  return createHash('sha256').update([root, stats.ino, created].join('\0')).digest('hex')
}

// Only the server constructs a change set. A model cannot supply the original text,
// and confirmation accepts an opaque ticket, never a replacement patch from the browser.
async function proposal(root, selected, text, excluded = []) {
  let result
  try {
    result = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/i, '$1'))
  } catch {
    /* Invalid model output is never applied. */
  }
  if (
    !result ||
    typeof result.summary !== 'string' ||
    !result.summary.trim() ||
    result.summary.length > 12000 ||
    !Array.isArray(result.files) ||
    result.files.length > 32
  )
    fail(
      '模型没有返回完整的文件方案，未写入。请缩小任务后重试。',
      'The model did not return a complete file proposal. Nothing was written. Try a smaller task.',
    )

  result.files = expandEdits(result.files, selected)
  const canonical = (path) => path.normalize('NFC').toLowerCase()
  const omitted = new Set(excluded.map(canonical))
  if (result.files.some(({ path }) => omitted.has(canonical(path))))
    fail(
      '方案涉及已排除的文件，未写入。请重新检查文件分配。',
      'The proposal targets an excluded file. Review the file selection and try again.',
    )
  const originals = new Map(selected.map((f) => [f.path, f.content]))
  const current = await snapshotFiles(
    root,
    result.files.map((f) => f.path),
  )
  const changes = []
  for (const [i, { path, content: after }] of result.files.entries()) {
    const before = originals.get(path) ?? null
    if (before === null && (after === null || current[i].content !== null))
      fail(
        '方案涉及未选中的已有文件，未写入。请先选择要修改的文件。',
        'The proposal targets an unselected file. Select existing files before editing them.',
      )
    if (current[i].content !== before) stale()
    if (before !== after) changes.push({ path, before, after })
  }
  if (changes.length) validateChanges(changes)
  return { summary: result.summary.trim(), changes }
}

async function checkInputs(root, files) {
  const current = await snapshotFiles(
    root,
    files.map((f) => f.path),
  )
  if (current.some((f, i) => f.content !== files[i].content)) stale()
}

async function ask(clients, session, body, signal, emit, resources, timings) {
  const { mode, paths, prompt } = body
  if (
    !['read', 'review', 'auto'].includes(mode) ||
    (body.speed !== undefined && !['fast', 'balanced', 'deep'].includes(body.speed)) ||
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > 12000 ||
    !Array.isArray(paths)
  )
    invalid()
  if (mode !== 'read' && session.pending)
    fail('请先应用或放弃上次方案。', 'Apply or discard the pending proposal first.')
  const preview = body.action === 'preview'
  const planned = preview || body.action === 'develop-v2'
  if (planned ? !body.context : 'context' in body || 'limits' in body || 'stamp' in body) invalid()
  const snapshots = await snapshotFiles(session.root, workspacePaths(body))
  if (snapshots.some((f) => f.content === null)) stale()
  if (body.memory !== undefined) {
    const { projectKey, notes } = body.memory ?? {}
    if (
      (!planned && body.action !== 'develop') ||
      projectKey !== session.projectKey ||
      !validNotes(notes) ||
      !notes.trim() ||
      notes.length + prompt.length > 12000
    )
      fail(
        '请检查项目笔记和任务，总长度不能超过 12000 个字符。',
        'Check the project notes and task. Their combined length cannot exceed 12,000 characters.',
      )
  }
  if ((await identity(session.root)) !== session.projectKey) expired()
  const prepared = prepareWorkspace(body, snapshots, timings)
  const files = snapshots.filter((f) => prepared.context.paths.includes(f.path))
  const { language, limits, steps, speed, team, memory, context } = body
  const budget = createTaskBudget({ limits, steps, language, invoke: clients.invoke, quote: clients.quote })
  if (planned) {
    // Bind the preview to this session and the exact data used for execution.
    // Neither file contents nor memory belong in the preview response.
    const estimate = budget.preflight(prepared.calls)
    const stamp = createHash('sha256')
      .update(
        JSON.stringify([
          session.projectKey,
          body.id,
          language,
          prompt,
          mode,
          speed,
          steps,
          team,
          memory,
          context,
          limits,
          paths,
          snapshots,
          prepared.context,
          prepared.calls,
          estimate,
        ]),
      )
      .digest('hex')
    if (preview) return { context: prepared.context, budget: estimate, stamp }
    if (body.stamp !== stamp)
      fail(
        '文件或执行设置已变化，请重新检查分配后再执行。',
        'Files or settings changed. Review the updated plan and run again.',
      )
  }
  signal.throwIfAborted()
  async function invoke(step) {
    if (!planned) return clients.invoke(step)
    const publish = (snapshot) => {
      if (!signal.aborted) emit?.({ budget: snapshot })
    }
    try {
      return await budget.invoke(step, publish)
    } finally {
      // Failed calls may still be billed. Keep the last known cost visible.
      publish(budget.summary())
    }
  }
  const { text, usage, reports } = await runModels(
    { discover: () => clients.discover(), invoke },
    body,
    snapshots,
    signal,
    emit,
    resources,
    timings,
    prepared,
  )
  signal.throwIfAborted()
  if ((await identity(session.root)) !== session.projectKey) expired()
  const accounting = planned ? { budget: budget.summary() } : {}
  const plan =
    mode === 'read'
      ? { summary: text.trim(), changes: [] }
      : await proposal(session.root, files, text, context?.excluded)
  // Do not expose raw reviewer JSON as a second copy of every edited file.
  reports.at(-1).summary = plan.summary
  if (!plan.changes.length) return { ...plan, status: 'answered', usage, reports, ...accounting }
  // Dependencies can change while the reviewer merges code, even if they
  // aren't part of the final diff. Check them before presenting or applying it.
  const inputs = files.filter((f) => !plan.changes.some((change) => change.path === f.path))
  if (inputs.length) await checkInputs(session.root, inputs)
  signal.throwIfAborted()
  const token = randomUUID()
  const edit = { token, changes: plan.changes }
  // Destructive edits still require review when automatic writes are enabled.
  const auto = mode === 'auto' && plan.changes.every((change) => change.after !== null)
  if (auto) {
    if ((await identity(session.root)) !== session.projectKey) expired()
    await applyChanges(session.root, edit.changes, signal)
    session.undo = edit
  } else
    session.pending = {
      ...edit,
      inputs,
      summary: plan.summary,
      paths: prepared.context.paths,
      ...(planned && { context: { ...context, memberKeys: steps.map(contextKey) }, limits }),
      ...accounting,
      stats: {
        mode: 'review',
        speed: body.speed ?? 'balanced',
        files: files.length,
        models: body.steps.length,
      },
    }
  return { ...plan, token, usage, reports, ...accounting, status: auto ? 'applied' : 'pending' }
}

const lifetime = 2 * 60 * 60 * 1000
export function createWorkspace(clients, resources, dataDir) {
  // File contents stay out of browser storage, task history and logs.
  const sessions = new Map()
  const timings = createTimings()
  function prune() {
    const now = Date.now()
    for (const [id, item] of sessions) if (now - item.used >= lifetime) sessions.delete(id)
  }
  const cleanup = setInterval(prune, 60_000).unref()
  void cleanReviews(dataDir).catch(() => {})
  const archiveCleanup =
    dataDir && setInterval(() => void cleanReviews(dataDir).catch(() => {}), 3600000).unref()

  async function syncReviewCheck({ projectKey, pending }) {
    const { archiveTicket, verification } = pending
    if (!archiveTicket) return
    const saved = await loadReview(dataDir, projectKey, archiveTicket)
    if (saved.verification && (!verification || verification.attempt !== saved.verification.attempt))
      pending.verification = { status: 'interrupted' }
  }

  async function handle(body, signal, emit) {
    if (!body || !['en', 'zh'].includes(body.language)) invalid()
    const { action, token } = body
    signal.throwIfAborted()
    prune()
    if (action === 'pick') return { path: await pickFolder(signal) }
    if (action === 'open') {
      const folder = await openFolder(body.path)
      const projectKey = await identity(folder.root)
      signal.throwIfAborted()
      // Opening a separate window may also carry an id. Retire the previous
      // session only on an explicit switch, after the new folder was read.
      if (body.replace === true) {
        const previous = sessions.get(body.id)
        if (previous?.pending && previous.pending.token !== token) stale()
        sessions.delete(body.id)
      }
      if (sessions.size >= 8) {
        const available = [...sessions].filter(([, item]) => !item.pending)
        const oldest = available.find(([, item]) => !item.undo) ?? available[0]
        if (!oldest)
          fail(
            '已有 8 个工作区等待确认，请先应用或放弃其中一份修改。',
            'Eight workspaces have pending reviews. Apply or discard one proposal first.',
          )
        sessions.delete(oldest[0])
      }
      const id = randomUUID()
      sessions.set(id, { root: folder.root, projectKey, used: Date.now() })
      return { id, projectKey, ...folder, ...(dataDir && { canPark: true }) }
    }
    const session = sessions.get(body.id)
    // The warning timer must not itself renew the two-hour inactivity lease.
    if (action === 'review-time')
      return {
        remainingMs:
          session?.pending && session.pending.token === token
            ? Math.max(0, session.used + lifetime - Date.now())
            : 0,
      }
    if (!session) expired()
    session.used = Date.now()
    const { root } = session
    if (action !== 'discard' && (await identity(root)) !== session.projectKey) expired()
    if (action === 'verify') {
      const ticket = session.pending?.archiveTicket
      return verifyWorkspace(session, body, signal, identity, async (record) => {
        if (!ticket) return
        record.attempt = randomUUID()
        await requireReviewCheck(dataDir, session.projectKey, ticket, record.attempt)
      })
    }
    if (action === 'park') {
      if (!dataDir || !session.pending || session.pending.token !== token) stale()
      // Retrying the same save must not create another independently restorable copy.
      if (session.pending.archiveTicket) return { ticket: session.pending.archiveTicket }
      // A successful check only covers this particular in-memory review.
      const saved = { ...session.pending }
      if (saved.verification) saved.verification = { status: 'interrupted' }
      const ticket = await saveReview(dataDir, session.projectKey, saved)
      session.pending.archiveTicket = ticket
      return { ticket }
    }
    if (action === 'forget') {
      if (!dataDir) invalid()
      await loadReview(dataDir, session.projectKey, body.ticket, true)
      // The browser may be undoing a failed attempt to save the retrieval
      // key. Keep the original in-memory proposal usable in that case.
      if (session.pending?.archiveTicket === body.ticket && !session.pending.parked)
        delete session.pending.archiveTicket
      return { ok: true }
    }
    if (action === 'recover' || action === 'restore') {
      // An in-memory ticket is scoped to one tab. A saved review additionally
      // needs a separate local key and an explicit restore into the same project.
      if (action === 'recover' && (!session.pending || session.pending.token !== token)) stale()
      if (action === 'restore' && (!dataDir || session.pending)) stale()
      const folder = await openFolder(root)
      let proposal = session.pending
      if (action === 'restore') {
        try {
          proposal = await loadReview(dataDir, session.projectKey, body.ticket)
        } catch {
          fail('暂存方案已过期或无法读取。', 'The saved review expired or is unavailable.')
        }
        proposal.token = randomUUID()
        proposal.parked = true
        proposal.archiveTicket = body.ticket
      }
      validateChanges(proposal.changes)
      if (action === 'recover') await syncReviewCheck(session)
      if (action === 'recover' && proposal.verification?.status === 'passed') {
        // A changed extra test dependency invalidates the check, not the diff.
        await checkVerification(session, body, identity).catch(() => {})
      }
      let conflict = false
      try {
        await checkInputs(
          root,
          proposal.changes.map(({ path, before }) => ({ path, content: before })),
        )
        if (proposal.inputs.length) await checkInputs(root, proposal.inputs)
      } catch {
        conflict = true
      }
      signal.throwIfAborted()
      session.pending = proposal
      return {
        folder: { id: body.id, projectKey: session.projectKey, ...folder, canPark: !!dataDir },
        selected: proposal.paths,
        context: proposal.context,
        limits: proposal.limits,
        conflict,
        parked: !!proposal.parked,
        result: {
          status: 'pending',
          summary: proposal.summary,
          changes: proposal.changes,
          token: proposal.token,
          stats: proposal.stats,
          budget: proposal.budget,
          verification: verificationSummary(proposal),
          reports: [],
          durationMs: 0,
        },
      }
    }
    if (action === 'warm') {
      if (typeof body.model !== 'string' || !validModel.test(body.model)) invalid()
      return { ready: !!(await clients.warmOllama?.(body.model, signal)) }
    }
    if (action === 'list') return openFolder(root)
    if (action === 'read') {
      const [file] = await snapshotFiles(root, [body.path])
      if (file.content === null) stale()
      return file
    }
    if (['run', 'develop', 'develop-v2', 'preview'].includes(action)) {
      // Preserve the pre-0.20 single-Codex protocol for clients already open.
      if (action === 'run') {
        if ('steps' in body || 'provider' in body || 'team' in body) invalid()
        const { model = '' } = body
        body = { ...body, steps: [{ provider: 'codex', model }] }
      } else if ('model' in body || 'provider' in body) invalid()
      const limit = body.team ? 900_000 : 300_000
      return ask(
        clients,
        session,
        body,
        AbortSignal.any([signal, AbortSignal.timeout(limit)]),
        emit,
        resources,
        timings,
      )
    }
    if (action === 'terminal') return runTerminal(root, body, signal)
    if (action === 'apply' || action === 'discard') {
      if (!session.pending || session.pending.token !== token) stale()
      if (action === 'apply') {
        await syncReviewCheck(session)
        if (session.pending.inputs.length) await checkInputs(root, session.pending.inputs)
        await checkVerification(session, body, identity)
        if ((await identity(root)) !== session.projectKey) expired()
        signal.throwIfAborted()
        await applyChanges(root, session.pending.changes)
        session.undo = { token, changes: session.pending.changes }
      }
      session.pending = undefined
      return { ok: true }
    }
    if (action === 'undo') {
      if (!session.undo || session.undo.token !== token) stale()
      await applyChanges(
        root,
        session.undo.changes.map(({ path, before, after }) => ({ path, before: after, after: before })),
      )
      session.undo = undefined
      return { ok: true }
    }
    invalid()
  }

  function message(error, language) {
    if (error instanceof BudgetError) return error.message
    if (error instanceof WorkspaceFileError) return language === 'en' ? error.en : error.message
    if (error?.name === 'TimeoutError')
      return language === 'en' ? 'Workspace task timed out.' : '工作区任务已超时。'
    return language === 'en'
      ? 'Workspace action failed. Check the folder and permissions.'
      : '操作失败，请检查工作目录及权限。'
  }
  return {
    handle,
    message,
    hasPending() {
      prune()
      return [...sessions.values()].some((session) => session.pending)
    },
    close() {
      clearInterval(cleanup)
      clearInterval(archiveCleanup)
      sessions.clear()
    },
  }
}
