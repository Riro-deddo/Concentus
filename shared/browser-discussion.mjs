import web from './web.json' with { type: 'json' }
import { createScheduler } from './concurrency.mjs'
import { materialPrompt } from './materials.mjs'
import { sampleTask } from './sample-task.mjs'
import { workflow } from './workflow.mjs'
import { sampleDiscussion } from './sample-discussion.mjs'

// Older servers can serve the new UI before a restart, but accept only one automatic request at a time.
// Reuse their single-step handoff transport for longer transcripts. The shared workflow owns round boundaries.
export function browserDiscussion(spec, signal, update, stream, handoff) {
  const { steps, demo } = spec
  const schedule = createScheduler({ steps, signal, demo, ...(demo ? {} : { maxConcurrent: 1 }) })
  async function automatic(step, prompt) {
    signal.throwIfAborted()
    let reply
    await stream(
      {
        mode: 'single',
        demo: false,
        steps: [step],
        prompt,
        handoff: true,
        ...(spec.sharedMaterial && { sharedMaterial: spec.sharedMaterial }),
        ...(spec.language && { language: spec.language }),
      },
      signal,
      (_, result) => {
        reply = result
      },
    )
    signal.throwIfAborted()
    if (reply?.status !== 'done') throw Error(reply?.error || '未收到完整回复。')
    return reply.output
  }
  return workflow(spec, {
    signal,
    schedule,
    emit({ index, ...item }) {
      update(index, item)
    },
    async call({ index, stepIndex, prompt, replyTo }) {
      if (spec.demo) {
        const wait = 400 + (((index + steps.length - 1) % steps.length) % 5) * 105
        await new Promise((resolve) => setTimeout(resolve, wait))
        return spec.team?.rounds ? sampleDiscussion(spec, index, replyTo) : sampleTask(spec, index)
      }
      const step = steps[stepIndex]
      if (Object.hasOwn(web, step.provider)) return handoff(index, materialPrompt(spec, stepIndex, prompt))
      return automatic(step, prompt)
    },
  })
}
