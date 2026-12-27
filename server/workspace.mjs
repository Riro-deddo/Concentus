import { createHash, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join, relative, sep, isAbsolute } from 'node:path'
import { validNotes } from '../shared/project-memory.mjs'
import { contextKey } from '../shared/context-plan.mjs'
import { scanPrivacy, sensitiveText } from '../shared/privacy-review.mjs'
import {
  WorkspaceFileError,
  exportKind,
  openFolder,
  pickFolder,
  reverseChange,
  snapshotFiles,
  validateChanges,
} from './workspace-files.mjs'
import { pruneSnapshots, snapshotAction, writeWithSnapshot } from './workspace-snapshots.mjs'
import { expandEdits } from './workspace-edits.mjs'
import { createTimings } from './workspace-routing.mjs'
import { validModel } from '../shared/model-id.mjs'
import { prepareWorkspace, runModels, workspacePaths } from './workspace-team.mjs'
import { createTaskBudget, BudgetError } from './task-budget.mjs'
import { createApiDispatch } from './api-dispatch.mjs'
import { reportUsage } from './usage.mjs'
import cloud from '../shared/cloud.json' with { type: 'json' }
import { checkVerification, verificationSummary, verifyWorkspace } from './workspace-verify.mjs'
import { runTerminal } from './workspace-terminal.mjs'
import { suggestFiles } from './workspace-suggestions.mjs'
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

function privateText() {
  fail(
    '任务、笔记、文件或回复中发现疑似凭据。已停止，请移除敏感内容或排除相关文件。',
    'Possible credential in a task, note, file or reply. Stopped. Remove the sensitive content or exclude the file.',
  )
}

