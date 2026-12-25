import { label } from './blind-review.mjs'
import { blindContext, discussionContext, excerpt } from './discussion-context.mjs'
import { translator } from './language.mjs'
import { notices } from './run-messages.mjs'

export const maxTeamBytes = 2 * 1024 * 1024
export const autoScope = ['独立完成原始任务。', 'Complete the original task independently.']

export function assignmentText(tasks) {
  return tasks.map((task, i) => i + 1 + '. ' + task).join('\n')
}

// Only allow historical text and the metadata required to put it back in its
// original position. There is no field for a model, prompt, ticket or usage.
function fields(value, keys) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => keys.includes(k))
  )
}

function verifyLive(data, count, last, { callBudget: budget, independent, auto }, require) {
  const quiet = data.quiet ?? []
  require(data.quiet === undefined || (budget && Array.isArray(data.quiet)))
  require(data.reviewOnly === undefined || data.reviewOnly === true)
  const slots = new Map()
  const messages = data.rows.slice(1).sort((a, b) => a.sequence - b.sequence)
  for (const [i, row] of messages.entries()) {
    require(row.sequence === i + 1)
    require(
      fields(
        row,
        row.index <= count
          ? ['index', 'output', 'shortened', 'sequence']
          : ['index', 'output', 'shortened', 'sequence', 'seenThrough', 'replyTo'],
      ),
    )
    if (budget) require(!/<concentus-(?:agree|pass)\s*\/?>/i.test(row.output))
    slots.set(row.index, row)
  }
  // A quiet turn has consumed a response slot, but cannot prove a claim of
  // consensus. Never reconstruct a vote or a hidden control from local data.
  for (const item of quiet) {
    require(fields(item, ['index', 'seenThrough', 'duplicateOf', 'legacyDuplicate']))
    require(Number.isInteger(item.index) && item.index >= 1 && item.index < last && !slots.has(item.index))
    if (item.index <= count) {
      require(item.seenThrough === 0)
      if (independent) require(item.duplicateOf === undefined && item.legacyDuplicate === undefined)
    }
    if (item.legacyDuplicate !== undefined)
      require(
        item.legacyDuplicate === true &&
          item.duplicateOf === undefined &&
          item.index <= count &&
          messages.length > 1,
      )
    if (item.duplicateOf !== undefined) {
      require(
        Number.isInteger(item.duplicateOf) && item.duplicateOf > 0 && item.duplicateOf <= messages.length,
      )
      const original = messages[item.duplicateOf - 1]
      // A duplicate opening must refer to an existing contribution by someone else.
      if (item.index <= count) require(((original.index - 1) % count) + 1 !== item.index)
    }
    slots.set(item.index, item)
  }
  // Older live discussions intentionally interleaved drafts and responses.
  // Independent runs must never restore such a transcript as a blind start.
  const drafts = messages.filter((row) => row.index <= count).length
  if (independent) require(messages.slice(0, drafts).every((row) => row.index <= count))
  let replies = 0
  let remainingOpenings = count
  for (const [index, row] of slots) {
    if (index <= count) {
      remainingOpenings--
      continue
    }
    const prior = slots.get(index - count)
    require(prior && Number.isInteger(row.seenThrough))
    if (independent) {
      replies++
      const opening = slots.get(((index - 1) % count) + 1)
      require(drafts >= 2 && opening?.sequence && row.seenThrough >= drafts)
      if (auto) {
        // Auto runs at most one check per participant, in transcript order.
        require(index <= count * 2 && replies <= 3)
        require(row.sequence ? row.sequence === row.seenThrough + 1 : row.seenThrough === messages.length)
      }
    }
    require(row.seenThrough >= Math.max(1, prior.sequence ?? prior.seenThrough))
    require(row.seenThrough <= messages.length && (!row.sequence || row.seenThrough < row.sequence))
    if (row.replyTo !== undefined) {
      const id = ((index - 1) % count) + 1
      require(Number.isInteger(row.replyTo) && row.replyTo > 0 && row.replyTo <= count && row.replyTo !== id)
      // Every recorded target must have actually published a visible message
      // since this speaker's last read. A quiet turn isn't a valid target.
      let visible = false
      for (let turn = row.replyTo; turn < last; turn += count) {
        const sequence = slots.get(turn)?.sequence
        if (sequence > (prior.seenThrough ?? 0) && sequence <= row.seenThrough) visible = true
      }
      require(visible)
    }
  }
  if (independent && replies) require(!remainingOpenings)
  if (auto) require(quiet.filter((row) => row.index > count).length <= 1)
  require(!data.reviewOnly || (!remainingOpenings && messages.length))
  require(!budget || slots.size + remainingOpenings + 2 <= budget)
}

