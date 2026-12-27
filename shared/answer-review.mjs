import { checkAnswer, checkInstructions, checkMessage } from './answer-checks.mjs'
import { recordPerformance } from './model-performance.mjs'
import web from './web.json' with { type: 'json' }

// Only the browser can authorize an optional second recipient. Never forward
// an answer, a provider error, history, a workspace, or an attachment.
export function correctionRequest(spec, row, backup) {
  if (
    !backup ||
    !spec.automatic ||
    spec.mode !== 'single' ||
    spec.routing !== 'direct' ||
    spec.steps.length !== 1 ||
    spec.demo ||
    spec.team ||
    spec.limits ||
    spec.handoff ||
    spec.tokenLimit ||
    row.attempted !== true ||
    row.budget ||
    spec.resume ||
    spec.resumeTeam ||
    spec.thread ||
    spec.sharedMaterial ||
    spec.steps[0].material ||
    backup.material ||
    row.carried ||
    row.status !== 'done' ||
    !row.output ||
    Object.hasOwn(web, backup.provider) ||
    Object.hasOwn(web, spec.steps[0].provider)
  )
    return
  const first = spec.steps[0]
  if (first.provider === backup.provider && first.model.toLowerCase() === backup.model.toLowerCase()) return
  const { failed } = checkAnswer(spec.prompt, row.output)
  if (!failed.length) return
  const hint = checkMessage(failed, spec.language)
  const extra = spec.prompt + '\n\n' + hint
  return {
    language: spec.language,
    mode: 'single',
    demo: false,
    prompt: extra.length <= 12000 ? extra : spec.prompt,
    steps: [{ provider: backup.provider, model: backup.model, instruction: '' }],
  }
}

// Only terminal events from actual calls are samples. A plan isn't a user
// answer, nor is a draft produced under a discussion-specific contract.
export function learnTask(profiles, run) {
  if (run.demo || run.handoff) return profiles
  const { steps, results, team } = run
  const prompt = run.thread?.question ?? run.prompt
  for (let i = 0; i < results.length; i++) {
    const row = results[i]
    if (row?.attempted !== true || row.carried || !['done', 'error'].includes(row.status)) continue
    const opening = team && i === 0
    const last = i === results.length - 1
    const step = !team
      ? steps[i]
      : opening
        ? steps[team.lead]
        : last
          ? steps[team.reviewer]
          : steps[(i - 1) % steps.length]
    if (!step || Object.hasOwn(web, step.provider)) continue
    // Exclude internal turns from speed and reliability as well. Otherwise
    // several quick passes would hide a very slow or failing final answer.
    if (team && !opening && !last) continue
    if (opening && (team.auto || team.blind)) continue
    if (run.mode === 'relay' && !row.final) continue
    const ok = row.status === 'done' && !!row.output
    const sample = { ok, elapsedMs: row.elapsedMs }
    if (opening) sample.planned = ok && !!row.tasks && !row.note
    else if (ok) {
      const { checked, failed } = checkAnswer(prompt, row.output)
      // A format check cannot establish that an ambiguous calculation was right.
      const unverifiedMath = !checked.includes('arithmetic') && checkInstructions(prompt).includes('arithmetic')
      if (checked.length && (failed.length || !unverifiedMath)) sample.passed = !failed.length
    }
    profiles = recordPerformance(profiles, step, prompt, sample)
  }
  return profiles
}
