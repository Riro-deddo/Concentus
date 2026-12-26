import cloud from '../shared/cloud.json' with { type: 'json' }

// Per-process counters only. Callers cannot store URLs, arbitrary labels,
// response bodies, dates, addresses or account values in this ledger.
const purposes = new Set([
  'model',
  'list',
  'login',
  'logout',
  'test',
  'location',
  'catalog',
  'backup',
  'ratings',
  'icons',
  'check',
  'download',
])
const destinations = new Set([
  ...Object.keys(cloud),
  'openwebui',
  'pangu',
  'ollama',
  'codex',
  'agy',
  'claude',
  'gemini',
  'qwencli',
  'geojs',
  'github',
  'analysis',
  'publishers',
])
const paths = new Set(['current', 'proxy', 'independent', 'device', 'client'])
const initiators = new Set(['background', 'manual', 'update'])

// Keep recent activity in a bounded map. No per-request identifiers are exposed.
export function createNetworkActivity() {
  const rows = new Map()
  function queue(purpose, destination, path, initiator) {
    const valid =
      purposes.has(purpose) && destinations.has(destination) && paths.has(path) && initiators.has(initiator)
    if (!valid) return
    const key = [purpose, destination, path, initiator].join('/')
    let row = rows.get(key)
    if (!row) {
      if (rows.size >= 128) {
        const idle = [...rows].find(([, r]) => !r.queued && !r.inFlight)
        if (!idle) return
        rows.delete(idle[0])
      }
      row = { purpose, destination, path, initiator, queued: 0, inFlight: 0, started: 0, stopped: 0 }
    }
    rows.delete(key)
    rows.set(key, row)
    row.queued++
    let done = false
    return {
      cancel() {
        if (done) return
        done = true
        row.queued--
        row.stopped++
      },
      async run(operation) {
        if (done) throw Error('Network operation already settled')
        done = true
        row.queued--
        row.inFlight++
        row.started++
        try {
          return await operation()
        } finally {
          row.inFlight--
        }
      },
    }
  }
  function run(purpose, destination, path, initiator, operation) {
    const entry = queue(purpose, destination, path, initiator)
    return entry ? entry.run(operation) : operation()
  }
  return { queue, run, snapshot: () => [...rows.values()].reverse().map((row) => ({ ...row })) }
}