// Count the encoded packet row by row so the UI never needs to allocate
// another complete copy of a long discussion just to check the wire limit.
function fits(data) {
  const encoder = new TextEncoder()
  const size = (value) => encoder.encode(JSON.stringify(value)).length
  let bytes = size({ ...data, rows: [] }) + data.rows.length - 1
  for (const row of data.rows) {
    if (row.output.length > maxTeamBytes || (bytes += size(row)) > maxTeamBytes) return false
  }
  return true
}

function compact(data, { team, steps, language }) {
  const t = translator(language)
  const { cap, criteria } = team.blind
    ? blindContext(data.rows[0].output, steps.length, t)
    : discussionContext(data.tasks, team, t)
  const rows = data.rows.map((row) => {
    const output = row.index === 0 ? (criteria ?? row.output) : excerpt(row.output, cap, t)
    return output === row.output ? row : { ...row, output, shortened: true }
  })
  return { ...data, rows }
}

export function validateTeamCheckpoint(data, spec) {
  return readCheckpoint(data, spec, false)
}

function readCheckpoint(data, spec, local, onOversize) {
  if (data === undefined) return
  const { team, steps, language } = spec
  function require(ok) {
    if (!ok)
      throw Error(
        translator(language)(
          '协作存档无效或过大，请从历史记录查看原任务。',
          'Invalid or oversized team checkpoint. View the original task in History.',
        ),
      )
  }
  require(spec.mode === 'parallel' && team && !spec.tokenLimit && !spec.resume)
  const count = steps.length
  const last = count * ((team.rounds ?? 0) + 1) + 1
  require(
    fields(
      data,
      team.blind
        ? ['rows']
        : team.live
          ? ['rows', 'tasks', 'fallback', 'quiet', 'reviewOnly']
          : ['rows', 'tasks', 'fallback'],
    ),
  )
  require(Array.isArray(data.rows) && data.rows.length > 0 && data.rows.length <= last)
  require(data.rows[0]?.index === 0 && fields(data.rows[0], ['index', 'output', 'shortened']))

  // The only assignments accepted are exactly the ones shown in the saved
  // opening. Rebuild every provider request locally from its original slot.
  if (!team.blind) {
    require(data.fallback === undefined || data.fallback === true)
    require(Array.isArray(data.tasks) && data.tasks.length === count)
    for (const text of data.tasks) require(typeof text === 'string' && text.trim() && text.length <= 1000)
    require(assignmentText(data.tasks) === data.rows[0].output)
    if (team.auto)
      require(
        !data.fallback && autoScope.includes(data.tasks[0]) && data.tasks.every((s) => s === data.tasks[0]),
      )
  }
  const labels = team.blind && new Set(steps.map((_, i) => label(i)))
  let previous = -1
  for (const [position, row] of data.rows.entries()) {
    require(Number.isInteger(row?.index) && row.index > previous && row.index < last)
    require(typeof row.output === 'string' && row.output.trim())
    require(row.shortened === undefined || (row.shortened === true && (team.blind || row.index > 0)))
    previous = row.index
    if (team.live) continue
    // A saved reply must have the same complete input round. Partial drafts
    // remain independent, but any dependent round must wait for their retries.
    if (row.index > count) require(position > Math.floor((row.index - 1) / count) * count)
    if (labels && row.index > 0 && row.index <= count) {
      require(fields(row, ['index', 'output', 'shortened', 'alias']) && labels.delete(row.alias))
    } else require(fields(row, ['index', 'output', 'shortened']))
  }
  if (team.live) verifyLive(data, count, last, team, require)
  if (!fits(data)) {
    require(local)
    const reduced = compact(data, spec)
    if (!fits(reduced)) {
      onOversize?.()
      return
    }
    return validateTeamCheckpoint(reduced, spec)
  }
  return data
}

