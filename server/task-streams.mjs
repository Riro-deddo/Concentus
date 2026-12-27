// A browser has a small HTTP/1.1 connection pool. A separate open request per
// task would eventually prevent even Stop or a manual reply from getting in.
// Consume short batches using an ephemeral per-request channel. Never expose
// channels through a task listing, the URL, history, or a provider request.
const uuid = (id) => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
const MiB = 1024 * 1024

export function taskStreams(pool, { firstMs = 15_000, idleMs = 90_000 } = {}) {
  const streams = new Map()
  const claims = new Set()
  let buffered = 0

  function open({ taskRunId: id, taskChannel: channel, apiApproval }, run) {
    const owners = new Set([id])
    if (uuid(apiApproval?.taskId)) owners.add(apiApproval.taskId)
    if (!uuid(id) || !uuid(channel) || channel === id) return 400
    if (streams.size >= 64 || streams.has(channel) || [...owners].some((key) => claims.has(key))) return 409
    for (const key of owners) claims.add(key)

    const controller = new AbortController()
    const { signal } = controller
    let job,
      timer,
      wake,
      reading,
      retained,
      replay,
      sequence = 0,
      done = false,
      closed = false
    let lines = [],
      size = 0
    let offer,
      promotion = 0
    // A queued task may be cancelled at the same instant a different tab
    // releases its slot. An old in-flight poll cannot authorize its promotion.
    function resume() {
      signal.throwIfAborted()
      if (!offer) offer = { ...Promise.withResolvers(), id: ++promotion }
      wake?.()
      return offer.promise
    }
    function renew(ms) {
      clearTimeout(timer)
      timer = setTimeout(close, ms).unref()
    }
    function release() {
      for (const key of owners) claims.delete(key)
    }
    // Retain only the last unacknowledged batch. Its memory counts against
    // both limits even while the model keeps writing the next batch.
    function releaseBatch() {
      if (retained) buffered -= retained.bytes
      retained = undefined
    }
    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      streams.delete(channel)
      controller.abort()
      offer?.reject(signal.reason)
      offer = undefined
      if (!job) release()
      releaseBatch()
      buffered -= size
      lines = []
      size = 0
      wake?.()
    }
    function emit(event) {
      if (closed) return
      const line = JSON.stringify(event) + '\n'
      const bytes = Buffer.byteLength(line)
      if (
        size + bytes + (retained?.bytes ?? 0) > 24 * MiB ||
        buffered + bytes > 64 * MiB ||
        lines.length + (retained?.count ?? 0) >= 100_000
      ) {
        // A suspended or disconnected window must not accumulate unlimited
        // output or keep launching new calls while no one reads the results.
        close()
        return
      }
      size += bytes
      buffered += bytes
      lines.push(line)
      wake?.()
    }
    async function start() {
      job = pool.open(signal, resume)
      try {
        const final = await job.run(() => run({ signal, emit, job }))
        // A workspace reader returns as soon as it sees the final result.
        // Deliver that event and the completion marker in the same response.
        if (final) emit(final)
        emit({ finished: true })
      } catch {
        // No local exception details cross the transport boundary.
        close()
      } finally {
        done = true
        job.close()
        release()
        wake?.()
      }
    }
    async function read(received, cursor) {
      if (closed) return
      // A reader opts in on its first poll. Older readers keep destructive
      // reads and immediate final cleanup for the lifetime of the channel.
      if (replay === undefined) {
        if (cursor !== undefined && cursor !== 0) return
        replay = cursor === 0
      }
      if (replay !== (cursor !== undefined)) return
      if (reading) {
        // The prior request may have been lost while still waiting here.
        if (replay && cursor === reading.cursor && received === reading.received) return reading.page
        return
      }
      if (replay) {
        if (retained && cursor === sequence - 1) return retained.batch
        if (cursor !== sequence) return
        if (retained?.batch.finished) {
          close()
          return { acknowledged: true }
        }
        // Only a fresh poll acknowledging a *delivered* promotion may
        // authorize queued work. Retransmission never advances an offer.
        if (received !== retained?.batch.offer) received = undefined
        releaseBatch()
      }
      renew(idleMs)
      reading = { cursor, received, page: next(received) }
      try {
        return await reading.page
      } finally {
        reading = undefined
      }
    }
    async function next(received) {
      // Do not spend a call until the requesting page actually accepts
      // the channel. An interrupted registration times out without dispatch.
      if (!job) void start()
      if (offer && received === offer.id) {
        offer.resolve()
        offer = undefined
      }
      if (!lines.length && !closed && !done && !offer) {
        await new Promise((resolve) => {
          const timeout = setTimeout(resolve, 100)
          wake = () => {
            clearTimeout(timeout)
            resolve()
          }
        })
        wake = undefined
      }
      if (closed) return
      const batch = { lines: lines.join(''), scheduling: job.status(), finished: done, offer: offer?.id }
      if (replay) {
        batch.cursor = ++sequence
        batch.length = batch.lines.length
        retained = { bytes: size, count: lines.length, batch }
        if (done) renew(Math.min(idleMs, 20_000))
      } else buffered -= size
      lines = []
      size = 0
      if (done && !replay) close()
      return batch
    }

    streams.set(channel, { close, read })
    renew(firstMs)
    return 200
  }

  return {
    open,
    read: (channel, received, cursor) => streams.get(channel)?.read(received, cursor),
    cancel: (channel) => streams.get(channel)?.close(),
    busy: () => claims.size !== 0 || streams.size !== 0,
    close() {
      for (const stream of streams.values()) stream.close()
    },
  }
}
