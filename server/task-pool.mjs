import { AsyncLocalStorage } from 'node:async_hooks'
import { availableParallelism, freemem } from 'node:os'
import { join } from 'node:path'
import { networkProfile } from './network-profile.mjs'

// The scope is local to one approved run. No task IDs or queue metadata ever
// travel through a provider's arguments, a prompt, or a stored checkpoint.
const scope = new AsyncLocalStorage()
export function scheduleCall(provider, run, signal) {
  const task = scope.getStore()
  return task ? task.schedule(provider, run, signal) : run()
}

const cli = new Set(['codex', 'agy', 'claude', 'gemini', 'qwencli'])
const pressure = new Set([408, 429, 500, 502, 503, 504, 529])
const GiB = 1024 ** 3
const valid = (limit) => Number.isSafeInteger(limit) && limit >= 0 && limit <= 8

function channel(provider) {
  const max = provider === 'ollama' ? 1 : cli.has(provider) ? 4 : 8
  return { active: 0, max, window: Math.min(3, max), until: 0, successes: 0, epoch: 0 }
}

export function createTaskPool({ resources, dataDir } = {}) {
  const file = dataDir && join(dataDir, 'task-concurrency.json')
  let profile = networkProfile(file)
  function read() {
    try {
      const data = profile.read()
      if (data === undefined) return 0
      if (valid(data?.limit)) return data.limit
    } catch {
      /* A missing or damaged preference must not increase an existing cap. */
    }
    return 1
  }
  let limit = read()
  const jobs = new Set()
  const channels = new Map()
  const queue = []
  let activeCalls = 0
  let timer
  function limits() {
    const { cores = 2, freeBytes = Infinity } = resources?.() ?? {
      cores: availableParallelism(),
      freeBytes: freemem(),
    }
    const room = Math.max(1, Math.floor(Math.min(cores * 2, freeBytes / (GiB / 2))))
    const automatic = Math.max(1, Math.min(4, cores, Math.floor(freeBytes / GiB)))
    return { capacity: Math.min(limit || automatic, room), calls: Math.min(12, room) }
  }

  function snapshot() {
    const result = { limit, capacity: limits().capacity, running: 0, queued: 0, waiting: 0, total: jobs.size }
    for (const job of jobs) result[job.status().state]++
    return result
  }
  function configure(input) {
    if (!valid(input?.limit) || Object.keys(input).length !== 1) throw Error('Invalid concurrency limit.')
    if (profile.changed()) {
      profile = networkProfile(file)
      limit = read()
      throw Error('Settings changed.')
    }
    profile.write({ limit: input.limit })
    limit = input.limit
    drain()
    return snapshot()
  }

  // Grant one call per turn and rotate. A congested connection never blocks
  // an unrelated task. Reducing the limit does not cancel a paid invocation.
  function drain() {
    clearTimeout(timer)
    if (!queue.length) return
    const { capacity, calls } = limits()
    let running = 0
    for (const job of jobs) if (job.active) running++
    while (queue.length && activeCalls < calls) {
      let chosen = -1
      let index
      const now = Date.now()
      for (const [i, job] of queue.entries()) {
        if (!job.active && running >= capacity) continue
        index = job.pending.findIndex(({ lane }) => lane.active < lane.window && lane.until <= now)
        if (index >= 0) {
          chosen = i
          break
        }
      }
      if (chosen < 0) break
      const [job] = queue.splice(chosen, 1)
      const [next] = job.pending.splice(index, 1)
      next.detach?.()
      if (job.pending.length) queue.push(job)
      if (!job.active) running++
      void start(job, next)
    }
    // Revisit when memory returns or a throttled provider leaves cooldown.
    if (queue.length) timer = setTimeout(drain, 500).unref()
  }
  async function start(job, { run, signal, lane, resolve, reject, deferred }) {
    job.active++
    lane.active++
    activeCalls++
    const epoch = lane.epoch
    try {
      signal.throwIfAborted()
      if (deferred && job.resume) {
        await job.resume()
        signal.throwIfAborted()
      }
      const result = await job.run(run)
      if (epoch === lane.epoch && ++lane.successes >= Math.max(2, lane.window)) {
        lane.window = Math.min(lane.max, lane.window + 1)
        lane.successes = 0
      }
      resolve(result)
    } catch (error) {
      if (
        !signal.aborted &&
        (pressure.has(error?.status) ||
          error?.name === 'TimeoutError' ||
          error?.code === 'ETIMEDOUT' ||
          error?.code === 'ECLIEXIT')
      ) {
        lane.epoch++
        lane.window = Math.max(1, Math.floor(lane.window / 2))
        lane.successes = 0
        lane.until = Date.now() + 1000
      }
      reject(error)
    } finally {
      job.active--
      lane.active--
      activeCalls--
      if (job.ended && !job.active) jobs.delete(job)
      // Release the caller first. A live speaker must publish before another
      // speaker reads that task's transcript and checks the remaining budget.
      queueMicrotask(drain)
    }
  }
  function open(signal, resume) {
    signal.throwIfAborted()
    const job = {
      resume,
      pending: [],
      active: 0,
      manual: 0,
      ended: false,
      run: (action) => scope.run(job, action),
      status() {
        const position = queue.indexOf(job) + 1
        if (!job.active && position) return { state: 'queued', position }
        if (!job.active && job.manual) return { state: 'waiting', position: 0 }
        return { state: 'running', position: 0 }
      },
      schedule(provider, run, childSignal) {
        return new Promise((resolve, reject) => {
          signal.throwIfAborted()
          childSignal.throwIfAborted()
          if (job.ended) throw Error('Task ended.')
          if (!channels.has(provider)) channels.set(provider, channel(provider))
          if (!job.pending.length) queue.push(job)
          const item = { lane: channels.get(provider), run, signal: childSignal, resolve, reject }
          job.pending.push(item)
          if (childSignal !== signal) {
            // A workspace can stop its group after a peer fails or the
            // project deadline expires, without closing its HTTP request.
            // A queued member must not wait behind a different user's work.
            function withdraw() {
              const index = job.pending.indexOf(item)
              if (index < 0) return
              job.pending.splice(index, 1)
              if (!job.pending.length) queue.splice(queue.indexOf(job), 1)
              reject(childSignal.reason)
              drain()
            }
            childSignal.addEventListener('abort', withdraw, { once: true })
            item.detach = () => childSignal.removeEventListener('abort', withdraw)
          }
          drain()
          // start() captured the flag synchronously if this step fit right
          // away. Only calls that actually had to wait need a fresh receipt.
          item.deferred = true
        })
      },
      close() {
        if (job.ended) return
        job.ended = true
        signal.removeEventListener('abort', job.close)
        if (!job.active) jobs.delete(job)
        const i = queue.indexOf(job)
        if (i >= 0) queue.splice(i, 1)
        for (const item of job.pending.splice(0)) {
          item.detach?.()
          item.reject(signal.reason ?? Error('Task ended.'))
        }
        drain()
      },
    }
    jobs.add(job)
    signal.addEventListener('abort', job.close, { once: true })
    return job
  }
  return { open, snapshot, configure, busy: () => jobs.size !== 0 }
}
