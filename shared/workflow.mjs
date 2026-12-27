import { checkAnswer, checkInstructions, checkMessage } from './answer-checks.mjs'
import { joinedRelay, validateResume } from './relay-checkpoint.mjs'
import { assignmentText, autoScope, validateTeamCheckpoint } from './team-checkpoint.mjs'
import { blindReview, validateBlind } from './blind-review.mjs'
import { answerPreview, reviewInstructions, reviewResult, verifiedTrace } from './review-trace.mjs'
import { discussionContext, excerpt, maxContext, reference } from './discussion-context.mjs'
import { notices } from './run-messages.mjs'
import { translator } from './language.mjs'
import { originalTask } from './relay.mjs'
import { validateBudget } from './budget.mjs'
import { livePolicy, publicStream, replyPolicy } from './live-policy.mjs'
import {
  critique,
  finalCheck,
  focusDrafts,
  hasConcern,
  independentPrompt,
  noNewPoints,
  publicationRules,
} from './deliberation.mjs'

// Keep the same orchestration for automatic calls and tasks including a web handoff.
// Only caller-selected model indices are routable. Model output is always data.
function fallbackAssignments(rounds, t) {
  if (!rounds)
    return [
      t('针对原始任务起草一份可直接使用的方案或正文。', 'Draft a plan or text the user can use immediately.'),
      t(
        '独立检查关键约束、事实和风险，给出具体修正建议。',
        'Independently check the key constraints, facts and risks. Suggest specific fixes.',
      ),
      t(
        '提供一条不同的可行路线，说明适用条件和取舍。',
        'Describe a viable alternative, when it works and its trade-offs.',
      ),
      t(
        '设计边界用例和验收方法，找出容易遗漏的情形。',
        'Design edge cases and acceptance checks to catch potential omissions.',
      ),
      t(
        '从目标用户角度审阅可读性和实用性，给出示例。',
        'Assess readability and usefulness for the intended audience. Give examples.',
      ),
      t(
        '梳理实施顺序、依赖条件和可简化的环节。',
        'Identify the order of work, dependencies and opportunities to simplify.',
      ),
    ]

  return [
    t(
      '从最直接满足目标的角度出发，优先考虑易用性。',
      'Find the most direct way to reach the goal, prioritizing ease of use.',
    ),
    t(
      '挑战最容易被忽略的前提，提出一种替代方案。',
      'Challenge an overlooked assumption and propose an alternative.',
    ),
    t('设想一个资源有限的场景，考虑成本与可行性。', 'Consider cost and feasibility with limited resources.'),
    t(
      '从边界情形和失败风险出发，考虑怎样验证结果。',
      'Consider edge cases and failure risks, then suggest how to verify the result.',
    ),
    t(
      '从初次接触这个问题的人出发，给出具体示例。',
      'Give a concrete example from the perspective of a newcomer.',
    ),
    t(
      '寻找一种与常见做法不同的创意，说明适用条件。',
      'Suggest an unconventional idea and explain when it would work.',
    ),
  ]
}

export function readPlan(text, count) {
  if (text.length > Math.max(16_000, count * 1200)) return
  let body = text.trim()
  if (body.startsWith('```') && body.endsWith('```'))
    body = body
      .slice(3, -3)
      .trim()
      .replace(/^json\b/i, '')
  let plan
  try {
    plan = JSON.parse(body)
  } catch {
    return
  }
  if (!Array.isArray(plan?.tasks) || plan.tasks.length !== count) return
  const tasks = []
  for (const item of plan.tasks) {
    const { id, task } = item ?? {}
    if (!Number.isInteger(id) || id < 1 || id > count || tasks[id - 1]) return
    if (typeof task !== 'string' || !task.trim() || task.length > 1000) return
    tasks[id - 1] = task.trim()
  }
  return tasks
}

export function validateRounds(rounds = 0) {
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > 3) throw Error('讨论轮数应为 0 至 3 的整数。')
  return rounds
}

// Divide a single context budget among all messages. Local results retain each original reply.
function contribution(answer, cap, t, sequence) {
  if (!answer) return { missing: true }
  answer.finish({ output: answer.text, ...(sequence && { sequence }) })
  return { report: excerpt(answer.text, cap, t), shortened: answer.shortened || answer.text.length > cap }
}

