// A checkpoint contains durable work only. Never persist partial streaming text,
// reply forms, handoff prompts, or a server ticket. An interrupted call may
// have already been billed; only an explicit confirmation starts another one.
export function taskSnapshot(run) {
  const { resume, resumeTeam, interrupted: previous, ...base } = run
  const results = run.results.map((row) => {
    if (!['done', 'error', 'skipped', 'stopped'].includes(row.status))
      return {
        status: 'stopped',
        attempted: row.attempted ?? row.status !== 'waiting',
        ...(row.elapsedMs !== undefined && { elapsedMs: row.elapsedMs }),
        ...(row.inputTokens !== undefined && { inputTokens: row.inputTokens }),
        ...(row.outputTokens !== undefined && { outputTokens: row.outputTokens }),
        ...(row.reportedUsd !== undefined && { reportedUsd: row.reportedUsd }),
        ...(row.estimatedUsd !== undefined && { estimatedUsd: row.estimatedUsd }),
      }
    const { webPrompt, ticket, delta, ...saved } = row
    return saved
  })
  // A conditional review is not a resumable batch. Retain both records,
  // including errors, but never reserve a checkpoint or retry a billed call.
  const reviewed =
    run.automatic && run.mode === 'single' && results.length === 2 && results[0].status === 'done'
  const interrupted =
    run.team || run.tokenLimit
      ? !results.some((row) => row.status === 'done' && row.final)
      : !reviewed && results.some((row) => row.status !== 'done')
  return {
    ...base,
    results,
    ...(interrupted && { interrupted: true, hiddenFromRecent: true }),
  }
}

// Independent comparisons can submit a smaller batch. Keep the original row
// order for display and map the smaller response stream back to those rows.
// Prior answers never leave the device in this mode.
export function comparisonPlan(run) {
  if (run.mode !== 'parallel' || run.team || run.steps.length !== run.results.length) return
  const remaining = []
  const carried = run.results.map((row, index) => {
    if (row.status === 'done' && typeof row.output === 'string' && row.output.trim())
      return { status: 'done', carried: true, output: row.output }
    remaining.push(index)
    return undefined
  })
  if (!remaining.length) return
  return { remaining, carried }
}

export function comparisonRequest(spec, remaining) {
  if (spec.team || spec.mode !== 'parallel' || !remaining.length) throw Error('Invalid comparison')
  return {
    mode: remaining.length === 1 ? 'single' : 'parallel',
    prompt: spec.prompt,
    ...(spec.sharedMaterial && { sharedMaterial: spec.sharedMaterial }),
    steps: remaining.map((i) => spec.steps[i]),
    demo: spec.demo,
    language: spec.language,
    ...(spec.limits && { limits: spec.limits }),
  }
}

// Re-check the visible source after acquiring its lock. Another tab may have
// finished, deleted or advanced the task while the confirmation was open.
export function unchangedSource(saved, source) {
  const found = saved.find((item) => item.id === source.id)
  return !!found && !found.resumedBy && JSON.stringify(found) === JSON.stringify(source)
}

// A continuation owns its own results. Keep the rest of the chain connected
// when deleting a middle record. Only a deleted tip can reopen a prior step.
function successor(history, id) {
  const next = history.find((run) => run.id === id)?.resumedBy
  if (next && next !== id && history.some((run) => run.id === next)) return next
}

export function reopensCheckpoint(history, id) {
  return !successor(history, id) && history.some((run) => run.interrupted && run.resumedBy === id)
}

export function removeTask(history, id) {
  const next = successor(history, id)
  return history
    .filter((run) => run.id !== id)
    .map((run) => {
      if (run.resumedBy !== id) return run
      const { resumedBy, ...previous } = run
      return next && next !== run.id ? { ...previous, resumedBy: next } : previous
    })
}

const isPending = (r) => r.interrupted && !r.resumedBy
const maxPending = 20
export function overflowsCheckpoints(previous, next) {
  const count = next.filter(isPending).length
  return count > maxPending && count > previous.filter(isPending).length
}

// Keep unresolved tips outside the ordinary history count. Retain the new
// result and every open checkpoint or fail before replacing storage.
export function retainedHistory(runs) {
  let finished = 0
  const kept = runs.filter((r) => isPending(r) || ++finished <= 20)
  if (kept.filter(isPending).length > maxPending) throw Error('Checkpoint capacity reached')
  // The compatibility mirror has a smaller quota. Never use its character
  // limit to decide whether an IndexedDB commit can keep a completed answer.
  return kept
}

// Restoring a backup must not replace a newer continuation or silently
// evict a task. Run this again inside the same transaction as the write.
export function mergeArchive(current, incoming) {
  const map = new Map(current.map((r) => [r.id, r]))
  for (const row of incoming) {
    const previous = map.get(row.id)
    if (previous && JSON.stringify(row) !== JSON.stringify(previous)) throw Error('History conflict')
    if (!previous) map.set(row.id, row)
  }
  if (map.size > 40) throw Error('History capacity reached')
  for (const row of map.values()) {
    const visited = new Set()
    for (let node = row; node?.resumedBy; node = map.get(node.resumedBy)) {
      if (!map.has(node.resumedBy)) throw Error('Missing continuation')
      if (visited.has(node.id)) throw Error('Continuation cycle')
      visited.add(node.id)
    }
  }
  const merged = Array.from(map.values()).sort((a, b) => b.time - a.time)
  if (retainedHistory(merged).length !== merged.length) throw Error('History capacity reached')
  return merged
}

export function recordTask(history, task, sourceId) {
  const entries = history.filter((item) => item.id !== task.id)
  // Each continuation already contains the carried results. Follow the
  // newest checkpoint even when the continuation itself is interrupted.
  if (sourceId) {
    const index = entries.findIndex((item) => item.id === sourceId)
    if (index >= 0 && entries[index].resumedBy !== task.id)
      entries[index] = { ...entries[index], resumedBy: task.id }
  }
  return [task, ...entries]
}
