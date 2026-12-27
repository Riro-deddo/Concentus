// Exercise the shipped browser transport with the local service. Stub only
// the providers so this runs without signing in or making a paid request.
const { chromium } = require('playwright-core')
const { join, resolve } = require('node:path')
const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { setTimeout: pause } = require('node:timers/promises')
async function eventually(ready) {
  for (let i = 0; i < 100; i++) {
    if (await ready()) return
    await pause(50)
  }
  assert.fail('Transport did not settle')
}
async function bundle(entry) {
  const { build } = await import('vite')
  // Bundle the same TS source, API helper, and language files the app uses.
  const result = await build({
    logLevel: 'error',
    configFile: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    root: process.cwd(),
    build: {
      lib: { entry: resolve(entry), formats: ['es'], fileName: 'transport' },
      write: false,
      rollupOptions: { output: { codeSplitting: false } },
    },
  })
  return (Array.isArray(result) ? result[0] : result).output.find((o) => o.type === 'chunk' && o.isEntry).code
}
async function main() {
  const { createApp } = await import('../server/http.mjs')
  const source = await bundle('src/taskTransport.ts')
  const workspace = await bundle('src/workspaceRun.ts')
  let inflight = 0,
    peak = 0,
    releaseNow = false
  const started = [],
    stopped = [],
    pending = new Map()
  const app = createApp(
    {
      discover: async () => [{ id: 'codex', status: 'ready', verifiedModels: ['fixture'] }],
      async invoke({ signal, prompt }) {
        prompt = prompt.match(/\bWORKSPACE-\d+\b/)?.[0] ?? prompt
        started.push(prompt)
        if (releaseNow) return 'RESULT:' + prompt
        inflight++
        peak = Math.max(peak, inflight)
        const reply = Promise.withResolvers()
        pending.set(prompt, reply.resolve)
        signal.addEventListener(
          'abort',
          () => {
            stopped.push(prompt)
            reply.reject(signal.reason)
          },
          { once: true },
        )
        try {
          return await reply.promise
        } finally {
          pending.delete(prompt)
          inflight--
        }
      },
    },
    undefined,
    { resources: () => ({ cores: 6, freeBytes: 8 * 1024 ** 3 }) },
  )
  const browser = await chromium.launch({ channel: 'chrome' })
  const errors = []
  let root
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const origin = 'http://127.0.0.1:' + app.address().port
    const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en-US' })
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(10000)
    await page.route(origin + '/harness', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Scheduling</title>' }),
    )
    await page.goto(origin + '/harness')
    await page.evaluate(async (source) => {
      const { taskTransport } = await import(
        URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
      )
      window.transport = taskTransport
      window.records = {}
      window.test = async (i) => {
        const id = crypto.randomUUID(),
          controller = new AbortController()
        const who = 'TASK' + i
        const obj = (records[who] = { log: [], controller, output: '' })
        try {
          const out = await taskTransport(
            'run',
            { prompt: who, mode: 'single', steps: [{ provider: i % 2 ? 'codex' : 'agy' }] },
            controller.signal,
            id,
            (row) => obj.log.push(row),
          )
          obj.output = await out.text()
        } catch (e) {
          obj.error = e.message
        }
        obj.done = true
      }
    }, source)
    const get = (path, body) =>
      fetch(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { origin, 'X-Local-Client': '1', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }).then((x) => x.json())
    await get('concurrency', { limit: 3 })
    await page.evaluate(() => {
      for (let i = 0; i < 12; i++) void test(i)
    })
    await page.waitForFunction(() => Object.values(records).every((r) => r.log.length))
    assert.deepEqual(await get('concurrency'), {
      limit: 3,
      capacity: 3,
      running: 3,
      queued: 9,
      waiting: 0,
      total: 12,
    })
    assert.equal(peak, 3)
    const cancelA = started[0],
      cancelB = 'TASK' + Array.from({ length: 12 }, (_, i) => i).find((i) => !started.includes('TASK' + i))
    await page.evaluate(
      ([a, b]) => {
        records[a].controller.abort()
        records[b].controller.abort()
      },
      [cancelA, cancelB],
    )
    await page.waitForFunction(([a, b]) => records[a].done && records[b].done, [cancelA, cancelB])
    await eventually(async () => started.length >= 4 && (await get('concurrency')).total === 10)
    assert.equal(started.length, 4)
    assert.ok(stopped.includes(cancelA))
    assert.ok(!started.includes(cancelB))
    releaseNow = true
    for (const [name, resolve] of pending) resolve('RESULT:' + name)
    await page.waitForFunction(() => Object.values(records).every((r) => r.done))
    const states = await page.evaluate(() => JSON.parse(JSON.stringify(records)))
    for (const [i, r] of Object.entries(states)) {
      if ([cancelA, cancelB].includes(i)) assert.ok(r.error)
      else {
        assert.ok(!r.error)
        assert.deepEqual(JSON.parse(r.output.trim().split('\n').at(-1)), { finished: true })
        assert.ok(r.output.includes('"RESULT:' + i + '"'))
      }
    }
    assert.equal((await get('concurrency')).total, 0)
    assert.equal(started.length, 11)
    console.log(
      'PASS 12 active channels, peak 3, one queued cancellation and one active cancellation; 10 separate outputs',
    )
    releaseNow = false
    const before = started.length
    await page.evaluate(async () => {
      const real = window.fetch
      window.fetch = (url, init) => {
        if (url === '/api/run') {
          const { taskRunId, taskChannel, ...plain } = JSON.parse(init.body)
          return real(url, { ...init, body: JSON.stringify(plain) })
        }
        return real(url, init)
      }
      window.stopOld = new AbortController()
      const response = await transport(
        'run',
        { mode: 'single', prompt: 'old-reply', steps: [{ provider: 'codex' }] },
        stopOld.signal,
        crypto.randomUUID(),
        () => {},
      )
      window.fetch = real
      if (!response.headers.get('content-type').includes('application/x-ndjson'))
        throw Error('wrong protocol')
      const reader = response.body.getReader()
      await reader.read()
      stopOld.abort()
      let cancelled = false
      try {
        await reader.read()
      } catch (e) {
        cancelled = e.name === 'AbortError'
      }
      if (!cancelled) throw Error('old stream not aborted')
    })
    await eventually(() => stopped.includes('old-reply'))
    assert.equal(started.length, before + 1)
    console.log('PASS a prior service returns an NDJSON stream, stop cancels provider, one dispatch only')
    // Lose responses *after* the service has accepted the poll. Only these
    // polls may be replayed. Other endpoints and old servers are never retried.
    const beforeLoss = started.length
    await page.evaluate(() => {
      const real = window.fetch
      window.restore = () => {
        window.fetch = real
      }
      const map = new Map()
      window.loss = {}
      window.changes = []
      const overlap = Promise.withResolvers()
      addEventListener('concentus:task-retry', ({ detail }) => {
        if (Object.keys(detail).join() !== 'count') throw Error('unexpected event data')
        changes.push(detail.count)
        if (detail.count === 2) {
          records.TASK201.controller.abort()
          overlap.resolve()
        }
      })
      window.fetch = async (url, init) => {
        if (url !== '/api/run' && url !== '/api/task-events') return real(url, init)
        const body = JSON.parse(init.body)
        if (url === '/api/run') {
          const n = Number(body.prompt.slice(4))
          if (loss[n]) throw Error('duplicate registration')
          const reply = await real(url, init)
          if (!reply.ok) throw Error('unexpected failure')
          map.set(body.taskChannel, n)
          loss[n] = { reads: 0, finals: 0 }
          if (n === 202) return Response.json({ accepted: true })
          if (n === 203) {
            // The replacement service knows nothing about this channel.
            await real('/api/task-cancel', { ...init, body: JSON.stringify({ channel: body.taskChannel }) })
          }
          if (n === 205) return new Response('')
          return reply
        }
        const n = map.get(body.channel)
        if (!n) return real(url, init)
        const row = loss[n]
        row.reads++
        if (n === 200 && row.reads === 2) await overlap.promise
        const reply = await real(url, init)
        if (n === 203) return reply
        if (n === 204 || row.reads === 1) {
          await reply.text()
          throw new TypeError('lost response')
        }
        if (n === 200) {
          const batch = await reply.clone().json()
          if (batch.acknowledged) row.retired = true
          if (batch.finished) {
            row.finals++
            if (row.finals === 1) return new Response('{')
            if (row.finals === 2) return Response.json(row.first)
            if (row.finals === 3) return Response.json({ ...batch, lines: '' })
          }
          if (batch.cursor) {
            row.first ??= batch
            row.expected = (row.expected ?? '') + batch.lines
          }
        }
        return reply
      }
      void test(200)
      void test(201)
    })
    await page.waitForFunction(() => records.TASK200.log.length && records.TASK201.done)
    await eventually(() => stopped.includes('TASK201'))
    assert.deepEqual(await page.evaluate(() => changes), [1, 2, 1, 0])
    assert.equal(started.length, beforeLoss + 2)
    assert(!stopped.includes('TASK200'))
    pending.get('TASK200')('one final answer')
    await page.waitForFunction(() => records.TASK200.done && loss[200].retired)
    const result = await page.evaluate(() => ({
      record: records.TASK200,
      observations: loss[200],
      counts: changes,
    }))
    assert.equal(result.record.error, undefined)
    assert.equal(result.observations.finals, 4)
    assert.equal(result.record.output, result.observations.expected)
    assert.equal(result.record.output.split('one final answer').length, 2)
    assert.deepEqual(result.counts, [1, 2, 1, 0, 1, 0])
    console.log(
      'PASS transient read loss, replayed terminal batch, cancellation during backoff, aggregate recovery count',
    )
    await page.evaluate(() => Promise.all([202, 203, 204, 205].map(test)))
    const failures = await page.evaluate(() => {
      restore()
      return {
        reads: [202, 203, 204, 205].map((n) => loss[n].reads),
        errors: [202, 203, 204, 205].map((n) => records['TASK' + n].error),
        counts: changes,
      }
    })
    assert.deepEqual(failures.reads, [1, 1, 5, 0])
    assert.ok(failures.errors.every(Boolean))
    assert.deepEqual(failures.counts, [1, 2, 1, 0, 1, 0, 1, 0])
    await eventually(async () => (await get('concurrency')).total === 0)
    assert.deepEqual(started.slice(beforeLoss).sort(), ['TASK200', 'TASK201', 'TASK202', 'TASK204'])
    console.log(
      'PASS bounded outage, missing channel, old polling service and interrupted registration, no resubmission',
    )
    root = await realpath(await mkdtemp(join(tmpdir(), 'Concentus browser queue ')))
    await writeFile(join(root, 'index.js'), 'export const original = true')
    const plans = []
    for (let i = 0; i < 8; i++) {
      const { id } = await get('workspace', { action: 'open', path: root, language: 'en' })
      const task = {
        id,
        prompt: 'WORKSPACE-' + i,
        paths: ['index.js'],
        mode: 'read',
        language: 'en',
        speed: 'balanced',
        context: { mode: 'smart' },
        limits: { calls: 1 },
        steps: [{ provider: 'codex', model: 'fixture' }],
      }
      const { stamp } = await get('workspace', { ...task, action: 'preview' })
      assert.ok(stamp)
      plans.push({ ...task, stamp })
    }
    const baseline = started.length
    await page.evaluate(
      async ([module, plans]) => {
        const { runWorkspace } = await import(
          URL.createObjectURL(new Blob([module], { type: 'text/javascript' }))
        )
        window.sessions = plans.map((plan) => {
          const row = { positions: [], progress: [] }
          void runWorkspace(
            { ...plan, requestId: crypto.randomUUID() },
            new AbortController().signal,
            (event) => row.progress.push(event.status),
            (budget) => (row.budget = budget),
            (position) => row.positions.push(position),
          ).then(
            (result) => (row.result = result),
            (error) => (row.error = error.message),
          )
          return row
        })
      },
      [workspace, plans],
    )
    await eventually(async () => started.length === baseline + 3 && (await get('concurrency')).queued === 5)
    await page.waitForFunction(() => sessions.filter((row) => row.positions.at(-1) > 0).length === 5)
    // Even eight simultaneous workspace submissions must leave room for a
    // regular task's status and cancellation on a six-connection browser.
    await page.evaluate(() => void test(100))
    await page.waitForFunction(() => records.TASK100.log.at(-1)?.state === 'queued')
    await page.evaluate(() => records.TASK100.controller.abort())
    await eventually(async () => (await get('concurrency')).total === 8)
    releaseNow = true
    for (const [name, resolve] of pending) resolve('RESULT:' + name)
    await page.waitForFunction(() => sessions.every((row) => row.result || row.error))
    const work = await page.evaluate(() => sessions)
    for (const [i, row] of work.entries()) {
      assert.equal(row.error, undefined)
      assert.ok(row.progress.includes('done'))
      assert.equal(row.result.budget.calls, 1)
      assert.equal(row.result.summary, 'RESULT:WORKSPACE-' + i)
    }
    assert.equal((await get('concurrency')).total, 0)
    assert.equal(started.length, baseline + 8)
    releaseNow = false
    console.log(
      'PASS eight workspace sessions, ordinary task control, isolated progress, budgets and results',
    )
    await page.evaluate(() => {
      for (let i = 20; i < 30; i++) void test(i)
    })
    await page.waitForFunction(() =>
      Array.from({ length: 10 }, (_, i) => records['TASK' + (i + 20)]).every((x) => x.log.length > 0),
    )
    const beforeReload = started.length
    await page.reload()
    await eventually(async () => (await get('concurrency')).total === 0)
    assert.deepEqual(errors, [])
    assert.equal(started.length, beforeReload)
    console.log('PASS reload stops running and queued tasks, no active jobs left')
  } finally {
    await browser.close()
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