async function discuss(
  { prompt, sharedMaterial, team, language, resumeTeam, steps, materialEnds },
  proposals,
  cap,
  request,
  skip,
) {
  const t = translator(language)
  const count = proposals.length
  const exchanges = []
  const history = team.independent ? [...proposals] : []
  const lastSaved = resumeTeam?.rows.at(-1)?.index ?? 0
  let previous = proposals
  for (let round = 1; round <= team.rounds; round++) {
    const start = round * count + 1
    const speakers = previous.filter((r) => !r.missing)
    if (speakers.length < 2) {
      skip(start, (team.rounds + 1) * count, t(...notices.roundSkipped))
      break
    }
    // All peers see the same snapshot. Reverse direction each round so each speaker can answer their critic.
    const context = JSON.stringify({ proposals, exchanges })
    const direction = round % 2 ? 1 : -1
    const focus = team.independent && focusDrafts(speakers, { prompt, sharedMaterial, steps, materialEnds })
    const replies = await Promise.all(
      previous.map(async (speaker, i) => {
        const { id, missing } = speaker
        const index = start + i
        if (missing) {
          skip(index, index, t(...notices.noPrevious))
          return { id, missing: true }
        }
        const target = (speakers.indexOf(speaker) + direction + speakers.length) % speakers.length
        const replyTo = speakers[target].id
        const answer = await request({
          index,
          stepIndex: i,
          replyTo,
          prompt: [
            originalTask(prompt, t),
            t(
              `你是 #${id}，现在进行第 ${round} 轮讨论，共 ${team.rounds} 轮。记录中的 id 是发言者编号。`,
              `You are #${id} in round ${round} of ${team.rounds}. Each id identifies the speaker.`,
            ),
            speakers.length > 2
              ? t(
                  `本轮请优先回应 #${replyTo}，也可结合其他人的建议。`,
                  `Focus on #${replyTo} this round. You may also draw on other suggestions.`,
                )
              : t('请直接回应对方。', 'Respond directly to the other participant.'),
            t(
              '用「回应 #编号」开头，准确指出对方上一轮的具体观点，优先回答对方提出的质疑。给出反例、补充依据或把不同提议结合起来，明确你会怎样修改原方案。',
              'Begin with “Reply to #number”. Identify a specific point from the previous round and address any objections first. Offer a counterexample, additional evidence or a synthesis of ideas. Explain how you would revise the proposal.',
            ),
            t(
              '只写你本人的简短发言。不要重复整份提案，不代替他人发言，不捏造缺失的内容或分歧。',
              'Keep your own contribution brief. Do not repeat the entire proposal, speak for others or invent missing details or disagreements.',
            ),
            ...(team.independent
              ? [
                  critique(t, replyTo === (focus.target ?? speakers[0].id)),
                  t(
                    '确实没有新增内容时只写「暂无补充」。',
                    'If there is nothing new, write only “Nothing to add”.',
                  ),
                ]
              : []),
            reference(t) + '\n' + context,
          ].join('\n\n'),
        })
        return { id, ...contribution(answer, cap, t) }
      }),
    )
    exchanges.push({ round, replies })
    // An older checkpoint may already have a later reply. Replay it even
    // when today's duplicate checks would otherwise end this round early.
    if (
      team.independent &&
      round < team.rounds &&
      lastSaved < start + count &&
      noNewPoints(history, replies)
    ) {
      const stop = t(...notices.noChanges)
      exchanges.at(-1).stop = stop
      skip(start + count, (team.rounds + 1) * count, stop)
      break
    }
    if (team.independent && round < team.rounds) history.push(...replies)
    previous = replies
  }
  return exchanges
}

// Prefer someone who has had fewer responses, then a direct question. A cyclic tie-break
// spreads the attention evenly when several proposals arrive together.
function freshPeer(speaker, speakers) {
  const distance = (peer) => (peer.id - speaker.id + speakers.length) % speakers.length
  const priority = (a, b) =>
    a.addressed - b.addressed ||
    Number(b.last.replyTo === speaker.id) - Number(a.last.replyTo === speaker.id) ||
    distance(a) - distance(b)
  let first
  for (const peer of speakers) {
    if (peer !== speaker && peer.last?.sequence > speaker.seen && (!first || priority(peer, first) < 0))
      first = peer
  }
  return first
}