// A decoded JSON escape or a search-and-replace can create a credential
// that never appeared verbatim in the provider response. Check the actual
// edited text before displaying a proposal, saving it or applying it.
function checkReview(review, privacyRisk = sensitiveText) {
  const unsafe = (text) => typeof text === 'string' && privacyRisk(text)
  if (
    unsafe(review.summary) ||
    review.changes.some(({ path, before, after }) => unsafe(path) || unsafe(before) || unsafe(after)) ||
    review.inputs?.some(({ path, content }) => unsafe(path) || unsafe(content))
  )
    privateText()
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

// Keep scalar totals with a failed final review. A failed provider call can
// still have usage, while reusing a stored report never incurs a new call.
function reviewTotals(prior, current, readings, durationMs, failure) {
  const budget = { ...current }
  if (prior) {
    for (const key of [
      'calls',
      'unpricedCalls',
      'reportedCalls',
      'estimatedCalls',
      'reportedUsd',
      'estimatedUsd',
      'reservedUsd',
    ]) {
      if (prior.budget[key] !== undefined) budget[key] = (current[key] ?? 0) + prior.budget[key]
    }
    if (current.exposureUsd !== undefined || prior.budget.exposureUsd !== undefined)
      budget.exposureUsd =
        (current.exposureUsd ?? current.reservedUsd) + (prior.budget.exposureUsd ?? prior.budget.reservedUsd)
  }
  let knownTokens = prior?.knownTokens ?? 0
  let unknownUsage = prior?.unknownUsage ?? 0
  for (const { inputTokens, outputTokens } of readings) {
    const sum = knownTokens + inputTokens + outputTokens
    if (Number.isSafeInteger(sum)) knownTokens = sum
    else unknownUsage++
  }
  return {
    budget,
    knownTokens,
    unknownUsage,
    durationMs: (prior?.durationMs ?? 0) + durationMs,
    failed: (prior?.failed ?? 0) + Number(failure),
  }
}

async function ask(clients, session, body, signal, emit, resources, timings, commit, withProject) {
  const started = performance.now()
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
  // Each task owns only the files in its approved plan. Capture them as one
  // read across our commits, then release the project while models run.
  const snapshots = await withProject(signal, () => snapshotFiles(session.root, workspacePaths(body)))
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
  const { privacyRisk = sensitiveText } = clients
  if (
    privacyRisk(prompt) ||
    (memory && privacyRisk(memory.notes)) ||
    files.some((file) => privacyRisk(file.content) || privacyRisk(file.path))
  )
    privateText()
  const exports = files.flatMap(({ path, content }) => {
    const kind = exportKind(path, content)
    return kind ? [{ path, kind }] : []
  })
  if (!preview && exports.length) {
    const allowed = body.approvedExports
    if (
      !planned ||
      !Array.isArray(allowed) ||
      allowed.length !== exports.length ||
      !exports.every(({ path }) => allowed.includes(path))
    )
      fail(
        '导出文件可能包含历史内容，请逐个确认文件和接收模型后再执行。',
        'Exports can contain earlier conversations. Approve each file and its recipients before running.',
      )
  }
  // Legacy requests have no approval stamp. Do not let an old window
  // silently send project files using a newly configured network route.
  if (!planned && clients.apiSettings) {
    for (const { provider } of steps) {
      if (!Object.hasOwn(cloud, provider)) continue
      const settings = clients.apiSettings(provider)?.settings
      if (settings?.enabled || settings?.maxCalls || settings?.maxOutput)
        fail(
          '此 API 已启用高级设置。请刷新工作区并重新确认文件分配。',
          'This API uses advanced settings. Refresh the workspace and approve the file selection again.',
        )
    }
  }
  const retry = body.retryReview !== undefined
  if (retry && (body.action !== 'develop-v2' || typeof body.retryReview !== 'string')) invalid()
  const retained = session.retryReview
  const used = retry ? { ...retained?.used } : {}
  const apiDispatch = createApiDispatch(clients, {
    language,
    steps,
    used,
    onReserve: (provider, total) => {
      used[provider] = total
    },
  })
  const finalCall = [prepared.calls.at(-1)]
  if (!retry) apiDispatch.preflight(prepared.calls)
  const budget = createTaskBudget({
    limits,
    steps,
    language,
    invoke: clients.invoke,
    quote: clients.quote,
    connectionRevision: clients.connectionRevision,
    apiDispatch,
  })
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
          exports,
          prepared.context,
          prepared.calls,
          estimate,
          budget.fingerprint(),
          clients.privacyRevision?.(),
        ]),
      )
      .digest('hex')
    // A retry is a separately approved round with exactly one reviewer call.
    // Keep the original API counters and require identical files, credentials,
    // context allocation, task, model ordering, modes, limits and price quotes.
    const canRetry = retained && retained.stamp === stamp && retained.expires > Date.now()
    if (retry && (!canRetry || body.retryReview !== retained.token))
      fail('终审记录已失效，请重新核对任务。', 'Review retry expired. Check the task again.')
    if (retry) apiDispatch.preflight(finalCall)
    if (preview) {
      let retryReview, retryUnavailable
      if (canRetry) {
        try {
          apiDispatch.preflight(finalCall, retained.used)
          retryReview = {
            token: retained.token,
            completed: retained.payload.reports.length,
            budget: budget.preflight(finalCall),
            expiresAt: retained.expires,
          }
        } catch (error) {
          if (!(error instanceof BudgetError)) throw error
          retryUnavailable = error.message
        }
      }
      // Never include snippets, matches or excluded files in the preview.
      const fileRisks = files.flatMap(({ path, content }) => {
        const risks = [...new Set([...scanPrivacy(path), ...scanPrivacy(content)])]
        if (clients.privacyIdentity?.(path) || clients.privacyIdentity?.(content)) risks.push('identity')
        return risks.length ? [{ path, risks }] : []
      })
      return {
        context: prepared.context,
        budget: estimate,
        stamp,
        ...(retryReview && { retryReview }),
        ...(retryUnavailable && { retryUnavailable }),
        ...(fileRisks.length && { fileRisks }),
        ...(exports.length && { exports }),
      }
    }
    if (body.stamp !== stamp)
      fail(
        '文件或执行设置已变化，请重新检查分配后再执行。',
        'Files or settings changed. Review the updated plan and run again.',
      )
  }
  signal.throwIfAborted()
  // Consume a retry only when its single call is actually admitted. A failed
  // client scan or local budget refusal must not discard reusable work.
  if (!retry) session.retryReview = undefined
  const readings = []
  const cumulative = (failed) =>
    reviewTotals(
      retry ? retained.cumulative : undefined,
      budget.summary(),
      readings,
      Math.round(performance.now() - started),
      failed,
    )
  let checkpoint
  async function invoke(step) {
    if (privacyRisk(step.prompt)) privateText()
    if (!planned && !Object.hasOwn(cloud, step.provider)) {
      const text = await clients.invoke(step)
      if (privacyRisk(text)) privateText()
      return text
    }
    const publish = (snapshot) => {
      if (planned && !signal.aborted) emit?.({ budget: snapshot })
    }
    try {
      if (retry && (session.retryReview !== retained || retained.expires <= Date.now()))
        fail('终审记录已失效，请重新核对任务。', 'Review retry expired. Check the task again.')
      const reading = {}
      const text = await budget.invoke(
        {
          ...step,
          onUsage(counts) {
            reportUsage((next) => Object.assign(reading, next), counts?.inputTokens, counts?.outputTokens)
            step.onUsage?.(counts)
          },
        },
        (snapshot) => {
          // Synchronous after admission and before the provider is invoked.
          if (retry) session.retryReview = undefined
          readings.push(reading)
          publish(snapshot)
        },
      )
      if (privacyRisk(text)) privateText()
      return text
    } finally {
      // Failed calls may still be billed. Keep the last known cost visible.
      publish(budget.summary())
    }
  }
  function rememberFailure(error) {
    if (
      checkpoint &&
      (!retry || readings.length) &&
      !signal.aborted &&
      !(error instanceof BudgetError) &&
      !privacyRisk(JSON.stringify(checkpoint))
    ) {
      session.retryReview = {
        payload: checkpoint,
        cumulative: cumulative(true),
        stamp: body.stamp,
        token: randomUUID(),
        used,
        expires: Date.now() + 10 * 60_000,
      }
    }
    throw error
  }
  const { text, usage, reports } = await runModels(
    { discover: () => clients.discover(), invoke, privacyRisk },
    body,
    snapshots,
    signal,
    emit,
    resources,
    timings,
    prepared,
    {
      retained: retry ? retained.payload : undefined,
      beforeReview: (data) => {
        if (planned && speed === 'deep') checkpoint = data
      },
    },
  ).catch(rememberFailure)
  signal.throwIfAborted()
  if ((await identity(session.root)) !== session.projectKey) expired()
  const accounting = planned
    ? { budget: budget.summary(), ...(retry && { cumulative: cumulative(false) }) }
    : {}
  const scope = planned
    ? { paths, context: { ...context, memberKeys: steps.map(contextKey) }, limits }
    : { paths: prepared.context.paths }
  const stats = {
    mode: mode === 'read' ? 'read' : 'review',
    speed: body.speed ?? 'balanced',
    files: files.length,
    models: steps.length,
  }
  function activity() {
    return { stats, usage, reports, durationMs: Math.round(performance.now() - started), ...accounting }
  }
  const plan =
    mode === 'read'
      ? { summary: text.trim(), changes: [] }
      : await proposal(session.root, files, text, context?.excluded).catch(rememberFailure)
  checkReview(plan, privacyRisk)
  // Do not expose raw reviewer JSON as a second copy of every edited file.
  reports.at(-1).summary = plan.summary
  if (!plan.changes.length) return { ...plan, status: 'answered', ...activity() }
  // Dependencies can change while the reviewer merges code, even if they
  // aren't part of the final diff. Check them before presenting or applying it.
  const inputs = files.filter((f) => !plan.changes.some((change) => change.path === f.path))
  if (inputs.length) await checkInputs(session.root, inputs)
  signal.throwIfAborted()
  const token = randomUUID()
  const edit = { token, changes: plan.changes }
  // Destructive edits still require review when automatic writes are enabled.
  const auto =
    mode === 'auto' &&
    plan.changes.every(({ before, after }) => after !== null && (!before?.trim() || !!after.trim()))
  let completed
  if (auto) {
    if ((await identity(session.root)) !== session.projectKey) expired()
    await withProject(signal, () =>
      commit(edit.changes, 'auto', signal, () => checkInputs(session.root, inputs)),
    )
    completed = activity()
    session.undo = { ...edit, ...scope, stats, summary: plan.summary, activity: completed }
  } else {
    completed = activity()
    session.pending = {
      ...edit,
      inputs,
      summary: plan.summary,
      ...scope,
      activity: completed,
      ...accounting,
      stats,
    }
  }
  return { ...plan, token, ...completed, status: auto ? 'applied' : 'pending' }
}

