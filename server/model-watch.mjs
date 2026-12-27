// Visible workbenches drive reads. Sharing these two clocks across tabs avoids
// launching the CLI tools on every local model check, or at all when idle.
export function createModelWatch({ probeClients, probeOllama, now = Date.now }) {
  let closed = false
  const sources = [
    { probe: probeClients, interval: 20_000, rows: [] },
    {
      probe: async (_force, report) => {
        const row = await probeOllama()
        report?.(row)
        return [row]
      },
      interval: 4_500,
      rows: [],
    },
  ]

  function refresh(source, time, force, report, manual = false, only) {
    if (source.pending) return source.pending
    const age = time - source.started
    if (!force && age >= 0 && age < source.interval) return

    // Measure from the start so slow checks don't cost an extra polling cycle.
    // A single-card check neither expires other clients nor postpones their next poll.
    if (!only) source.started = time
    const prior = only ? source.rows.findIndex((row) => row.id === only) : -1
    source.rows = only ? source.rows.filter((row) => row.id !== only) : []
    // A forced probe on window focus is still a background request.
    const args = only
      ? [force, report, manual, only]
      : manual
        ? [force, report, true]
        : report
          ? [force, report]
          : [force]
    source.pending = Promise.resolve()
      .then(() => !closed && source.probe(...args))
      .then((rows) => {
        if (closed || !Array.isArray(rows)) return
        const checked = rows.filter(
          (row) => typeof row?.id === 'string' && typeof row.status === 'string' && Array.isArray(row.models),
        )
        if (!only) source.rows = checked
        else {
          const row = checked.find((item) => item.id === only)
          if (row) source.rows.splice(prior < 0 ? source.rows.length : prior, 0, row)
        }
      })
      .catch(() => {
        // A failed check must not preserve old permissions or block the other source.
        if (!only) source.rows = []
      })
      .finally(() => {
        source.pending = undefined
      })
    return source.pending
  }

  return {
    async verifyClients() {
      // A scan that started before the OAuth callback can still be running.
      while (sources[0].pending) await sources[0].pending
      if (closed) return []
      await refresh(sources[0], now(), true, undefined, true)
      return sources[0].rows
    },
    async read(force = false, report, manual = false, only) {
      if (closed) return []
      if (only) {
        const source = sources[0]
        while (source.pending) await source.pending
        if (closed) return []
        await refresh(source, now(), true, report, manual, only)
        if (!closed && !source.rows.some((row) => row.id === only)) throw Error('Client check failed')
      } else {
        const time = now()
        await Promise.all(sources.map((source) => refresh(source, time, force, report, manual)))
      }
      return structuredClone(sources.flatMap((source) => source.rows))
    },
    close() {
      closed = true
      for (const source of sources) source.rows = []
    },
  }
}