async function liveDiscussion(
  { prompt, sharedMaterial, steps, team, language, resumeTeam, replyLimits, materialEnds },
  tasks,
  cap,
  propose,
  request,
  skip,
  partialPlan,
  emit,
) {
  const t = translator(language)
  const messages = []
  const speakers = tasks.map((task, i) => ({ id: i + 1, task, turns: 0, seen: 0, addressed: 0 }))
  const policy = team.callBudget && livePolicy(team, speakers.length, prompt, language)
  const pending = new Set()
  const row = (speaker, turn) => turn * speakers.length + speaker.id
  let proposalsLeft = speakers.length
  let shortened = false
  let stoppedBecause = team.independent && resumeTeam?.reviewOnly ? t(...notices.reviewRestored) : ''
  // Deduct before queueing: several speakers can share a connection while
  // another draft is still pending. Never borrow from the final review.
  const left = new Map()
  for (const [provider, route] of replyLimits?.routes ?? []) left.set(provider, route.capacity)
  let limited = false
  function reserveReply(speaker) {
    const provider = steps[speaker.id - 1].provider
    const remaining = left.get(provider) ?? Infinity
    if (!remaining || replyLimits?.allow?.(provider) === false) {
      limited = true
      return false
    }
    left.set(provider, remaining - 1)
    policy?.reserve()
    return true
  }

  // Rebuild the public transcript by completion order, independent of
  // dispatch order. Silence costs a turn but carries no model text or vote.
  if (resumeTeam) {
    const position = (row) => row.sequence ?? row.seenThrough + 0.5
    const turns = [...resumeTeam.rows.slice(1), ...(resumeTeam.quiet ?? [])].sort(
      (a, b) => position(a) - position(b) || a.index - b.index,
    )
    for (const saved of turns) {
      const { index, output, sequence, duplicateOf, replyTo, seenThrough = 0 } = saved
      const repeated = duplicateOf || saved.legacyDuplicate
      const opening = index <= speakers.length
      const speaker = speakers[(index - 1) % speakers.length]
      speaker.turns++
      speaker.seen = seenThrough
      if (opening) {
        // A repeated proposal used a call and may still respond. No vote is restored.
        speaker.proposed = !!(sequence || repeated)
        proposalsLeft--
      } else policy?.reserve()
      if (replyTo) speakers[replyTo - 1].addressed++
      const base = {
        index,
        carried: true,
        ...(policy && { attempted: true }),
        ...(opening ? { assignment: resumeTeam.tasks[index - 1] } : { seenThrough }),
        ...(replyTo && { replyTo }),
      }
      if (!sequence) {
        emit({
          ...base,
          status: 'skipped',
          note: t(...(repeated ? notices.duplicate : notices.priorTurn)),
          ...(duplicateOf && { duplicateOf }),
        })
        continue
      }
      if (!saved.shortened) policy?.restore(output, sequence)
      const message = {
        id: speaker.id,
        sequence,
        ...(opening ? { task: speaker.task } : { ...(replyTo && { replyTo }), seenThrough }),
        report: excerpt(output, cap, t),
        shortened: saved.shortened || output.length > cap,
      }
      shortened ||= message.shortened
      speaker.last = message
      messages[sequence - 1] = message
      emit({ ...base, status: 'done', sequence, output, ...(saved.shortened && { compacted: true }) })
    }
    for (const speaker of speakers) {
      if (speaker.turns && !speaker.proposed && !speaker.last) speaker.failed = true
    }
  }

  async function speak(speaker, challenge) {
    const { id } = speaker
    const index = row(speaker, speaker.turns++)
    const opening = index <= speakers.length
    let peer
    let complete
    // Capture a snapshot only when the scheduler actually grants a slot. A queued
    // participant must not spend a call on a stale prompt prepared minutes earlier.
    function prepare() {
      peer = challenge ?? freshPeer(speaker, speakers)
      if (peer) peer.addressed++
      speaker.seen = messages.length
      complete =
        !partialPlan &&
        !shortened &&
        speakers.every((s) => s.proposed && !s.failed) &&
        !(team.independent && messages.some((m) => hasConcern(m.report)))
      return {
        ...(peer && { replyTo: peer.id }),
        seenThrough: speaker.seen,
        prompt: [
          originalTask(prompt, t),
          t(`你是 #${id}。`, `You are #${id}. `) +
            (peer
              ? t(
                  `请回应 #${peer.id} 的第 ${peer.last.sequence} 条发言。`,
                  `Respond to message ${peer.last.sequence} from #${peer.id}. `,
                )
              : t('请核对最新的整体方案。', 'Review the latest plan as a whole. ')) +
            t(
              '记录按完成顺序排列，sequence 是发言序号，id 是发言人编号，replyTo 是回应对象。',
              'Messages are ordered by completion time. The sequence field is the message number, id identifies the speaker and replyTo identifies the recipient.',
            ),
          ...(policy ? [replyPolicy(t)] : []),
          ...(team.independent ? [critique(t, !!challenge)] : []),
          ...(peer
            ? [
                t(
                  `发言时用「回应 #${peer.id}」开头，具体回答对方的问题或质疑，给出补充依据、反例或改进建议，说明你愿意怎样调整方案。`,
                  `If you have a new point, begin with “Reply to #${peer.id}”. Address their question or objection with evidence, a counterexample or a specific improvement. Explain what you would change.`,
                ),
              ]
            : []),
          t(
            '只写你本人的简短发言。有人可能还在撰写，不能代替他人发言，不要虚构共识或分歧。',
            'Write a short contribution of your own. Others may still be writing. Do not speak for them or invent agreement or disagreement.',
          ),
          reference(t) + '\n' + JSON.stringify({ messages }),
        ].join('\n\n'),
      }
    }
    function publish(answer) {
      const sequence = messages.length + 1
      const kind = policy?.filter(
        speaker,
        answer,
        complete && speaker.seen === messages.length,
        sequence,
        opening,
      )
      if (opening) {
        speaker.proposed = kind !== 'silent'
        if (!speaker.proposed) speaker.failed = true
      }
      if (kind && kind !== 'publish') return
      speaker.last = {
        id,
        sequence,
        ...(opening
          ? { task: speaker.task }
          : { ...(peer && { replyTo: peer.id }), seenThrough: speaker.seen }),
        ...contribution(answer, cap, t, sequence),
      }
      shortened ||= speaker.last.shortened
      messages.push(speaker.last)
    }
    const answer = opening
      ? await propose(id - 1, publish)
      : await request({ index, stepIndex: id - 1, prepare }, undefined, publish)
    if (!answer) speaker.failed = true
    if (opening) proposalsLeft--
  }

  // The first reviewer should be someone other than the author whose
  // position needs attention. Choose them before spending even one optional
  // slot. Auto serializes this check so a pass cannot trigger a batch of calls.
  function directedCheck() {
    const drafts = messages.filter((m) => m.seenThrough === undefined)
    if (drafts.length < 2) {
      stoppedBecause = t(...notices.noPeers)
      return
    }
    const attempts = speakers.reduce((n, s) => n + s.turns - 1, 0)
    // With identical complete drafts, let one peer challenge the shared
    // conclusion before polling the whole group. Never collapse the drafts
    // themselves or assume that matching answers constitute agreement.
    const probeOnly =
      !team.auto &&
      policy &&
      !partialPlan &&
      !shortened &&
      !steps.some((s) => s.material) &&
      drafts.length === speakers.length &&
      messages.length === drafts.length &&
      !speakers.some((s) => s.failed) &&
      !hasConcern(drafts[0].report) &&
      !/[?？]/u.test(drafts[0].report) &&
      drafts.every((d) => d.report === drafts[0].report)
    let target
    if (!attempts) {
      const focus = focusDrafts(drafts, { prompt, sharedMaterial, steps, materialEnds })
      if (team.auto && drafts.length === speakers.length && focus.matchingCitations) {
        stoppedBecause = t(...notices.matchingCitations)
        return
      }
      target = focus.target ?? drafts[0].id
    } else {
      if (!team.auto) {
        // A real vote still needs explicit confirmation from everyone else.
        // A silent or duplicate check has already consumed its slot, even
        // on resume, and there is no new message for the others to address.
        if (probeOnly && !policy.hasVotes) stoppedBecause = t(...notices.noChanges)
        return
      }
      const latest = messages.at(-1)
      // Replayed quiet turns still consume a slot and must never be polled again.
      if (speakers.some((s) => s.failed && s.turns > 1)) {
        stoppedBecause = t(...notices.checkFailed)
        return
      }
      if (messages.length < drafts.length + attempts || !hasConcern(latest.report)) {
        stoppedBecause = t(...notices.noNewConcern)
        return
      }
      if (attempts >= Math.min(drafts.length, 3)) {
        stoppedBecause = t(...notices.checksUsed)
        return
      }
      target = latest.id
    }
    const peer = speakers[target - 1]
    const speaker = speakers.find(
      (s) => s !== peer && s.proposed && !s.failed && s.turns === 1 && peer.last.sequence > s.seen,
    )
    return speaker && { speaker, peer, probeOnly }
  }

  // A single wake-up per batch avoids attaching another Promise.race listener
  // to every slow participant after each fast response.
  await new Promise((resolve, reject) => {
    let scheduled = false
    let stopped = false
    function fail(error) {
      stopped = true
      reject(error)
    }
    function launch(speaker, challenge) {
      pending.add(speaker)
      speak(speaker, challenge).then(() => {
        pending.delete(speaker)
        if (scheduled || stopped) return
        scheduled = true
        queueMicrotask(dispatch)
      }, fail)
    }
    function dispatch() {
      scheduled = false
      if (stopped) return
      try {
        if (
          team.independent &&
          (proposalsLeft || (pending.size && (team.auto || speakers.every((s) => s.turns === 1))))
        )
          return
        if (!policy?.unanimous && !resumeTeam?.reviewOnly) {
          if (team.independent && policy?.remaining !== 0) {
            const check = directedCheck()
            if (check && reserveReply(check.speaker)) {
              launch(check.speaker, check.peer)
              if (check.probeOnly) return
            }
          }
          if (team.auto || stoppedBecause) {
            if (!pending.size) resolve()
            return
          }
          for (const speaker of speakers) {
            if (policy?.remaining === 0) break
            if (pending.has(speaker) || speaker.failed || speaker.turns > team.rounds) continue
            // Keep the last response available until all proposals have settled.
            if (policy && proposalsLeft && (speaker.turns === team.rounds || messages.length < 2)) continue
            // At most one of the messages since this speaker's last read can be their own.
            const first = messages[speaker.seen]
            const fresh = first && (first.id !== speaker.id || first.sequence < messages.length)
            if (!fresh && !policy?.needsConfirmation(speaker, messages.length)) continue
            if (reserveReply(speaker)) launch(speaker)
          }
        }
        if (!pending.size) resolve()
      } catch (error) {
        fail(error)
      }
    }
    for (const speaker of speakers) if (!speaker.turns) launch(speaker)
    if (!pending.size) dispatch()
  })
  const limitNotice = limited ? t(...notices.reviewReserved) : ''
  const summary =
    policy?.summary(
      speakers.every((s) => s.turns > team.rounds),
      messages.length > 0,
      !!resumeTeam,
      limitNotice || stoppedBecause,
    ) || limitNotice
  for (const speaker of speakers) {
    const reason = speaker.failed ? t(...notices.noContribution) : summary || t(...notices.nothingNew)
    for (let j = speaker.turns; j <= team.rounds; j++) {
      const index = row(speaker, j)
      skip(index, index, reason)
    }
  }
  const missing = speakers.filter((s) => !s.proposed).map((s) => s.id)
  const interrupted = speakers.filter((s) => s.proposed && s.failed).map((s) => s.id)
  const drafts = messages.filter((m) => m.seenThrough === undefined)
  const quotationNote =
    team.auto &&
    drafts.length === speakers.length &&
    speakers.every((s) => s.turns === 1) &&
    focusDrafts(drafts, { prompt, sharedMaterial, steps, materialEnds }).differentQuotes
      ? t(...notices.differentQuotes)
      : ''
  const note = [
    summary,
    quotationNote,
    missing.length
      ? t(
          '未收到第 ' + missing.join('、') + ' 位参与者的提案。',
          'No proposal from #' + missing.join(', #') + '.',
        )
      : '',
    interrupted.length ? t(...notices.interrupted) : '',
    team.independent && messages.some((m) => hasConcern(m.report)) ? t(...notices.concernsRaised) : '',
    shortened ? t(...notices.shortMessages) : '',
  ]
    .filter(Boolean)
    .join(t('', ' '))
  const material = messages.length
    ? {
        messages,
        ...(quotationNote && { check: quotationNote }),
        missing,
        interrupted,
        ...(summary && { unanimous: !!policy?.unanimous, stop: summary }),
      }
    : null
  return { material, note }
}

