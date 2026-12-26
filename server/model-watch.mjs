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

  function refresh(source, time, force, report, manual = false) {
    if (source.pending) return source.pending
    const age = time - source.started
    if (!force && age >= 0 && age < source.interval) return

    // Measure from the start so slow checks don't cost an extra polling cycle.
    source.started = time
    source.rows = []
    // A forced probe on window focus is still a background request.
    const args = manual ? [force, report, true] : report ? [force, report] : [force]
    source.pending = Promise.resolve()
      .then(() => !closed && source.probe(...args))
      .then((rows) => {
        if (closed || !Array.isArray(rows)) return
        source.rows = rows.filter(
          (row) => typeof row?.id === 'string' && typeof row.status === 'string' && Array.isArray(row.models),
        )
      })
      .catch(() => {
        // A failed check must not preserve old permissions or block the other source.
        source.rows = []
      })
      .finally(() => {
        source.pending = undefined
      })
    return source.pending
  }

  return {
    async verifyClients() {
      // A scan that started before the OAuth callback can still be running.
      await sources[0].pending
      if (closed) return []
      await refresh(sources[0], now(), true, undefined, true)
      return sources[0].rows
    },
    async read(force = false, report, manual = false) {
      if (closed) return []
      const time = now()
      await Promise.all(sources.map((source) => refresh(source, time, force, report, manual)))
      return structuredClone(sources.flatMap((source) => source.rows))
    },
    close() {
      closed = true
      for (const source of sources) source.rows = []
    },
  }
}
