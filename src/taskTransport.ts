import { api } from './data'
import { t } from './i18n'

type Scheduling = { state: 'queued' | 'running' | 'waiting'; position: number }
type Receipt = { channel: string; received?: number; cursor?: number }
type Batch = {
  scheduling: Scheduling
  lines: string
  finished: boolean
  offer?: number
  cursor?: number
  length?: number
}

const delays = [150, 400, 900, 1800]
let recovering = 0
function retryCount(delta: number) {
  recovering += delta
  window.dispatchEvent(new CustomEvent('concentus:task-retry', { detail: { count: recovering } }))
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

function retryable(error: unknown) {
  const status = (error as { status?: number } | undefined)?.status
  if (status) return [408, 502, 503, 504].includes(status)
  return (
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    (error instanceof DOMException && error.name === 'TimeoutError')
  )
}

const interrupted = () => Error(t('服务连接已中断。', 'Connection to the local service was interrupted.'))

// Only re-read an acknowledged protocol's transient output. Never retry a
// registration, a provider call, an approval, a website reply or a write.
async function readBatch(receipt: Receipt, stopped: AbortSignal): Promise<Batch> {
  const replay = receipt.cursor !== undefined
  let deadline = 0
  try {
    for (let attempt = 0; ; attempt++) {
      stopped.throwIfAborted()
      const remaining = deadline ? Math.ceil(deadline - performance.now()) : 8000
      if (remaining <= 0) throw interrupted()
      try {
        const signal = replay ? AbortSignal.any([stopped, AbortSignal.timeout(remaining)]) : stopped
        const page = await api('task-events', receipt, signal)
        const batch: Batch = await page.json()
        stopped.throwIfAborted()
        if (typeof batch?.lines !== 'string' || !batch.scheduling || typeof batch.finished !== 'boolean')
          throw new TypeError()
        if (
          receipt.cursor !== undefined &&
          (batch.cursor !== receipt.cursor + 1 || batch.length !== batch.lines.length)
        )
          throw new TypeError()
        return batch
      } catch (error) {
        stopped.throwIfAborted()
        if (!replay || !retryable(error)) throw error
        const wait = delays[attempt]
        if (!deadline) {
          deadline = performance.now() + 5500
          retryCount(1)
        }
        if (wait === undefined || performance.now() + wait >= deadline) throw interrupted()
        await delay(wait, stopped)
      }
    }
  } finally {
    if (deadline) retryCount(-1)
  }
}

// One private, transient channel per request, including individual legs of
// mixed web relays. Keep the old NDJSON reader and its cancellation semantics.
export async function taskTransport(
  path: string,
  body: object,
  signal: AbortSignal,
  id: string,
  schedule: (state: Scheduling) => void,
): Promise<Response> {
  const channel = crypto.randomUUID()
  const controller = new AbortController()
  const stopped = controller.signal
  const receipt: Receipt = { channel }
  function cleanup() {
    signal.removeEventListener('abort', cancel)
    window.removeEventListener('pagehide', cancel)
  }
  function release(endpoint: 'task-cancel' | 'task-events') {
    // A reload / closed tab cannot wait for a response. The service also
    // expires a lost reader independently, even if keepalive is unavailable.
    void fetch('/api/' + endpoint, {
      method: 'POST',
      keepalive: true,
      headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(receipt),
    }).catch(() => {})
  }
  function cancel() {
    if (stopped.aborted) return
    controller.abort()
    cleanup()
    release('task-cancel')
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  window.addEventListener('pagehide', cancel, { once: true })
  try {
    // Preserve direct cancellation on a legacy response even after cleanup(),
    // and stop the initial handshake if this page disappears before it returns.
    const reply = await api(
      path,
      { ...body, taskRunId: id, taskChannel: channel },
      AbortSignal.any([signal, stopped]),
    )
    // An already open client may encounter the previous service after rollback.
    // Consume its original stream, never resubmit or duplicate the task.
    if (reply.headers.get('content-type')?.includes('application/x-ndjson')) {
      cleanup()
      return reply
    }
    const registration = await reply.json()
    if (registration.accepted !== true) throw interrupted()
    if (registration.replay === 1) receipt.cursor = 0
    const encoder = new TextEncoder()
    let last: Scheduling | undefined
    const stream = new ReadableStream<Uint8Array>({
      async pull(output) {
        try {
          while (true) {
            const { scheduling, lines, finished, offer, cursor } = await readBatch(receipt, stopped)
            stopped.throwIfAborted()
            receipt.received = offer
            if (receipt.cursor !== undefined) receipt.cursor = cursor
            if (!finished && (last?.state !== scheduling.state || last?.position !== scheduling.position)) {
              schedule(scheduling)
              last = scheduling
            }
            if (lines) output.enqueue(encoder.encode(lines))
            if (finished) {
              cleanup()
              if (receipt.cursor !== undefined) release('task-events')
              output.close()
              return
            }
            if (lines) return
          }
        } catch (error) {
          cancel()
          // After an interrupted workspace operation the client reconciles
          // its receipt. It must never dispatch the request a second time.
          if (path === 'workspace' && !signal.aborted) throw new TypeError(interrupted().message)
          if ((error as { status?: number })?.status === 409)
            throw Error(t('任务已结束，请检查执行记录。', 'This task ended. Check its execution log.'))
          throw error
        }
      },
      cancel,
    })
    return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } })
  } catch (error) {
    cancel()
    throw error
  }
}