async function collaborate(
  { prompt, sharedMaterial, steps, team, language, demo, resumeTeam, materialEnds },
  request,
  skip,
  emit,
  replyLimits,
) {
  const t = translator(language)
  const count = steps.length
  const rounds = validateRounds(team.rounds)
  validateBudget(team, count)
  if (team.auto && !(team.independent && team.live && team.rounds === 2 && team.callBudget))
    throw Error(
      t(
        '自动协作需要独立首答、两轮实时讨论和调用预算。',
        'Auto requires independent drafts, two live rounds and a call budget.',
      ),
    )
  if ((team.live !== undefined && typeof team.live !== 'boolean') || (team.live && !rounds))
    throw Error('实时讨论需设置每个模型回应 1 至 3 次。')
  if (validateBlind(team, steps, demo))
    return blindReview({ prompt, steps, team, language, resumeTeam }, request, skip)
  const review = count * (rounds + 1) + 1
  const plan = team.auto
    ? undefined
    : await request({
        index: 0,
        stepIndex: team.lead,
        prompt: [
          originalTask(prompt, t),
          team.independent && rounds
            ? t(
                '你是主持讨论的主模型。给每人分配一个仅在独立首答之后使用的核查角度。覆盖不同风险和验证办法，不预设答案或立场。',
                'You lead the discussion. Assign a different check to each participant for use only after the independent drafts. Cover distinct risks and verification methods without assuming an answer or a position.',
              )
            : rounds
              ? t(
                  '你是主持讨论的主模型。让所有参与者围绕原始任务中的同一个问题各自提出完整方案。给每人一个不同的切入角度，鼓励提出有取舍的备选方案，供大家相互回应。',
                  'You are leading a discussion. Ask everyone to propose a complete solution to the same problem in the original task. Assign each person a distinct perspective and encourage alternatives with trade-offs that others can address.',
                )
              : t(
                  `你是负责分工的主模型。将任务拆成 ${count} 个互补、可并行完成的具体子任务。`,
                  `You are the lead model. Divide the task into ${count} complementary, specific tasks that can run in parallel.`,
                ),
          t(
            `参与者编号从 1 到 ${count}，你是第 ${team.lead + 1} 位，也承担一项。每人恰好一项。`,
            `Participants are numbered 1 through ${count}. Assign exactly one task per participant, including yourself (#${team.lead + 1}).`,
          ),
          t(
            '仅输出 JSON 对象，tasks 数组中每项格式为 {"id":1,"task":"具体要求和交付物"}，每项不超过 1000 字。不要直接作答。',
            'Return only a JSON object with a tasks array. Each item must follow {"id":1,"task":"specific requirements and deliverables"}. Limit each task to 1,000 characters. Do not answer the task directly.',
          ),
          ...(team.independent ? [publicationRules(t)] : []),
        ].join('\n\n'),
      })
  if (!plan && !team.auto) return skip(1, review, t(...notices.noPlan))
  const assigned =
    resumeTeam?.tasks ?? (team.auto ? steps.map(() => t(...autoScope)) : readPlan(plan.text, count))
  const defaults = fallbackAssignments(rounds, t)
  const tasks =
    assigned ??
    steps.map(
      (_, i) =>
        defaults[i] ??
        t(`给出独立的第 ${i + 1} 个实例。`, `Provide a distinct example for participant #${i + 1}. `) +
          defaults[i % defaults.length],
    )
  const opening = {
    output: assignmentText(tasks),
    tasks,
    ...((!assigned || resumeTeam?.fallback) && {
      note: rounds ? t(...notices.fallbackAngles) : t(...notices.fallbackTasks),
    }),
  }
  if (plan) plan.finish(opening)
  else emit({ index: 0, status: 'done', attempted: false, ...(resumeTeam && { carried: true }), ...opening })

  // Independent drafts receive no assignment. Their later review packets use
  // capped suggestions to leave room for the answers in the shared context.
  const { sharedTasks, cap } = discussionContext(tasks, team, t)
  const partialPlan = tasks.some((task, i) => task !== sharedTasks[i])
  function propose(i, publish) {
    const task = tasks[i]
    return request(
      {
        index: i + 1,
        stepIndex: i,
        prompt:
          team.independent && rounds
            ? independentPrompt(prompt, t)
            : [
                originalTask(prompt, t),
                rounds
                  ? t(
                      `你是 #${i + 1}。从分配给你的角度出发，针对原始任务提出一份独立、具体的方案。说明关键依据和取舍，并留一个值得其他人讨论的问题。简明发言，不代替他人回答。`,
                      `You are #${i + 1}. Propose a concrete, independent solution from your assigned perspective. Explain the main evidence and trade-offs. Leave one question worth discussing. Be brief and speak only for yourself.`,
                    )
                  : t(
                      `你是第 ${i + 1} 位参与者。围绕分配给你的部分提交可核查的成果，供检验模型汇总。只写成果和必要的依据。`,
                      `You are participant #${i + 1}. Provide verifiable results for your assigned task so the reviewer can integrate them. Include only the results and the supporting evidence needed.`,
                    ),
                reference(t) + '\n' + JSON.stringify({ task }),
              ].join('\n\n'),
      },
      task,
      publish,
    )
  }
  async function byRound() {
    const reports = await Promise.all(
      sharedTasks.map(async (task, i) => ({ id: i + 1, task, ...contribution(await propose(i), cap, t) })),
    )
    const missing = reports.filter((r) => r.missing).map((r) => r.id)
    if (missing.length === count) {
      skip(count + 1, review - 1, t(...notices.noReports))
      return {}
    }
    const exchanges = rounds
      ? await discuss(
          { prompt, sharedMaterial, team, language, resumeTeam, steps, materialEnds },
          reports,
          cap,
          request,
          skip,
        )
      : []
    const replies = exchanges.flatMap((e) => e.replies)
    const note = [
      missing.length
        ? t(
            '缺少第 ' + missing.join('、') + (rounds ? ' 份提案' : ' 项报告') + '，已根据其余成果检验。',
            `The review used the available ${rounds ? 'proposals' : 'reports'}. No response from #${missing.join(', #')}.`,
          )
        : '',
      exchanges.at(-1)?.stop ?? (exchanges.length < rounds ? t(...notices.fewParticipants) : ''),
      replies.some((r) => r.missing) ? t(...notices.missingReplies) : '',
      [...reports, ...replies].some((r) => r.shortened)
        ? rounds
          ? t(...notices.shortMessages)
          : t(...notices.shortReports)
        : '',
    ]
      .filter(Boolean)
      .join(t('', ' '))
    return { material: rounds ? { proposals: reports, exchanges } : reports, note }
  }
  const { material, note: outcome } = team.live
    ? await liveDiscussion(
        { prompt, sharedMaterial, steps, team, language, resumeTeam, replyLimits, materialEnds },
        sharedTasks,
        cap,
        propose,
        request,
        skip,
        partialPlan,
        emit,
      )
    : await byRound()
  if (!material) return skip(review, review, outcome || t(...notices.noReports))
  const note = [outcome, partialPlan ? t(...notices.shortPlan) : ''].filter(Boolean).join(t('', ' '))
  // The final call is already reserved. Check complete drafts only and do
  // not treat a discussion message as the user's formatted deliverable.
  const requirements = team.independent ? checkInstructions(prompt) : []
  const drafts = team.live ? material.messages : material.proposals
  const mistakes =
    team.independent &&
    drafts?.some(
      (m) =>
        m.seenThrough === undefined &&
        !m.shortened &&
        checkAnswer(prompt, m.report).failed.includes('arithmetic'),
    )
  const reviewer = await request({
    index: review,
    stepIndex: team.reviewer,
    prompt: [
      originalTask(prompt, t),
      ...(rounds
        ? [
            t(
              '你负责最终检验。对照原始任务核对提案及历轮回应，综合有价值的改进。不能以多数意见代替依据，不得捏造讨论、共识或验证结果。',
              'You are the final reviewer. Check the proposals and replies against the original task and integrate useful improvements. A majority vote is not evidence. Do not invent discussions, consensus or verification results.',
            ),
            t(
              '直接交付用户要求的最终成果，严格遵守指定格式，不要复述讨论。仅在任务允许且有帮助时，简述采纳的关键建议、分歧取舍或尚待核实的假设。',
              'Deliver the requested result in the exact format specified by the user. Do not recap the discussion. Mention key changes, trade-offs or unverified assumptions only if helpful and allowed by the task.',
            ),
          ]
        : [
            t(
              '你负责最终检验。对照原始任务核对分工和各份报告，解决矛盾，修正错误。对缺失或节选的材料标明无法核实之处。不要虚构检验结果。',
              'You are the final reviewer. Check the assignments and reports against the original task, resolve conflicts and correct errors. Flag anything you cannot verify due to missing or excerpted material. Never invent verification results.',
            ),
            t(
              '请简述检验结论和关键修正，再给出整合后的最终答案。若原始任务严格限定格式，优先遵守其要求。',
              'Briefly explain your findings and key corrections, then deliver the integrated answer. If the original task specifies a strict format, follow it first.',
            ),
          ]),
      ...(team.live
        ? [
            t(
              '按 sequence 查看实时发言，id 是参与者编号。每人回应时只读到 seenThrough 指向的发言。忽略缺失的观点，明确指出尚不能核实的内容。',
              'Read live messages in sequence order. The id identifies the participant. Participants saw only the messages up to seenThrough when writing each reply. Ignore missing views and flag unverified details.',
            ),
            ...(team.callBudget
              ? [
                  t(
                    'stop 是本地结束原因。只有 unanimous 为 true 时才能说全员明确同意。',
                    'The stop field records why the discussion ended. Only report unanimous agreement if unanimous is true.',
                  ),
                ]
              : []),
          ]
        : []),
      ...(team.independent && rounds ? [finalCheck(t)] : []),
      ...(mistakes
        ? [
            t(
              '本地检查发现提案中有不成立的等式，请从原始数据独立复算。',
              'A draft contains an invalid equation. Recompute independently from the original data.',
            ),
          ]
        : []),
      ...(requirements.length ? [checkMessage(requirements, language)] : []),
      ...(requirements.includes('length')
        ? [
            t(
              '字符上限包括代码、标点、空格和换行。请预留余量。',
              'For character limits include code, punctuation, spaces and newlines. Leave a margin.',
            ),
          ]
        : []),
      reviewInstructions(prompt, t, team.independent),
      reference(t) + '\n' + JSON.stringify(material),
    ].join('\n\n'),
  })
  if (reviewer) {
    const reports = team.live
      ? material.messages
      : rounds
        ? [...material.proposals, ...material.exchanges.flatMap((e) => e.replies)]
        : material
    reviewer.finish({
      ...reviewResult(
        reviewer.text,
        prompt,
        reports.map((r) => r.report),
        team.independent,
      ),
      final: true,
      ...(note && { note }),
    })
  }
}

