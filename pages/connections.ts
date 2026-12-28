import { useEffect, useMemo, useRef, useState } from 'react'
import { isUnauthorized, type Connection, type Model } from './api.mjs'
import { forget, forgetAll, remember, restore } from './remember.mjs'
import type { Lang } from './engine.mjs'
import type { Draft } from './draft'
import { clearSetup, hash, readSetup } from './setup'

export type Route = { id: string; conn: Connection; model: Model }
export type Source = { conn: Connection; prefix: string; manual: boolean; time: number; saved: boolean }
type Notice = 'storage' | 'offline' | 'expired' | 'erase' | 'setup' | 'unreadable'
async function fetchSource(conn: Connection, signal: AbortSignal, saved: boolean): Promise<Source> {
  const prefix = 'api:' + (await hash(conn.baseURL)).slice(0, 16) + ':'
  await conn.refresh(signal)
  signal.throwIfAborted()
  return { conn, prefix, manual: conn.manual, time: Date.now(), saved }
}
export function useDirectory(lang: Lang, resume: (d: Draft) => void) {
  const [sources, set] = useState<Source[]>([])
  const [busy, busySet] = useState(false)
  const [recovering, recoveringSet] = useState(true)
  const [notice, warn] = useState<Notice>()
  const [error, showError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  const alive = useRef(new Set<Connection>())
  const routes = useMemo(() => {
    const routes = new Map<string, Route>()
    for (const { prefix, conn } of sources)
      for (const model of conn.models) {
        const id = prefix + model.id
        routes.set(id, { id, conn, model })
      }
    return routes
  }, [sources])
  function cancel() {
    if (recovering) return
    request.current?.abort()
    request.current = undefined
    busySet(false)
  }
  function drop(conn: Connection) {
    if (!alive.current.delete(conn)) return
    conn.dispose()
    set((prev) => prev.filter((s) => s.conn !== conn))
    showError('')
  }
  async function erase(baseURL: string) {
    clearSetup()
    await forget(baseURL).catch(() => warn('erase'))
  }
  function remove(source: Source) {
    drop(source.conn)
    if (source.saved) void erase(source.conn.baseURL)
  }
  function rejected(conn: Connection, error: unknown) {
    if (!isUnauthorized(error) || !alive.current.has(conn)) return
    const saved = sources.some((s) => s.conn === conn && s.saved)
    drop(conn)
    warn('expired')
    if (saved) void erase(conn.baseURL)
  }
  async function reset() {
    try {
      await forgetAll()
      clearSetup()
      set((prev) => prev.map((s) => ({ ...s, saved: false })))
      warn(undefined)
    } catch {
      warn('erase')
    }
  }
  async function reconnect() {
    if (request.current) return
    const run = new AbortController()
    request.current = run
    recoveringSet(true)
    showError('')
    const pending = new Set<Connection>()
    try {
      let problem: Notice | undefined
      const stored = await restore(lang, () => {
        problem = 'unreadable'
      })
      stored.forEach((conn) => pending.add(conn))
      run.signal.throwIfAborted()
      const recovered: Source[] = []
      const results = await Promise.allSettled(
        stored
          .filter((c) => !sources.some((s) => s.conn.baseURL === c.baseURL))
          .map(async (conn) => {
            try {
              return await fetchSource(conn, run.signal, true)
            } catch (e) {
              if (!run.signal.aborted && isUnauthorized(e)) {
                problem ??= 'expired'
                clearSetup()
                await forget(conn.baseURL).catch(() => {
                  problem = 'erase'
                })
              } else if (problem !== 'erase') problem = 'offline'
              throw e
            }
          }),
      )
      run.signal.throwIfAborted()
      for (const r of results)
        if (r.status === 'fulfilled') {
          pending.delete(r.value.conn)
          alive.current.add(r.value.conn)
          recovered.push(r.value)
        }
      if (recovered.length) {
        set((prev) => [...prev, ...recovered])
        const draft = await readSetup([...sources, ...recovered]).catch(() => {
          problem ??= 'setup'
        })
        if (draft && !run.signal.aborted) resume(draft)
      } else if (!stored.length && !problem) clearSetup()
      if (!run.signal.aborted) warn(problem)
    } catch {
      if (!run.signal.aborted) warn('unreadable')
    } finally {
      pending.forEach((conn) => conn.dispose())
      if (request.current === run) {
        request.current = undefined
        recoveringSet(false)
      }
    }
  }
  async function load(
    factory: (signal: AbortSignal) => Promise<Connection> | Connection,
    persist = false,
    replace?: Source,
  ) {
    if (request.current) return false
    const run = new AbortController()
    request.current = run
    busySet(true)
    showError('')
    let conn: Connection | undefined
    try {
      conn = await factory(run.signal)
      if (!replace && sources.some((s) => s.conn.baseURL === conn!.baseURL)) throw Error('duplicate')
      run.signal.throwIfAborted()
      const source = await fetchSource(conn, run.signal, replace?.saved ?? false)
      if (replace && !alive.current.has(conn)) return false
      if (persist && !replace) {
        try {
          await remember(conn)
          if (run.signal.aborted) {
            conn.dispose()
            await erase(conn.baseURL)
            return false
          }
          source.saved = true
          warn(undefined)
        } catch {
          warn('storage')
        }
      }
      run.signal.throwIfAborted()
      alive.current.add(conn)
      set((prev) =>
        replace ? prev.map((old) => (old.conn === replace.conn ? source : old)) : [...prev, source],
      )
      return true
    } catch (e) {
      if (!replace) conn?.dispose()
      else if (!run.signal.aborted) {
        if (isUnauthorized(e)) rejected(replace.conn, e)
        else
          set((prev) => prev.map((old) => (old.conn === replace.conn ? { ...old, time: Date.now() } : old)))
      }
      if (!run.signal.aborted) showError(e instanceof Error ? e.message : 'failed')
      return false
    } finally {
      if (request.current === run) cancel()
    }
  }
  function sync(source: Source) {
    return load(() => source.conn, false, source)
  }
  useEffect(() => {
    const stale = () => {
      if (document.hidden || request.current) return
      const oldest = sources
        .filter((s) => !s.manual && Date.now() - s.time >= 30 * 60 * 1000)
        .sort((a, b) => a.time - b.time)[0]
      if (oldest) void sync(oldest)
    }
    const interval = setInterval(stale, 60 * 1000)
    document.addEventListener('visibilitychange', stale)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', stale)
    }
  }, [sources])
  useEffect(() => {
    void reconnect()
    return () => {
      request.current?.abort()
      for (const c of alive.current) c.dispose()
    }
  }, [])
  return {
    sources,
    routes,
    busy: busy || recovering,
    recovering,
    notice,
    warn,
    error,
    showError,
    load,
    cancel,
    remove,
    sync,
    reconnect,
    reset,
    rejected,
  }
}
export type Directory = ReturnType<typeof useDirectory>
