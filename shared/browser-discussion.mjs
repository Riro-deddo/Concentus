import web from './web.json' with { type: 'json' }
import { workflow } from './workflow.mjs'
import { sampleDiscussion } from './sample-discussion.mjs'

// Older servers can serve the new UI before a restart, but accept only one automatic request at a time.
// Reuse their single-step handoff transport for longer transcripts. The shared workflow owns round boundaries.
export function browserDiscussion(spec, signal, update, stream, handoff) {
  let queue = Promise.resolve()
  // An older server serializes calls. Mark a speaker active only when their call starts.
  const queued = new Map()
  function begin(index) {
    signal.throwIfAborted()
    if (queued.has(index)) update(index, queued.get(index))
    queued.delete(index)
  }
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
    emit({ index, ...item }) {
      if (spec.team.live && !spec.demo && item.status === 'running') queued.set(index, item)
      else update(index, item)
    },
    async call({ index, stepIndex, prompt, replyTo }) {
      if (spec.demo) {
        const wait = spec.team.live ? 460 + ((index + spec.steps.length - 1) % spec.steps.length) * 220 : 450
        await new Promise((resolve) => setTimeout(resolve, wait))
        return sampleDiscussion(spec, index, replyTo)
      }
      const step = spec.steps[stepIndex]
      if (Object.hasOwn(web, step.provider)) {
        begin(index)
        return handoff(index, prompt)
      }
      const result = queue.then(() => {
        begin(index)
        return automatic(step, prompt)
      })
      // Return the rejection to the workflow, but keep the queue available for the other speakers.
      queue = result.catch(() => {})
      return result
    },
  })
}