const open = '<concentus-handoff>'
const close = '</concentus-handoff>'
const handoffExamples = [
  open + '{"progress":"已完成的工作","next":"下一步待办"}' + close,
  open + '{"progress":"completed work","next":"next action"}' + close,
]

function handoffFields(line) {
  if (line.length > 2400 || !line.startsWith(open) || !line.endsWith(close)) return
  try {
    const value = JSON.parse(line.slice(open.length, -close.length))
    const { progress, next } = value
    if (
      Object.keys(value).length === 2 &&
      [progress, next].every((s) => typeof s === 'string' && s.trim() && s.length <= 1000)
    )
      return { progress: progress.trim(), next: next.trim() }
  } catch {
    // Preserve ordinary text, including invalid examples.
  }
}

// Compare decoded fields too. A model copying an example may change whitespace,
// reorder the fields or translate a JSON escape back to the original character.
function quotedHandoff(source, line, handoff) {
  if (source?.includes(line)) return true
  if (!handoff || !source?.includes(open)) return false
  for (const fragment of source.split(open).slice(1)) {
    const end = fragment.indexOf(close)
    if (end < 0) continue
    const fields = handoffFields(open + fragment.slice(0, end) + close)
    if (fields?.progress === handoff.progress && fields.next === handoff.next) return true
  }
  return false
}

