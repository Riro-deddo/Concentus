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
const syncGroup = new Map([
  ['catalog', 'auto'],
  ['ratings', 'auto'],
  ['backup', 'auto'],
  ['icons', 'icons'],
  ['list', 'accounts'],
])
const receipts = new WeakMap()
let order = 0

// Merge by event order. Only the most recent successful application minute
// (account lists as a group) is shown, without a per-account activity log.
export function syncReceipts(monitors) {
  const result = {}
  const latest = new Map()
  for (const monitor of monitors) {
    for (const [key, item] of receipts.get(monitor) ?? []) {
      if ((latest.get(key) ?? 0) >= item.order) continue
      latest.set(key, item.order)
      const category = (result[item.group] ??= {})
      if (item.phase === 'application') category.application = item.outcome
      else if (item.phase === 'batch') category.batch = { ...item.counts }
      else if (item.phase === 'appliedAt') category.appliedAt = item.minute
      else category[item.phase] = item.initiator
      if (item.phase === 'finished') category.failed = item.failed
    }
  }
  return result
}

// Keep recent activity in a bounded map. No per-request identifiers are exposed.
export function createNetworkActivity() {
  const rows = new Map()
  const events = new Map()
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
      row = {
        purpose,
        destination,
        path,
        initiator,
        queued: 0,
        inFlight: 0,
        started: 0,
        stopped: 0,
        failed: 0,
      }
      rows.set(key, row)
    }
    const group = syncGroup.get(purpose)
    function note(phase, failed) {
      if (group) events.set(group + '/' + phase, { order: ++order, group, initiator, phase, failed })
    }
    row.queued++
    note('queued')
    let done = false
    return {
      cancel() {
        if (done) return
        done = true
        row.queued--
        row.stopped++
        note('canceled')
      },
      async run(operation) {
        if (done) throw Error('Network operation already settled')
        done = true
        row.queued--
        row.inFlight++
        row.started++
        note('started')
        // Order by actual dispatch. Re-queuing and canceling a previously
        // active row must not overwrite the latest sender.
        rows.delete(key)
        rows.set(key, row)
        let failed = true
        try {
          const result = await operation()
          failed = result instanceof Response && !result.ok
          return result
        } finally {
          if (failed) row.failed++
          note('finished', failed)
          row.inFlight--
        }
      },
    }
  }
  function run(purpose, destination, path, initiator, operation) {
    const entry = queue(purpose, destination, path, initiator)
    return entry ? entry.run(operation) : operation()
  }
  // A complete list may span several HTTP responses. Count the logical
  // application once, after parsing all pages and checking cancellation.
  function accountResult(outcome) {
    if (!['applied', 'invalid', 'unavailable'].includes(outcome)) return
    const group = 'accounts'
    events.set('accounts/application', { order: ++order, group, phase: 'application', outcome })
    if (outcome === 'applied')
      events.set('accounts/appliedAt', {
        order: ++order,
        group,
        phase: 'appliedAt',
        minute: Math.floor(Date.now() / 60000) * 60000,
      })
  }
  // A refresh may fan out here or the caller may refresh accounts in
  // parallel. Publish once all overlapping refreshes settle. Joined or
  // throttled requests add no new outcomes, and pages are never counted.
  let activeBatch
  function accountBatch() {
    const batch = (activeBatch ??= { pending: 0, counts: { applied: 0, invalid: 0, unavailable: 0 } })
    const { counts } = batch
    batch.pending++
    let complete = false
    return {
      accountResult(outcome) {
        if (complete || !Object.hasOwn(counts, outcome)) return
        counts[outcome]++
        accountResult(outcome)
      },
      finish() {
        if (complete) return
        complete = true
        if (--batch.pending) return
        activeBatch = undefined
        if (Object.values(counts).some(Boolean))
          events.set('accounts/batch', { order: ++order, group: 'accounts', phase: 'batch', counts })
      },
    }
  }
  const monitor = {
    accountBatch,
    queue,
    run,
    accountResult,
    snapshot: () => [...rows.values()].reverse().map((row) => ({ ...row })),
  }
  receipts.set(monitor, events)
  return monitor
}
