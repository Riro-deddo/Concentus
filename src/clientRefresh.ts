import type { Client } from './data'

const ids = ['codex', 'agy', 'claude', 'qwencli', 'gemini', 'ollama'] as const
type Reason = 'manual' | 'return' | 'normal' | 'change'
type Outcome = 'running' | 'applied' | 'stale' | 'failed'
type Issue = 'unavailable' | 'unknown' | 'timeout'
type Result = {
  id: (typeof ids)[number]
  status: 'ready' | 'login' | 'installed' | 'missing'
  attempts: number
  elapsedMs: number
  issue?: Issue
  retryCause?: Issue
}
type Scan = { id: number; reason: Reason; outcome: Outcome; elapsedMs: number; clients: Result[] }
export type LastScan = { at?: number; clients: Pick<Result, 'id' | 'status'>[] }
export function lastScan(rows: Client[]): LastScan {
  return {
    at: Date.now(),
    clients: ids.flatMap((id) => {
      const status = rows.find((c) => c.id === id)?.status
      return status === 'ready' || status === 'login' || status === 'installed' || status === 'missing'
        ? [{ id, status }]
        : []
    }),
  }
}
const history: Scan[] = []
const issue = (value: unknown) =>
  value === 'timeout' || value === 'unknown' || value === 'unavailable' ? value : undefined
const duration = (ms: number) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0)
// Keep only built-in IDs, bounded counts and enums. Never copy a provider
// object, account label, error text, command output or model identifier here.
export function scanTrace(): Scan[] {
  return structuredClone(history)
}
declare global {
  interface Window {
    concentusScanTrace?: typeof scanTrace
  }
}
window.concentusScanTrace = scanTrace
export function startScan(id: number, reason: Reason) {
  const start = performance.now()
  const trace: Scan = { id, reason, outcome: 'running', elapsedMs: 0, clients: [] }
  history.push(trace)
  if (history.length > 20) history.shift()
  function record(row: Client, live = false) {
    const id = ids.find((value) => row.id === value)
    const status = row.status
    if (!id || !(status === 'ready' || status === 'login' || status === 'installed' || status === 'missing'))
      return
    const data: Result = {
      id,
      status,
      attempts: live ? (row.probeAttempts === 2 ? 2 : 1) : 0,
      elapsedMs: live ? duration(row.probeMs ?? performance.now() - start) : 0,
      issue: issue(row.probeReason),
      retryCause: live ? issue(row.previousProbe) : undefined,
    }
    const i = trace.clients.findIndex((c) => c.id === id)
    if (i === -1) trace.clients.push(data)
    else if (live) trace.clients[i] = data
    else Object.assign(trace.clients[i], { status, issue: data.issue })
  }
  return {
    record,
    finish(outcome: Outcome) {
      trace.elapsedMs = duration(performance.now() - start)
      trace.outcome = outcome
    },
  }
}

// Response negotiation keeps old local services and plain JSON clients working.
export class UnsupportedRefresh extends Error {}
export class ScanFailed extends Error {}

export async function fetchClients(
  force: boolean,
  manual: boolean,
  progress: (row: Client) => void,
  client?: Client['id'],
) {
  if (client && !force) throw new UnsupportedRefresh()
  const response = await fetch(force ? '/api/clients/refresh' : '/api/clients', {
    method: force ? 'POST' : 'GET',
    headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: force ? JSON.stringify(client ? { client } : { accounts: manual }) : undefined,
    signal: AbortSignal.timeout(60000),
  })
  if (force && [400, 404, 405].includes(response.status)) throw new UnsupportedRefresh()
  if (response.status === 503) throw new ScanFailed()
  if (!response.ok) throw Error('Client scan unavailable')
  if (!response.headers.get('content-type')?.includes('ndjson')) return response.json()
  if (!response.body) throw Error('No scan result')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let raw = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      raw += decoder.decode(value, { stream: !done })
      const lines = raw.split('\n')
      raw = lines.pop()!
      for (const line of lines) {
        if (!line) continue
        const event = JSON.parse(line)
        if (Array.isArray(event.clients)) return event
        if (!event.client) throw new ScanFailed()
        progress(event.client)
      }
      if (done) throw Error('Scan interrupted')
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}