function inCodeBlock(text) {
  let fence = ''
  for (const [line, marker] of text.matchAll(/^ {0,3}(\x60{3,}|~{3,}).*$/gm)) {
    if (!fence) fence = marker
    else if (marker.startsWith(fence) && line.trim() === marker) fence = ''
  }
  return !!fence
}

// A provider cutoff always continues, but never discard an actual quotation.
// Use the same threshold for measured replies and the prompt. Older CLIs and
// pasted responses without usage still support a complete, unquoted handoff.
function splitHandoff({ text, limited, outputTokens }, threshold, sources) {
  const body = text.trimEnd()
  const start = body.lastIndexOf('\n') + 1
  const line = body.slice(start).replace(/^ {1,3}(?=<)/, '')
  if (!line.startsWith('<concentus')) return { part: text }
  const handoff = handoffFields(line)
  if (
    (!limited && outputTokens !== undefined && outputTokens < threshold) ||
    (handoff && handoffExamples.some((example) => quotedHandoff(example, line, handoff))) ||
    sources.some((source) => quotedHandoff(source, line, handoff)) ||
    inCodeBlock(body)
  )
    return { part: text }
  if (limited && open.startsWith(line)) return { part: body.slice(0, start).trimEnd() }
  if (handoff) return { part: body.slice(0, start).trimEnd(), handoff }
  if (limited && line.startsWith(open) && !line.endsWith(close))
    return { part: body.slice(0, start).trimEnd() }
  return { part: text }
}

