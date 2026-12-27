import { materialLimit } from './materials.mjs'
import { excerpt } from './discussion-context.mjs'
import { optionsOf, turnKey } from './conversation.mjs'

function priorAnswers(turn) {
  const comparison = optionsOf(turn)
  if (comparison || !turn.author || turn.origins || turn.references) return comparison
  const { provider, model } = turn.author
  return [{ provider, model, id: 1, label: model || provider, text: turn.answer }]
}

// Shared prompts never carry comparison answers in this mode. The same directed
// fields are used by preview, budget estimation, dispatch and checkpoint retry.
// Keep provenance locally so later turns can be narrowed without parsing prose.
export function separateAnswers(turns, selected, steps, sharedMaterial, t, excludedRounds) {
  const fail = (zh, en) => {
    throw Error(t(zh, en))
  }
  const ids = selected && new Set(selected)
  const latest = optionsOf(turns.at(-1))?.filter((a) => !ids || ids.has(a.id)) ?? []
  if (!latest.length || (ids && latest.length !== ids.size))
    fail('请至少选择一份可用回答。', 'Select at least one available answer.')
  const key = ({ provider, model }) => JSON.stringify([provider, model])
  const indices = new Map(steps.map((s, i) => [key(s), i]))
  const targets = new Set(latest.map(key))
  if (
    indices.size !== steps.length ||
    targets.size !== latest.length ||
    latest.some((a) => !a.provider || typeof a.model !== 'string' || !indices.has(key(a)))
  )
    fail(
      '无法按原模型匹配回答。请核对模型与引用，或明确选择共享。',
      'Cannot match answers to their original models. Check your models and selection, or explicitly choose sharing.',
    )
  const sizes = steps.map((s) => s.material?.length ?? 0)
  const available = materialLimit - (sharedMaterial?.length ?? 0) - sizes.reduce((a, b) => a + b, 0)
  const perRoute = Math.floor(available / latest.length) - 2
  const heading = t('仅供本模型参考的历史问答', 'Prior turns for this model only')
  const parts = steps.map(() => '')
  const history = []
  const excluded = new Set(excludedRounds)
  let filtered = false
  let shortened = false
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    const answers =
      i === turns.length - 1 ? latest : excluded.has(turnKey(turn, i)) ? undefined : priorAnswers(turn)
    const matches = answers?.filter((a) => targets.has(key(a))) ?? []
    if (!matches.length || new Set(matches.map(key)).size !== matches.length) {
      // No provable author in an older shared or legacy turn. Never guess.
      filtered = true
      continue
    }
    if (matches.length !== answers.length) filtered = true
    const room =
      perRoute - heading.length - 4 - Math.max(...matches.map((a) => parts[indices.get(key(a))].length))
    if (room < 100) {
      if (!history.length)
        fail(
          '上文与附件超出容量，请减少引用或附件。',
          'Reduce the selected answers or attachments to fit the available space.',
        )
      shortened = true
      break
    }
    const question = excerpt(turn.question, Math.floor(room / 3), t)
    const options = []
    if (question !== turn.question) shortened = true
    for (const a of matches) {
      const index = indices.get(key(a))
      const text = excerpt(a.text, room - question.length, t)
      if (text !== a.text) shortened = true
      parts[index] = '\n\n' + question + '\n' + text + parts[index]
      options.push({ id: a.id, label: a.label, provider: a.provider, model: a.model, text })
    }
    history.unshift({
      question,
      ...(turn.round && { round: turn.round }),
      answerOptions: options,
      answer: options.map((a) => '#' + a.id + ' ' + a.label + '\n' + a.text).join('\n\n'),
    })
  }
  return {
    history,
    filtered,
    shortened,
    sizes,
    steps: steps.map((s, i) =>
      parts[i] ? { ...s, material: [s.material, heading + parts[i]].filter(Boolean).join('\n\n') } : s,
    ),
  }
}