const lifetime = 2 * 60 * 60 * 1000

// Parent and child workspaces can target the same file even when their
// project keys differ. Order mutations across overlapping canonical roots.
// Unrelated roots, model calls and checks on private copies stay concurrent.
function projectQueue() {
  const actions = new Set()
  const inside = (parent, child) => {
    const path = relative(parent, child)
    return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
  }
  return async (root, signal, operation) => {
    const previous = [...actions].filter((a) => inside(a.root, root) || inside(root, a.root))
    const slot = { root, ...Promise.withResolvers() }
    actions.add(slot)
    try {
      await Promise.all(previous.map((a) => a.promise))
      signal.throwIfAborted()
      return await operation()
    } finally {
      actions.delete(slot)
      slot.resolve()
    }
  }
}

export function createWorkspace(clients, resources, dataDir, { canPark = !!dataDir } = {}) {
  // File contents stay out of browser storage, task history and logs.
  const sessions = new Map()
  const occupied = new Set()
  const access = projectQueue()
  const listFolder = (path, signal) => openFolder(path, undefined, signal, clients.privacyRisk)
  const timings = createTimings()
  function prune() {
    const now = Date.now()
    for (const [id, item] of sessions) {
      if (occupied.has(item)) continue
      if (now - item.used >= lifetime) sessions.delete(id)
      if (item.retryReview?.expires <= now) item.retryReview = undefined
    }
  }
  const cleanup = setInterval(prune, 60_000).unref()
  function pruneArchives() {
    if (canPark) void cleanReviews(dataDir).catch(() => {})
    void pruneSnapshots(dataDir).catch(() => {})
  }
  pruneArchives()
  const archiveCleanup = dataDir && setInterval(pruneArchives, 3600000).unref()
  const features = {
    smartFiles: true,
    ...(dataDir && { collaborationBoard: true }),
    ...(dataDir && { canSnapshot: true }),
    ...(canPark && { canPark: true }),
    receipts: true,
  }

  async function syncReviewCheck({ projectKey, pending }) {
    const { archiveTicket, verification } = pending
    if (!archiveTicket) return
    const saved = await loadReview(dataDir, projectKey, archiveTicket)
    if (saved.verification && (!verification || verification.attempt !== saved.verification.attempt))
      pending.verification = { ...saved.verification, status: 'interrupted' }
  }

  async function execute(body, signal, emit) {
    if (!body || !['en', 'zh'].includes(body.language)) invalid()
    const { action, token } = body
    signal.throwIfAborted()
    prune()
    if (action === 'pick') return { path: await pickFolder(signal) }
    if (action === 'open') {
      const folder = await listFolder(body.path, signal)
      const projectKey = await identity(folder.root)
      signal.throwIfAborted()
      if (body.requireProject !== undefined && body.requireProject !== projectKey) {
        // Return only a mismatch. Keep the current session and its undo stack.
        if (body.checkIdentity === true) return { differentProject: true }
        fail('目录已变化，请先处理未保存的项目记忆。', 'Folder changed. Resolve unsaved project notes first.')
      }
      // Opening a separate window may also carry an id. Retire the previous
      // session only on an explicit switch, after the new folder was read.
      if (body.replace === true) {
        const previous = sessions.get(body.id)
        if (previous?.pending && previous.pending.token !== token) stale()
        if (body.keepIfSame === true && previous && !previous.pending && previous.projectKey === projectKey) {
          previous.used = Date.now()
          return { id: body.id, projectKey, ...folder, ...features }
        }
        sessions.delete(body.id)
      }
      if (sessions.size >= 8) {
        const available = [...sessions].filter(([, item]) => !item.pending && !occupied.has(item))
        const oldest = available.find(([, item]) => !item.undo) ?? available[0]
        if (!oldest)
          fail(
            '已有 8 个工作区正在执行或等待确认，请先完成其中一项。',
            'Eight workspaces are running or awaiting review. Finish one first.',
          )
        sessions.delete(oldest[0])
      }
      const id = randomUUID()
      sessions.set(id, { root: folder.root, projectKey, used: Date.now() })
      return { id, projectKey, ...folder, ...features }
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
    if (action === 'close') {
      if (session.pending) stale()
      sessions.delete(body.id)
      return { ok: true }
    }
    const withProject = (signal, operation) => access(root, signal, operation)
    const commit = async (changes, kind, writeSignal = signal, validate) => {
      // Check before creating a snapshot, so a queued stale task cannot
      // produce a restore point for changes it never made.
      if ((await identity(root)) !== session.projectKey) expired()
      await checkInputs(
        root,
        changes.map(({ path, before }) => ({ path, content: before })),
      )
      await validate?.()
      return writeWithSnapshot(dataDir, session, changes, kind, writeSignal, async () => {
        if ((await identity(root)) !== session.projectKey) expired()
        await validate?.()
      })
    }
    if (['snapshots', 'snapshot-diff', 'snapshot-restore', 'snapshot-delete'].includes(action)) {
      if (!dataDir) invalid()
      return snapshotAction(dataDir, session, body, commit)
    }
    if (action === 'verify') {
      if (!session.pending || session.pending.token !== token) stale()
      await syncReviewCheck(session)
      const ticket = session.pending?.archiveTicket
      return verifyWorkspace(session, body, signal, identity, async (record) => {
        if (!ticket) return
        record.attempt = randomUUID()
        await withProject(signal, () =>
          requireReviewCheck(dataDir, session.projectKey, ticket, record.attempt, record.plan),
        )
      })
    }
    if (action === 'park') {
      if (!canPark || !dataDir || !session.pending || session.pending.token !== token) stale()
      checkReview(session.pending, clients.privacyRisk)
      // Retrying the same save must not create another independently restorable copy.
      if (session.pending.archiveTicket) return { ticket: session.pending.archiveTicket }
      // A successful check only covers this particular in-memory review.
      const { activity, ...saved } = session.pending
      // Keep only the counters. Per-model responses never enter the archive.
      if (activity) saved.activity = { durationMs: activity.durationMs, usage: activity.usage }
      if (saved.verification) saved.verification = { status: 'interrupted', plan: saved.verification.plan }
      const ticket = await saveReview(dataDir, session.projectKey, saved)
      session.pending.archiveTicket = ticket
      return { ticket }
    }
    if (action === 'forget') {
      if (!dataDir || !canPark) invalid()
      await loadReview(dataDir, session.projectKey, body.ticket, true)
      // The browser may be undoing a failed attempt to save the retrieval
      // key. Keep the original in-memory proposal usable in that case.
      if (session.pending?.archiveTicket === body.ticket && !session.pending.parked)
        delete session.pending.archiveTicket
      return { ok: true }
    }
    if (action === 'recover' || action === 'restore') {
      if (action === 'recover' && body.receiptId) {
        const receipt = session.receipts?.get(body.receiptId)
        if (receipt?.status === 'running') return { operation: 'running' }
        if (receipt?.status === 'failed') fail(receipt.error, receipt.error)
        if (!receipt || session.lastReceipt !== body.receiptId) stale()
        if (receipt?.status === 'confirmed') {
          if (receipt.action === 'snapshot-delete' && session.pending)
            return execute(
              { action, id: body.id, token: session.pending.token, language: body.language },
              signal,
            )
          if (['undo', 'discard', 'snapshot-restore', 'snapshot-delete'].includes(receipt.action)) {
            const folder = await listFolder(root, signal)
            return {
              operation: receipt.action,
              folder: { id: body.id, projectKey: session.projectKey, ...folder, ...features },
              stats: receipt.stats,
              count: receipt.count,
            }
          }
          if (receipt.result.status === 'answered' && !session.pending) {
            const folder = await listFolder(root, signal)
            return {
              folder: { id: body.id, projectKey: session.projectKey, ...folder, ...features },
              selected: [],
              conflict: false,
              result: receipt.result,
            }
          }
          if (receipt.token === session.pending?.token && session.pending) {
            const review = await execute(
              { action, id: body.id, token: receipt.token, language: body.language },
              signal,
            )
            if (receipt.action === 'park') review.savedTicket = receipt.result.ticket
            return review
          }
          if (receipt.token === session.undo?.token && session.undo) {
            const folder = await listFolder(root, signal)
            const edit = session.undo
            return {
              folder: { id: body.id, projectKey: session.projectKey, ...folder, ...features },
              selected: edit.context ? edit.paths.filter((path) => folder.files.includes(path)) : [],
              context: edit.context,
              limits: edit.limits,
              conflict: false,
              result: {
                status: 'applied',
                token: edit.token,
                changes: edit.changes,
                stats: edit.stats,
                summary: edit.summary,
                budget: edit.budget,
                cumulative: edit.cumulative,
                durationMs: null,
                reports: [],
                ...edit.activity,
              },
            }
          }
        }
        stale()
      }
      // An in-memory ticket is scoped to one tab. A saved review additionally
      // needs a separate local key and an explicit restore into the same project.
      if (action === 'recover' && (!session.pending || session.pending.token !== token)) stale()
      if (action === 'restore' && (!canPark || !dataDir || session.pending)) stale()
      const folder = await listFolder(root, signal)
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
      checkReview(proposal, clients.privacyRisk)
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
        folder: { id: body.id, projectKey: session.projectKey, ...folder, ...features },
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
          cumulative: proposal.cumulative,
          verification: verificationSummary(proposal),
          verificationPlan: proposal.verification?.plan,
          reports: [],
          durationMs: null,
          ...proposal.activity,
        },
      }
    }
    if (action === 'warm') {
      if (typeof body.model !== 'string' || !validModel.test(body.model)) invalid()
      return { ready: !!(await clients.warmOllama?.(body.model, signal)) }
    }
    if (action === 'list') return listFolder(root, signal)
    if (action === 'suggest') {
      const suggestions = await suggestFiles(root, body, signal, clients.privacyRisk)
      signal.throwIfAborted()
      if ((await identity(root)) !== session.projectKey) expired()
      return suggestions
    }
    if (action === 'read') {
      const [file] = await snapshotFiles(root, [body.path])
      if (file.content === null) stale()
      const { privacyRisk = sensitiveText } = clients
      if (privacyRisk(file.path) || privacyRisk(file.content)) privateText()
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
        commit,
        withProject,
      )
    }
    if (action === 'terminal') return runTerminal(root, body, signal)
    if (action === 'apply' || action === 'discard') {
      if (!session.pending || session.pending.token !== token) stale()
      if (action === 'apply') {
        checkReview(session.pending, clients.privacyRisk)
        await syncReviewCheck(session)
        if (session.pending.inputs.length) await checkInputs(root, session.pending.inputs)
        await checkVerification(session, body, identity)
        if ((await identity(root)) !== session.projectKey) expired()
        signal.throwIfAborted()
        const changes = await commit(session.pending.changes, 'apply', signal, async () => {
          if (session.pending.inputs.length) await checkInputs(root, session.pending.inputs)
          await checkVerification(session, body, identity)
        })
        const { stats, summary, context, limits, paths, activity, budget, cumulative } = session.pending
        session.undo = {
          token,
          changes,
          stats,
          summary,
          context,
          limits,
          paths,
          activity,
          budget,
          cumulative,
        }
      }
      session.pending = undefined
      return { ok: true }
    }
    if (action === 'undo') {
      if (!session.undo || session.undo.token !== token) stale()
      await commit(session.undo.changes.map(reverseChange), 'undo')
      session.undo = undefined
      return { ok: true }
    }
    invalid()
  }

  // Remember completed requests by a client-generated, session-scoped ID.
  // Losing the final frame must never cause a second paid call or disk write.
  // Receipts are short-lived and in memory only. Even after the result has
  // been evicted, a repeated ID cannot execute again within this session.
  async function tracked(body, signal, run) {
    const { requestId, action, id } = body ?? {}
    if (requestId === undefined && action !== 'receipt') return run()
    signal.throwIfAborted()
    if (
      typeof requestId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(requestId) ||
      !['zh', 'en'].includes(body.language)
    )
      invalid()
    prune()
    const session = sessions.get(id)
    if (!session) expired()
    const receipts = (session.receipts ??= new Map())
    if (action === 'receipt') {
      if ((await identity(session.root)) !== session.projectKey) expired()
      return receipts.get(requestId) ?? { status: 'unknown' }
    }
    if (
      ![
        'develop-v2',
        'apply',
        'undo',
        'discard',
        'snapshot-restore',
        'snapshot-delete',
        'park',
        'restore',
      ].includes(action)
    )
      invalid()
    const seen = (session.seen ??= new Set())
    if (seen.has(requestId)) stale()
    seen.add(requestId)
    if (receipts.size >= 4) receipts.delete(receipts.keys().next().value)
    receipts.set(requestId, { status: 'running' })
    const stats =
      action === 'undo' ? session.undo?.stats : action === 'discard' ? session.pending?.stats : undefined
    try {
      const result = await run()
      session.lastReceipt = requestId
      receipts.set(requestId, {
        status: 'confirmed',
        action,
        stats,
        count: action === 'snapshot-restore' ? body.paths.length : undefined,
        result,
        token: result.token ?? result.result?.token ?? body.token,
      })
      return result
    } catch (error) {
      receipts.set(requestId, { status: 'failed', error: message(error, body.language) })
      throw error
    }
  }
  async function handle(body, signal, emit) {
    signal.throwIfAborted()
    prune()
    const { action, id, replace } = body ?? {}
    const session = sessions.get(id)
    const run = () => execute(body, signal, emit)
    if (
      !session ||
      action === 'pick' ||
      (action === 'open' && replace !== true) ||
      ['receipt', 'review-time', 'warm', 'preview'].includes(action)
    )
      return tracked(body, signal, run)
    // A session owns one retry token, review and undo stack. Never queue
    // duplicate clicks to run later against a different state.
    if (occupied.has(session)) {
      if (action === 'recover' && session.receipts?.get(body.receiptId)?.status === 'running')
        return { operation: 'running' }
      const error = new WorkspaceFileError(
        '此工作区有操作正在进行，请在其他任务中运行或稍后再试。',
        'This workspace is busy. Open a separate task or try again later.',
      )
      error.status = 409
      throw error
    }
    occupied.add(session)
    try {
      // Register a receipt before waiting for earlier project writes, so
      // disconnects can still be reconciled without resubmitting a task.
      const privateCopy = ['run', 'develop', 'develop-v2', 'verify'].includes(action)
      return await tracked(body, signal, privateCopy ? run : () => access(session.root, signal, run))
    } finally {
      session.used = Date.now()
      occupied.delete(session)
    }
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
    async boardProject(id, touch = false) {
      prune()
      const session = sessions.get(id)
      if (!dataDir || !session || (await identity(session.root)) !== session.projectKey) expired()
      const dir = join(dataDir, 'project-boards')
      const within = (a, b) => {
        const rel = relative(a, b)
        return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
      }
      if (within(dir, session.root) || within(session.root, dir)) expired()
      if (touch && !session.pending) session.used = Date.now()
      return session.projectKey
    },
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