async function continueTask(
  { prompt, sharedMaterial, steps, tokenLimit: requested, language, resume },
  request,
  skip,
  relayLimit,
) {
  const t = translator(language)
  const last = steps.length - 1
  const example = t(...handoffExamples)
  let { content, separator, progress } = joinedRelay(resume)
  for (let i = progress.length; i <= last; i++) {
    const tokenLimit = relayLimit?.(i) ?? requested
    const threshold = Math.floor(tokenLimit * 0.85)
    const messages = [
      originalTask(prompt, t),
      t(
        `这是同一任务的第 ${i + 1} 棒，共有 ${steps.length} 个模型可用。请尽量在本棒完成，完成时只输出成果，不加交接标记。`,
        `This is step ${i + 1} of a relay with ${steps.length} models available. Try to finish the task in this step. When finished, return only the requested work without a handoff marker.`,
      ),
      t(
        `本棒输出预算为 ${tokenLimit} Token。接近 ${threshold} Token 且预计无法完成时，请先在自然段末尾停下。仅在这种情况下，另起最后一行写 ${example}。两项只写简短的任务进度，不写推理过程。`,
        `The output budget for this step is ${tokenLimit} tokens. If you are nearing ${threshold} tokens and expect to run out of room, stop at the end of a paragraph. Only then put ${example} on a final line of its own. Keep both fields brief and factual. Do not include reasoning.`,
      ),
    ]
    if (i) {
      messages.push(
        content.trim()
          ? t(
              '请从已有成果的末尾直接续写，若句子被截断则续完该句。只交新增正文，不要重复之前的内容或交接说明。',
              'Continue directly from the end of the existing text, completing any unfinished sentence. Return only the new text without repeating earlier content or handoff notes.',
            )
          : t(
              '前面的模型尚未写出正文。请参考交接记录，从头完成原始任务，不要复述交接说明。',
              'No draft text is available yet. Use any handoff notes and start the original task from the beginning. Do not repeat the notes.',
            ),
        reference(t) + '\n' + JSON.stringify({ progress, content: excerpt(content, maxContext, t) }),
      )
    }
    const result = await request({ index: i, stepIndex: i, prompt: messages.join('\n\n'), tokenLimit })
    if (!result) return skip(i + 1, last, t(...notices.handoffFailed))
    const { part, handoff } = splitHandoff(result, threshold, [
      prompt,
      sharedMaterial,
      steps[i].material,
      content,
    ])
    if (part) {
      content += separator + part
      separator = handoff ? '\n\n' : ''
    }
    if (!handoff && !result.limited) {
      result.finish({ output: content, final: true })
      return skip(i + 1, last, t(...notices.complete))
    }

    const note = handoff
      ? t(...notices.progress) + handoff.progress + t(...notices.next) + handoff.next
      : part
        ? t(...notices.cutoff)
        : t(...notices.emptyCutoff)
    if (i === last) {
      result.finish({
        status: 'error',
        output: content,
        note,
        error: t(...notices.exhausted),
        exhausted: true,
        ...(handoff && { handover: handoff }),
      })
      return
    }
    progress.push({ step: i + 1, ...(handoff ?? { limited: true }) })
    result.finish({
      output: part,
      note: note + (content.length > maxContext ? t(...notices.shortHandoff) : ''),
      continued: true,
      ...(handoff && { handover: handoff }),
    })
  }
}

