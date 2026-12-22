import { useLayoutEffect, useState } from 'react'
import { locale, t } from './i18n'
import './token-estimate.css'

// The composer and confirmation can both be visible. Share one local vocabulary
// and keep only request IDs and callbacks while the worker is busy.
type Count = number | null
const pending = new Map<number, (count: Count) => void>()
let counter: Worker | undefined
let sequence = 0
let users = 0

function createCounter() {
  const worker = new Worker(new URL('./token-worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }: MessageEvent<{ id: number; count: Count }>) => {
    pending.get(data.id)?.(data.count)
    pending.delete(data.id)
  }
  worker.onerror = () => {
    if (counter !== worker) return
    worker.terminate()
    counter = undefined
    for (const finish of pending.values()) finish(null)
    pending.clear()
  }
  return worker
}

export function TokenEstimate({ text, compact = false }: { text: string; compact?: boolean }) {
  const prompt = text.trim()
  const [count, setCount] = useState<Count>()
  useLayoutEffect(() => {
    users++
    return () => {
      if (--users === 0) {
        counter?.terminate()
        counter = undefined
      }
    }
  }, [])
  useLayoutEffect(() => {
    setCount(undefined)
    if (!prompt) return
    const id = ++sequence
    const timer = window.setTimeout(
      () => {
        try {
          counter ??= createCounter()
          pending.set(id, setCount)
          counter.postMessage({ id, text: prompt })
        } catch {
          pending.delete(id)
          setCount(null)
        }
      },
      compact ? 220 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      pending.delete(id)
    }
  }, [prompt, compact])

  if (!prompt) return null
  const amount = count?.toLocaleString(locale()) ?? '…'
  const hint = t(
    '按 o200k_base 在本机估算原始任务，未计入系统指令、模型交流和回复。实际用量及费用以服务商为准。',
    'Estimated locally with o200k_base for the prompt alone. Instructions, discussion and replies are excluded. Providers determine actual usage and charges.',
  )
  return (
    <span className="prompt-token-estimate" title={hint} aria-description={hint}>
      {count === null
        ? t('暂无法估算', 'Estimate unavailable')
        : t(
            (compact ? '约 ' : '原始任务约 ') + amount + ' Token',
            (compact ? '≈ ' : 'Prompt ≈ ') + amount + (count === 1 ? ' token' : ' tokens'),
          )}
    </span>
  )
}
