// Visible workbenches drive reads. Sharing these two clocks across tabs avoids
// launching the CLI tools on every local model check, or at all when idle.
const commandClients = ['codex', 'agy', 'claude', 'qwencli', 'gemini']
export function createModelWatch({ probeClients, probeOllama, now = Date.now }) {
  let closed = false
  // Keep only IDs and local check times when capabilities become stale.
  const failed = new Set()
  const verified = new Map()
  let lastFull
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
    const known = only
      ? [only]
      : source === sources[1]
        ? ['ollama']
        : [...new Set([...source.rows.map((row) => row.id), ...[...failed].filter((id) => id !== 'ollama')])]
    if (!known.length) known.push(...commandClients)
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
        if (closed) return
        if (!Array.isArray(rows)) throw Error('Client scan interrupted')
        const checked = rows.filter(
          (row) => typeof row?.id === 'string' && typeof row.status === 'string' && Array.isArray(row.models),
        )
        if (checked.length !== rows.length || (only && !checked.some((row) => row.id === only)))
          throw Error('Incomplete client scan')
        for (const id of known) failed.delete(id)
        const finished = now()
        for (const row of checked) {
          if (only && only !== row.id) continue
          if (row.status === 'missing' && row.probeReason === 'unavailable') failed.add(row.id)
          else if (commandClients.includes(row.id) || row.id === 'ollama') verified.set(row.id, finished)
        }
        if (!only && source === sources[0] && ![...failed].some((id) => id !== 'ollama')) lastFull = finished
        if (!only) source.rows = checked
        else {
          const row = checked.find((item) => item.id === only)
          if (row) source.rows.splice(prior < 0 ? source.rows.length : prior, 0, row)
        }
      })
      .catch(() => {
        // A failed check must not preserve old permissions or block the other source.
        if (!only) source.rows = []
        if (!closed) for (const id of known) failed.add(id)
      })
      .finally(() => {
        source.pending = undefined
      })
    return source.pending
  }

  return {
    failures: () => [...failed],
    checked: () => Object.fromEntries(verified),
    lastFull: () => lastFull,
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
        const source = sources[only === 'ollama' ? 1 : 0]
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
      failed.clear()
      verified.clear()
      lastFull = undefined
      for (const source of sources) source.rows = []
    },
  }
}