export async function workflow(
  spec,
  { call, signal, emit: sendEvent, schedule = (_, run) => run(), relayLimit, replyLimits },
) {
  const t = translator(spec.language)
  const { mode, steps, team, tokenLimit } = spec
  if (
    !Array.isArray(steps) ||
    steps.length < (mode === 'relay' && tokenLimit && spec.relayPrefix === true ? 1 : 2)
  )
    throw Error('请至少选择 2 个模型。')
  if (mode === 'parallel') {
    if (![team?.lead, team?.reviewer].every((i) => Number.isInteger(i) && i >= 0 && i < steps.length))
      throw Error('请从参与模型中选择主模型和检验模型。')
  } else if (mode !== 'relay' || !Number.isInteger(tokenLimit) || tokenLimit < 256 || tokenLimit > 32768)
    throw Error('请指定 256 至 32768 的接力 Token 预算。')

  const resumed = validateTeamCheckpoint(spec.resumeTeam, spec)
  const saved = new Map(resumed?.rows.map((row) => [row.index, row]))
  const transcript = []
  function emit(event) {
    // Resolve sources locally in dispatch order, including restored turns.
    // Blind review aliases never have to reveal provider names to the judge.
    if (team && event.status === 'done') {
      if (event.final && !event.output?.trim()) {
        const { trace, output, final, ...row } = event
        return sendEvent({ ...row, status: 'error', error: t(...notices.empty) })
      }
      transcript[event.index] = event
      if (event.final && event.trace) {
        const trace = verifiedTrace(event.trace, transcript, true, team.independent, spec)
        const { trace: raw, ...answer } = event
        return sendEvent(trace.length ? { ...answer, trace } : answer)
      }
    }
    return sendEvent(event)
  }

  function skip(from, to, note) {
    for (let index = from; index <= to; index++) {
      signal.throwIfAborted()
      emit({ index, status: 'skipped', note })
    }
  }

  async function liveCall(args, base) {
    let active = true
    const send = (delta) => emit({ ...base, status: 'running', delta })
    const reviewing = args.index === steps.length * (team.rounds + 1) + 1
    const publish = reviewing
      ? reviewInstructions(spec.prompt, t, team.independent)
        ? answerPreview(send)
        : send
      : team.callBudget
        ? publicStream(send)
        : send
    function onDelta(delta) {
      if (active && !signal.aborted && typeof delta === 'string' && delta) publish(delta)
    }
    // A manual step or transport may still be pending when the user presses Stop.
    // Never let delayed text re-open an already settled row.
    let abort
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      const task = Promise.resolve().then(() => {
        signal.throwIfAborted()
        return call(args.index ? { ...args, onDelta } : args)
      })
      return await Promise.race([task, cancelled])
    } finally {
      active = false
      signal.removeEventListener('abort', abort)
    }
  }

  async function request({ prepare, ...args }, assignment, publish) {
    const base = {
      index: args.index,
      ...(assignment && { assignment }),
      ...(team?.callBudget && { attempted: true }),
    }
    signal.throwIfAborted()
    let answer
    try {
      if (saved.has(args.index)) {
        base.carried = true
        answer = saved.get(args.index).output
      } else
        answer = await schedule(args.stepIndex, async () => {
          signal.throwIfAborted()
          if (team?.live && prepare && replyLimits?.allow?.(steps[args.stepIndex].provider) === false) {
            // A bill can arrive while an optional turn waits in the queue.
            emit({ ...base, attempted: false, status: 'skipped', note: t(...notices.reviewReserved) })
            return null
          }
          if (prepare) Object.assign(args, prepare())
          if (team?.live && args.replyTo) base.replyTo = args.replyTo
          if (team?.live && args.seenThrough !== undefined) base.seenThrough = args.seenThrough
          emit({ ...base, status: 'running' })
          signal.throwIfAborted()
          if (args.tokenLimit) base.effectiveTokenLimit = args.tokenLimit
          return team?.live ? liveCall(args, base) : call(args)
        })
    } catch (error) {
      signal.throwIfAborted()
      emit({
        ...base,
        status: 'error',
        error: error?.message || t(...notices.callFailed),
      })
      return
    }
    signal.throwIfAborted()
    if (answer === null) {
      emit({ ...base, status: 'skipped' })
      return
    }
    const { text, limited, outputTokens, limitApplied } =
      typeof answer === 'string' ? { text: answer } : (answer ?? {})
    if (
      typeof text !== 'string' ||
      (!text.trim() && limited !== true) ||
      (limited === true && mode !== 'relay')
    ) {
      emit({
        ...base,
        status: 'error',
        error: limited === true ? t(...notices.truncated) : t(...notices.empty),
      })
      return
    }
    const measured = Number.isSafeInteger(outputTokens) && outputTokens >= 0
    const result = {
      text,
      ...(measured && { outputTokens }),
      shortened: saved.get(args.index)?.shortened === true,
      limited: limited === true,
      finish(result) {
        signal.throwIfAborted()
        emit({
          ...base,
          status: 'done',
          ...(measured && { outputTokens }),
          ...(typeof limitApplied === 'boolean' && { limitApplied }),
          ...result,
        })
      },
    }
    if (publish) publish(result)
    return result
  }

  const resume = validateResume(spec.resume, mode, tokenLimit, steps.length)
  signal.throwIfAborted()
  if (mode === 'parallel') await collaborate(spec, request, skip, emit, replyLimits)
  else await continueTask(resume ? { ...spec, resume } : spec, request, skip, relayLimit)
}