export function teamCheckpoint(run, onOversize) {
  try {
    const { team, results, steps } = run
    if (!team || !Array.isArray(results) || !Array.isArray(steps) || steps.length < 2) return
    const count = steps.length
    const last = count * ((team.rounds ?? 0) + 1) + 1
    const plan = results[0]
    if (results.length !== last + 1 || plan?.status !== 'done' || results.at(-1)?.status === 'done') return
    const data = { rows: [{ index: 0, output: plan.output }] }
    if (!team.blind) {
      // Earlier releases displayed a numbered list without a structured copy.
      // Only a list with unambiguous one-line entries can use this fallback.
      data.tasks = plan.tasks ?? plan.output.split('\n').map((line) => line.replace(/^\d+\. /, ''))
      if ((team.rounds ? notices.fallbackAngles : notices.fallbackTasks).includes(plan.note))
        data.fallback = true
    }
    let complete = true
    // When a discussion has moved on after a failed draft, retrying that draft
    // would insert unseen evidence behind replies to a different snapshot.
    const advanced =
      team.independent &&
      team.live &&
      results
        .slice(count + 1, last)
        .some((r) => r?.status === 'done' || (r?.attempted && r.status === 'skipped'))
    for (let index = 1; index < last; index++) {
      if (!team.live && !complete && (index - 1) % count === 0) break
      const row = results[index]
      const opening = index <= count
      if (
        team.callBudget &&
        row?.attempted &&
        (row.status === 'skipped' || (advanced && opening && row.status === 'error'))
      ) {
        data.quiet ??= []
        data.quiet.push({
          index,
          seenThrough: opening ? 0 : row.seenThrough,
          ...(row.duplicateOf !== undefined && { duplicateOf: row.duplicateOf }),
        })
      } else if (row?.status === 'done') {
        data.rows.push({
          index,
          output: row.output,
          ...(team.blind && opening && { alias: row.alias }),
          ...(team.live && { sequence: row.sequence }),
          ...(team.live && !opening && { seenThrough: row.seenThrough, replyTo: row.replyTo }),
        })
      } else if (!team.live || row?.status !== 'skipped' || opening) complete = false
    }
    // Older runs saved only a translated duplicate notice. If just one
    // message was published it is the only possible source. Never guess
    // which proposal a model repeated when several messages are present.
    if (team.live && data.rows.length > 1 && data.quiet) {
      for (const item of data.quiet) {
        if (item.index > count || item.duplicateOf !== undefined) continue
        if (!notices.duplicate.includes(results[item.index].note)) continue
        if (data.rows.length === 2) item.duplicateOf = 1
        else item.legacyDuplicate = true
      }
    }
    // If every proposal was silent there is no discussion to restore. Let
    // the user retry the opening proposals instead of repeating a no-op.
    if (team.live && data.rows.length === 1 && data.quiet?.length === count) delete data.quiet
    if (team.live && complete && data.rows.length > 1) data.reviewOnly = true
    return readCheckpoint(data, run, true, onOversize)
  } catch {
    return undefined
  }
}

export function teamRemaining({ team, steps, limits }, checkpoint) {
  const last = steps.length * (1 + (team.rounds ?? 0)) + 1
  const occupied = new Set([...checkpoint.rows, ...(checkpoint.quiet ?? [])].map((row) => row.index))
  const remaining = []
  // The client preview may have a tighter per-run cap than the saved policy.
  // Account for carried turns once, reserving every opening and the reviewer.
  const local = team.auto && !occupied.has(0) ? 1 : 0
  const cap = team.live && limits?.calls !== undefined ? local + occupied.size + limits.calls : Infinity
  let replies = Math.min(team.callBudget ?? Infinity, cap) - steps.length - 2
  for (const index of occupied) if (index > steps.length) replies--
  if (!checkpoint.reviewOnly) {
    const end = team.auto ? steps.length * 2 + 1 : last
    for (let i = 1; i < end && (i <= steps.length || replies > 0); i++) {
      if (!occupied.has(i)) remaining.push(i)
    }
  }
  return [...remaining, last]
}
