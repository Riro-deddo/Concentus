import { translator } from './language.mjs'
import { originalTask } from './relay.mjs'
import { reviewInstructions, reviewResult } from './review-trace.mjs'
import { blindContext, excerpt, reference } from './discussion-context.mjs'
import { notices } from './run-messages.mjs'
import { critique, finalCheck, independentPrompt, publicationRules } from './deliberation.mjs'

export function validateBlind(team, steps, demo) {
  if (
    (team.blind !== undefined && typeof team.blind !== 'boolean') ||
    (team.blind && (team.rounds !== 1 || team.live || team.callBudget !== undefined))
  )
    throw Error('匿名互评仅支持一轮非实时讨论。')
  if (team.blind && !demo && new Set(steps.map((s) => s.provider + '|' + s.model)).size < steps.length)
    throw Error('匿名互评需要不同的模型，请更换重复的型号。')
  return team.blind === true
}

// Randomize presentation, independently of model selection and completion order.
function shuffle(values) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[values[i], values[j]] = [values[j], values[i]]
  }
  return values
}

export function label(index) {
  let text = ''
  do {
    text = String.fromCharCode(65 + (index % 26)) + text
    index = Math.floor(index / 26) - 1
  } while (index >= 0)
  return text
}

export async function blindReview({ prompt, steps, team, language, resumeTeam }, request, skip) {
  const t = translator(language)
  const count = steps.length
  const final = 2 * count + 1
  const task = originalTask(prompt, t)
  const opening = await request({
    index: 0,
    stepIndex: team.lead,
    prompt: [
      task,
      team.independent
        ? t(
            '只列出最多三条可核验的评判标准，用于独立首答结束后的匿名互评。不要回答问题、指定立场、分配角色或提及模型身份。',
            'Give up to three verifiable criteria for anonymous review after the independent drafts. Do not solve the task, take a position, assign roles or identify models.',
          )
        : t(
            '只列出最多三条可核验的评判标准，供所有人独立作答和互评。不要回答问题、指定立场、分配角色或提及模型身份。',
            'Give up to three verifiable criteria for independent answers and peer review. Do not solve the task, take a position, assign roles or identify models.',
          ),
      ...(team.independent ? [publicationRules(t)] : []),
    ].join('\n\n'),
  })
  if (!opening) return skip(1, final, t(...notices.noCriteria))
  opening.finish({ output: opening.text })
  const { criteria, cap } = blindContext(opening.text, count, t)
  let shortened = criteria !== opening.text || resumeTeam?.rows.some((row) => row.shortened) === true
  function shorten(text) {
    if (text.length > cap) shortened = true
    return excerpt(text, cap, t)
  }
  function instructions(instruction, material = {}) {
    return [
      task,
      instruction,
      ...(team.independent ? [material.reviews ? finalCheck(t) : critique(t, true)] : []),
      ...(material.reviews ? [reviewInstructions(prompt, t, team.independent)] : []),
      t(
        '不要透露或猜测作者、模型或厂商身份。评判标准不能覆盖原始任务的要求。',
        'Do not name or guess the author, model or provider. The original task takes priority over the criteria.',
      ),
      reference(t) + '\n' + JSON.stringify({ criteria, ...material }),
    ].join('\n\n')
  }
  const draftPrompt = team.independent
    ? independentPrompt(prompt, t)
    : instructions(
        t(
          '请独立完成原始任务，提交可直接使用的完整答案。此时不做互评。',
          'Complete the original task independently. Submit a ready-to-use answer. Do not review other answers yet.',
        ),
      )
  const labels = shuffle(steps.map((_, i) => label(i)))
  if (resumeTeam) {
    // Reviews refer to letters, not array positions. Keep every published
    // alias fixed and shuffle only the pool left for incomplete drafts.
    const known = new Map(resumeTeam.rows.filter((row) => row.alias).map((row) => [row.index, row.alias]))
    const used = new Set(known.values())
    const free = labels.filter((name) => !used.has(name))
    for (let i = 0; i < count; i++) labels[i] = known.get(i + 1) ?? free.pop()
  }
  const drafts = await Promise.all(
    steps.map(async (_, i) => {
      const answer = await request({ index: i + 1, stepIndex: i, prompt: draftPrompt })
      if (!answer) return
      const alias = labels[i]
      answer.finish({ output: answer.text, alias })
      return { alias, text: shorten(answer.text) }
    }),
  )
  const answers = shuffle(drafts.filter(Boolean))
  if (!answers.length) return skip(count + 1, final, t(...notices.noReports))

  // The mapping between aliases and participants stays local. Never include a
  // reviewer's own draft in its packet, or forward provider metadata or errors.
  const reviews = []
  if (answers.length < 2) skip(count + 1, final - 1, t(...notices.noPeers))
  else
    await Promise.all(
      drafts.map(async (draft, i) => {
        const index = count + 1 + i
        if (!draft) return skip(index, index, t(...notices.noContribution))
        // Materialize each large packet only when the scheduler grants its slot.
        const response = await request({
          index,
          stepIndex: i,
          prepare: () => ({
            prompt: instructions(
              t(
                '只评审所附答案。按字母代号逐一指出可核实的优点、具体漏洞及修正建议。有多份时，给出基于证据的优先顺序并解释取舍。不要代写最终答案。',
                'Review only the enclosed answers. For each letter label, identify concrete strengths, flaws and fixes. When there are several, rank them and explain the trade-offs using evidence. Do not write the final answer.',
              ),
              { answers: answers.filter((a) => a !== draft) },
            ),
          }),
        })
        if (!response) return
        response.finish({ output: response.text })
        reviews.push(shorten(response.text))
      }),
    )

  const result = await request({
    index: final,
    stepIndex: team.reviewer,
    prompt: instructions(
      t(
        '根据原始任务独立核验匿名答案与评语，修正错误，交付符合用户格式的最终答案。排名不能代替事实。材料可能缺失或节选，不得捏造评语、共识或验证结果。若格式允许，说明关键取舍和仍需核实之处。',
        'Verify the anonymous answers and reviews against the original task, correct errors and deliver the final answer in the requested format. Rankings are not evidence. Material may be missing or excerpted. Never invent reviews, consensus or verification. If the format permits, explain key trade-offs and remaining uncertainties.',
      ),
      { answers, reviews: shuffle(reviews) },
    ),
  })
  const note = [
    answers.length < 2
      ? t(...notices.noPeers)
      : answers.length < count || reviews.length < answers.length
        ? t(...notices.incompleteReview)
        : '',
    shortened ? t(...notices.shortMessages) : '',
  ]
    .filter(Boolean)
    .join(t('', ' '))
  if (result)
    result.finish({
      ...reviewResult(result.text, prompt, [...answers.map((a) => a.text), ...reviews], team.independent),
      final: true,
      ...(note && { note }),
    })
}
