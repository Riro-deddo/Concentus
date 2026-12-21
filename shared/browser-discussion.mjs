import web from './web.json' with { type: 'json' }
import { workflow } from './workflow.mjs'
import { sampleDiscussion } from './sample-discussion.mjs'

// Older servers can serve the new UI before a restart, but accept only one automatic request at a time.
// Reuse their single-step handoff transport for longer transcripts. The shared workflow owns round boundaries.
export function browserDiscussion(spec, signal, update, stream, handoff) {
  let queue = Promise.resolve()
  async function automatic(step, prompt) {
    signal.throwIfAborted()
    let reply
    await stream(
      { mode: 'single', demo: false, steps: [step], prompt, handoff: true },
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
    emit: ({ index, ...item }) => update(index, item),
    async call({ index, stepIndex, prompt, replyTo }) {
      if (spec.demo) {
        await new Promise((resolve) => setTimeout(resolve, 450))
        return sampleDiscussion(spec, index, replyTo)
      }
      const step = spec.steps[stepIndex]
      if (Object.hasOwn(web, step.provider)) return handoff(index, prompt)
      const result = queue.then(() => automatic(step, prompt))
      // Return the rejection to the workflow, but keep the queue available for the other speakers.
      queue = result.catch(() => {})
      return result
    },
  })
}
