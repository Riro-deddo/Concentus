import web from './web.json' with { type: 'json' }

const cli = new Set(['codex', 'agy', 'gemini', 'claude', 'qwencli'])
const highLoad = new Set([408, 429, 500, 502, 503, 504, 529])
const bytesPerSlot = 512 * 1024 * 1024

// Recheck local headroom when a slot opens. Shrinking the window never cancels paid work.
function capacity({ cores = 2, freeBytes = Infinity }, maximum) {
  return Math.max(1, Math.floor(Math.min(maximum, cores * 2, freeBytes / bytesPerSlot)))
}

function channel(provider) {
  // Multiple Ollama weights can exhaust GPU memory, which OS free memory does not measure.
  const max = provider === 'ollama' ? 1 : cli.has(provider) ? 4 : 8
  return { pending: [], active: 0, limit: Math.min(max, 3), max, successes: 0, epoch: 0, pausedUntil: 0 }
}

// One scheduler per task. Each provider has its own congestion window. A saturated
// or paused provider cannot hold up another provider with work ready to run.
export function createScheduler({
  steps,
  signal,
  demo = false,
  resources = () => ({ cores: globalThis.navigator?.hardwareConcurrency }),
  maxConcurrent = 12,
}) {
  const channels = new Map()
  let active = 0
  let queued = 0
  let ticket = 0
  let wakeup

  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(wakeup)
      for (const lane of channels.values()) {
        for (const job of lane.pending) job.reject(signal.reason)
        lane.pending.length = 0
      }
    },
    { once: true },
  )

  async function start(lane, { run, resolve, reject }) {
    active++
    lane.active++
    const epoch = lane.epoch
    try {
      const result = await run()
      // Completions already in flight when the provider throttled us do not count toward recovery.
      if (lane.epoch === epoch && ++lane.successes >= Math.max(2, lane.limit)) {
        lane.limit = Math.min(lane.max, lane.limit + 1)
        lane.successes = 0
      }
      resolve(result)
    } catch (error) {
      lane.successes = 0
      if (
        highLoad.has(error?.status) ||
        error?.code === 'ETIMEDOUT' ||
        error?.code === 'ECLIEXIT' ||
        error?.name === 'TimeoutError'
      ) {
        lane.epoch++
        lane.limit = Math.max(1, Math.floor(lane.limit / 2))
        lane.pausedUntil = Date.now() + 1000
      }
      // Propagate the original failure exactly once. Only future requests use the reduced limit.
      reject(error)
    } finally {
      lane.active--
      active--
      // Let the caller publish this result before the next queued speaker reads the transcript.
      if (queued && !signal.aborted) {
        clearTimeout(wakeup)
        wakeup = setTimeout(drain, 0)
      }
    }
  }

  function drain() {
    if (signal.aborted) return
    clearTimeout(wakeup)
    const limit = capacity(resources(), maxConcurrent)
    while (active < limit) {
      let next
      let resumeAt = Infinity
      const now = Date.now()
      for (const lane of channels.values()) {
        if (!lane.pending.length || lane.active >= lane.limit) continue
        if (lane.pausedUntil > now) resumeAt = Math.min(resumeAt, lane.pausedUntil)
        else if (!next || lane.pending[0].ticket < next.pending[0].ticket) next = lane
      }
      if (!next) {
        if (resumeAt < Infinity) wakeup = setTimeout(drain, resumeAt - now)
        return
      }
      queued--
      start(next, next.pending.shift())
    }
  }

  return (stepIndex, run) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const provider = steps[stepIndex].provider
      if (!demo && Object.hasOwn(web, provider)) return resolve(run())
      const id = demo ? 'demo' : provider
      if (!channels.has(id)) channels.set(id, channel(id))
      channels.get(id).pending.push({ ticket: ticket++, run, resolve, reject })
      queued++
      drain()
    })
}
