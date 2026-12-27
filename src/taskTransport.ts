import { api } from './data'
import { t } from './i18n'

type Scheduling = { state: 'queued' | 'running' | 'waiting'; position: number }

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
  const receipt: { channel: string; received?: number } = { channel }
  function cleanup() {
    signal.removeEventListener('abort', cancel)
    window.removeEventListener('pagehide', cancel)
  }
  function cancel() {
    if (stopped.aborted) return
    controller.abort()
    cleanup()
    // A reload / closed tab cannot wait for a response. The service also
    // expires a lost reader independently, even if keepalive is unavailable.
    void fetch('/api/task-cancel', {
      method: 'POST',
      keepalive: true,
      headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(receipt),
    }).catch(() => {})
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  window.addEventListener('pagehide', cancel, { once: true })
  const interrupted = () => Error(t('服务连接已中断。', 'Connection to the local service was interrupted.'))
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
    if ((await reply.json()).accepted !== true) throw interrupted()
    const encoder = new TextEncoder()
    let last: Scheduling | undefined
    const stream = new ReadableStream<Uint8Array>({
      async pull(output) {
        try {
          while (true) {
            const page = await api('task-events', receipt, stopped)
            const { scheduling, lines, finished, offer } = await page.json()
            stopped.throwIfAborted()
            if (typeof lines !== 'string' || !scheduling) throw interrupted()
            receipt.received = offer
            if (!finished && (last?.state !== scheduling.state || last?.position !== scheduling.position)) {
              schedule(scheduling)
              last = scheduling
            }
            if (lines) output.enqueue(encoder.encode(lines))
            if (finished) {
              cleanup()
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
