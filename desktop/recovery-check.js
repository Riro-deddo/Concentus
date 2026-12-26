// Disposable offline WebView2 and WebKit profiles only. The native host keeps
// independent evidence of completed work across all three launches. On the
// first interruption only, replay an older, observed localStorage mirror.

// Use the same loopback quote contract in WebView2 and WebKit. Exact draft
// equality catches a leaked port, host, path or query as well as altered text.
async function checkPrivateQuote(text) {
  const find = (selector) => document.querySelector(selector)
  const delay = () => new Promise((resolve) => setTimeout(resolve, 50))
  for (let i = 0; i < 150 && !find('dialog[open] .browser-quote'); i++) await delay()
  const draft = find('.composer textarea')
  const label = find('.quote-host')?.textContent
  const source =
    label === '已隐藏来源地址' ? '网页摘录' : label === 'Source address hidden' ? 'Web excerpt' : ''
  if (!source || !draft || draft.value || find('.quote-text')?.value !== text) return false
  const apply = find('.quote-apply')
  if (!apply || apply.disabled) return false
  apply.click()
  for (let i = 0; i < 50 && (!draft.value || find('dialog[open]')); i++) await delay()
  if (draft.value !== source + '\n> ' + text || find('[data-task-active]') || find('dialog[open]'))
    return false
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(draft, '')
  draft.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

// Test only the transport here. Workspace authorization and file lookup use
// real temporary project directories in check-planning.cjs.
function installLauncherFixture() {
  if (window.concentusHomeFiles) return false
  const paths = ['docs/计划-a.md', 'docs/计划-b.md']
  let revision = 'first:list'
  window.concentusHomeFiles = (since) => ({
    paths: since === revision ? [] : paths,
    truncated: true,
    revision,
  })
  const receive = (event) => {
    event.stopImmediatePropagation()
    const { action, value, revision: stamp } = event.detail
    window.launcherVerified = action === 'file' && value === paths[1] && stamp === revision
    revision = 'second:list'
  }
  window.addEventListener('concentus:home', receive, { capture: true, once: true })
  return true
}

async function checkLauncher() {
  const input = document.querySelector('#query')
  const form = document.querySelector('#lookup')
  const current = () => document.querySelector('#results [aria-selected=true]')
  const pause = () => new Promise((resolve) => setTimeout(resolve, 50))
  if (!input || !form || !document.querySelector('#project')) return false
  window.homeFocus()
  input.value = '计划'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  for (let i = 0; i < 80 && !current(); i++) await pause()
  if (!current()?.textContent.includes('计划-a.md')) return false
  input.dispatchEvent(new Event('compositionstart'))
  form.requestSubmit()
  input.dispatchEvent(new Event('compositionend'))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  if (!current()?.textContent.includes('计划-b.md')) return false
  form.requestSubmit()
  // The workspace fixture switches projects on the first message. Both
  // projects have the same relative paths, but selection must be reset.
  for (let i = 0; i < 80 && current(); i++) {
    await pause()
    window.homeFocus()
  }
  if (current() || !document.querySelector('#error')?.textContent) return false
  document.querySelector('#clear').click()
  // Return through the actual side-chat control before the native quote check.
  // WebView2 can dispatch a target listener before the capture listener.
  document.querySelector('[data-action=chat]').click()
  return true
}

function finishLauncherFixture() {
  const verified = window.launcherVerified === true
  delete window.launcherVerified
  delete window.concentusHomeFiles
  return verified
}

async function checkRecovery(
  again,
  root,
  inspectClient = false,
  prior = '',
  finish = false,
  refreshed = false,
) {
  const query = (selector) => document.querySelector(selector)
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const historyKey = 'concentus:history:v1'
  const history = () => JSON.parse(localStorage.getItem(historyKey) || '[]')
  const note = 'Keep task state local to this project.'
  const draft = 'Unsent project A task across a restart.'
  const prompt = 'Plan a weekend book club.'
  const decision = 'Keep the Saturday time slot. 周六保留原时段。'
  function assert(value, detail) {
    if (!value) throw Error(detail)
  }
  function evidence(run) {
    const rows = run.results.flatMap((row, index) =>
      row.status === 'done' ? [{ index, output: row.output }] : [],
    )
    assert(run.id && rows.length && rows.every((row) => row.output), 'empty checkpoint evidence')
    return { id: run.id, rows }
  }
  function verify(run, expected, carried) {
    const stage = carried ? 'after resume' : 'after restart'
    assert(run.demo && run.prompt === prompt, 'changed task ' + stage)
    assert(carried ? run.id !== expected.id : run.id === expected.id, 'wrong task ID ' + stage)
    assert(expected.rows.length, 'missing pre-exit evidence')
    for (const { index, output } of expected.rows) {
      const row = run.results[index]
      const label = 'step ' + index + ' ' + stage
      assert(row?.status === 'done', label + ' is ' + (row?.status ?? 'missing'))
      assert(row.output === output, label + ' has changed content')
      if (carried) assert(row.carried, label + ' was recomputed')
    }
    if (carried) {
      const source = history().find((item) => item.id === expected.id)
      assert(source?.resumedBy === run.id, 'missing continuation link')
    }
  }
  async function wait(read, label, timeout = 15000) {
    const deadline = Date.now() + timeout
    do {
      const result = read()
      if (result) return result
      await pause(40)
    } while (Date.now() < deadline)
    throw Error('timeout waiting for ' + label)
  }
  function element(selector) {
    return wait(() => query(selector), selector)
  }
  async function click(selector) {
    const button = await wait(() => {
      const el = query(selector)
      if (el && !el.disabled) return el
    }, selector)
    button.click()
  }
  async function checkComparison(run) {
    const start = run.team ? 1 : 0
    const left = run.results[start].output
    const right = run.results[start + 1].output
    assert(left && right && left !== right, 'expected distinct completed proposals')
    const before = JSON.stringify(history().map(evidence))
    const panel = 'dialog[open] .answer-diff'
    const originals = (a, b) => {
      const texts = document.querySelectorAll(panel + ' .diff-source pre')
      return texts.length === 2 && texts[0].textContent === a && texts[1].textContent === b
    }
    await click('.chat-latest > .chat-activity .result-summary > button[aria-haspopup="dialog"]')
    await element(panel + ' .diff-pair')
    // The two demo proposals may be unrelated. In that case the comparison
    // opens directly on the originals, without inventing an alignment.
    if (query(panel + ' .diff-modes')) {
      await element(panel + ' .diff-row[aria-current="true"]')
      await click(panel + ' .diff-modes button:last-child')
    }
    await wait(() => originals(left, right), 'comparison originals')
    await click(panel + ' .diff-pair > button')
    await wait(() => originals(right, left), 'swapped originals')
    await click('dialog[open] .dialog-inner > .line > button.icon')
    await wait(() => !query('dialog[open]'), 'comparison closing')
    assert(JSON.stringify(history().map(evidence)) === before, 'comparison altered saved answers')
  }
  async function checkOfflineImage() {
    // A cross-version recovery test also runs this script with v0.31.1,
    // whose text-only paperclip predates the attachment picker.
    const add = await element('.task-home .attach-text')
    if (!add.classList.contains('add-material')) return
    add.click()
    const input = await element('dialog[open] .material-panel input[type=file]')
    const canvas = document.createElement('canvas')
    canvas.width = 540
    canvas.height = 120
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'
    ctx.font = 'bold 54px Arial, sans-serif'
    ctx.fillText('WELCOME 2026', 20, 80)
    const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    const transfer = new DataTransfer()
    transfer.items.add(new File([image], 'screen.png', { type: 'image/png' }))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    const text = await wait(
      () => {
        const issue = query('dialog[open] .material-panel .error')
        if (issue) throw Error('Local OCR failed: ' + issue.textContent)
        return query('dialog[open] .material-entry textarea')?.value
      },
      'local PNG recognition',
      30000,
    )
    assert(/WELCOME2026/i.test(text.replace(/\s/g, '')), 'wrong PNG text')
    await click('dialog[open] .dialog-inner > .line > button.icon')
    await wait(() => !query('dialog[open]'), 'closing image preview')
    assert(!query('.task-home .material-card'), 'image persisted after cancellation')
  }
  function type(field, value) {
    const prototype =
      field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  async function open(name) {
    if (query('.ws-title')) {
      const switchFolder = await wait(
        () =>
          Array.from(document.querySelectorAll('.ws-title > button')).find(
            (button) => !button.disabled && /^(切换目录|Switch folder)$/.test(button.textContent.trim()),
          ),
        'Switch folder action',
      )
      switchFolder.click()
    }
    type(await element('.ws-open input'), root + '/' + name)
    await pause(100)
    await click('.ws-open .ws-row button')
    await wait(() => query('.ws-title h1')?.textContent === name && !query('.ws-open'), name)
    await click('button.ws-memory-toggle')
    return element('#project-notes')
  }
  try {
    await element('.service .on')
    // A cross-version test can start on a previous build. Check the new
    // sidebar after the first relaunch, inside WebView2 or WKWebView.
    if (again) {
      const mark = await element('.wordmark .chorus')
      const ribbons = mark.querySelectorAll('path')
      assert(ribbons.length === 3, 'missing Chorus ribbons')
      const animate = matchMedia('(prefers-reduced-motion: no-preference)').matches
      for (const ribbon of ribbons) {
        assert((getComputedStyle(ribbon).animationName !== 'none') === animate, 'incorrect Chorus motion')
      }
    }
    if (!again) {
      const row = '.connection-list article[aria-label="Antigravity"]'
      if (inspectClient) {
        await click('aside nav button:nth-child(4)')
        await click('.connect-tabs button:last-child')
        await element(row + ' .status.login')
        const login = await element(row + ' .connect-actions button')
        assert(!login.disabled && /^(登录|Sign in)$/.test(login.textContent.trim()), 'missing sign-in action')
        // The host advances only the temporary fixture. Never open a real account prompt.
        return 'login'
      }
      if (!refreshed) await click('.model-refresh button')
      await element(row + ' .status.ready')
      const select = await element(row + ' .connect-actions button')
      assert(!select.disabled && /^(选用|Use)$/.test(select.textContent.trim()), 'missing use action')
    }
    await click('aside .bottom > button')
    const toggle = await element('dialog[open] .draft-setting button[role="switch"]')
    if (!again) {
      assert(toggle.getAttribute('aria-checked') === 'false', 'local drafts enabled by default')
      toggle.click()
      await wait(() => toggle.getAttribute('aria-checked') === 'true', 'local draft opt-in')
    } else {
      assert(toggle.getAttribute('aria-checked') === 'true', 'draft preference lost after relaunch')
    }
    await click('dialog[open] .dialog-inner > .line > button.icon')
    await wait(() => !query('dialog[open]'), 'settings closing')
    await click('aside nav button:nth-child(2)')
    const field = await open('Project A')
    // Exercise the installed board and its real local service across all
    // three hosts. A local post must not require or call a model.
    await click('.ws-tab-board')
    if (!again) {
      await element('.board-empty')
      type(await element('.board-compose textarea'), decision)
      await click('.board-post')
      await click('.board-pin')
    }
    await wait(() => query('.board-pinned')?.textContent.trim().endsWith('1'), 'saved board decision')
    assert((await element('.board-body')).textContent === decision, 'board text changed')
    assert(!query('.board-usage'), 'unexpected model run on the board')
    if (finish) {
      await click('.board-clear')
      await click('.board-confirm-clear')
      await element('.board-empty')
    }
    await click('.ws-tab-task')
    await wait(() => !query('.ws-board'), 'board closing')
    if (!again) {
      assert(!field.value && !history().length, 'expected an empty profile')
      type(field, note)
      await click('button.ws-memory-save')
      assert(!(await element('input.ws-memory-share')).checked, 'unexpected sharing by default')
      // A submitted demo clears its composer. Leave a separate workspace task unsent.
      type(await element('.ws-compose textarea'), draft)
      await wait(() => query('.ws-compose textarea')?.value === draft, 'unsent workspace draft')

      const key = 'concentus:flows:v1'
      assert(!localStorage.getItem(key), 'expected empty presets')
      const preset = {
        id: 'desktop-recovery',
        name: 'Offline restart check',
        updatedAt: Date.now(),
        mode: 'parallel',
        prompt,
        demo: true,
        rounds: 0,
        steps: [
          { provider: 'codex', model: '' },
          { provider: 'agy', model: '' },
        ],
      }
      localStorage.setItem(key, JSON.stringify([preset]))
      window.dispatchEvent(new StorageEvent('storage', { key }))
      await click('.flow-row button[title="Offline restart check"]')
      await element('.task-home .tag')
      await checkOfflineImage()
      const start = await element('button.send-task')
      assert(/^(Start demo|开始演练)$/.test(start.getAttribute('aria-label')), 'expected offline demo')
      start.click()
      const initial = await wait(() => {
        const raw = localStorage.getItem(historyKey)
        const run = JSON.parse(raw || '[]')[0]
        if (run?.interrupted && run.results.length && run.results.every((r) => r.status === 'stopped'))
          return { id: run.id, raw }
      }, 'initial demo checkpoint')
      const active = await wait(() => {
        const run = history()[0]
        return (
          run?.demo &&
          run.prompt === prompt &&
          run.interrupted &&
          run.results.some((r) => r.status === 'done') &&
          run.results.some((r) => r.status === 'stopped') &&
          run
        )
      }, 'an unfinished task with completed steps')
      assert(query('[data-task-active]'), 'demo should still be in progress at shutdown')
      assert(evidence(active).rows.length === 1, 'unexpected work before first shutdown')
      const receipt = evidence(active)
      assert(initial.id === receipt.id, 'initial checkpoint ID changed')
      localStorage.setItem(historyKey, initial.raw)
      assert(
        history()[0].results.every((r) => r.status === 'stopped'),
        'stale mirror injection failed',
      )
      return 'interrupt:' + JSON.stringify(receipt)
    }

    assert(field.value === note, 'project notes missing after relaunch')
    await click('button.ws-memory-cancel')
    assert(!(await element('input.ws-memory-share')).checked, 'sharing enabled after relaunch')
    assert((await element('.ws-compose textarea')).value === draft, 'draft missing after relaunch')
    await click('button.ws-snapshot-open')
    await wait(() => {
      const panel = query('dialog[open] .ws-snapshots')
      return (
        panel &&
        !panel.querySelector('[role="status"]') &&
        /此项目还没有快照|No snapshots for this project yet/.test(panel.textContent)
      )
    }, 'empty snapshots for a project without file writes')
    await click('dialog[open] .dialog-inner > .line > button.icon')
    await wait(() => !query('dialog[open]'), 'snapshots closing')
    assert(!(await open('Project B')).value, 'notes crossed project boundary')
    await click('.ws-tab-board')
    await element('.board-empty')
    assert(!query('.board-body'), 'board crossed project boundary')
    await click('.ws-tab-task')
    assert(!(await element('.ws-compose textarea')).value, 'draft crossed project boundary')
    await click('button.ws-memory-cancel')
    assert((await open('Project A')).value === note, 'original project notes changed')
    assert((await element('.ws-compose textarea')).value === draft, 'original project draft changed')
    if (finish) {
      await click('button.ws-memory-clear')
      await click('button.ws-memory-confirm')
      await wait(() => !query('#project-notes'), 'memory editor closing')
      await click('button.ws-memory-toggle')
      assert(!(await element('#project-notes')).value, 'cleared notes returned')
    }
    await click('button.ws-memory-cancel')

    const previous = history()[0]
    assert(previous?.interrupted && previous.demo && previous.prompt === prompt, 'missing demo checkpoint')
    verify(previous, JSON.parse(prior), false)
    const saved = evidence(previous)
    assert(!query('[data-task-active]'), 'unexpected automatic restart')
    await click('.history-entry > button:first-child')
    try {
      await click('.resume-task button')
    } catch (error) {
      // Include only state labels and counts in cross-platform CI logs.
      const counts = {}
      for (const { status, privacyRemoved } of previous.results) {
        const key = privacyRemoved
          ? 'withheld'
          : ['stopped', 'error', 'done', 'skipped'].includes(status)
            ? status
            : 'other'
        counts[key] = (counts[key] ?? 0) + 1
      }
      throw Error(error.message + ' ' + JSON.stringify(counts))
    }
    await element('dialog[open] .resume-confirm')
    // The dialog now mounts saved text only after the user opens the review.
    // Wait for the details toggle and the subsequent render in both WebViews.
    const review = await element('dialog[open] details.resume-used')
    if (!review.open) await click('dialog[open] .resume-used summary')
    await element('dialog[open] .resume-used[open] pre')
    const preview = document.querySelectorAll('dialog[open] .resume-used pre')
    assert(preview.length === saved.rows.length, 'resume preview lost completed steps')
    saved.rows.forEach((row, i) => assert(preview[i].textContent === row.output, 'wrong preview content'))
    // The first launch may use an older client in upgrade tests. Exercise
    // the new dock on both resumes. Observe the render rather than racing
    // WebKit's throttled timers against the last, short offline step.
    const followUp = 'Unsent question while the final review runs. 等待时的草稿。'
    let editor, transcript, stop, result
    const watch = new MutationObserver(() => {
      editor = query('.chat-dock .writing .composer textarea')
      if (!editor) return
      watch.disconnect()
      transcript = query('.chat-scroll')
      stop = query('.chat-dock .stop-reply')
      if (finish) type(editor, followUp)
    })
    watch.observe(document.body, { childList: true, subtree: true })
    try {
      await click('dialog[open] .resume-confirm')
      result = await wait(
        () => {
          const run = history()[0]
          if (!run || run.id === previous.id) return
          if (finish) return !run.interrupted && !query('[data-task-active]') && run
          if (run.results.some((r) => r.status === 'done' && !r.carried)) return run
        },
        finish ? 'resumed task completion' : 'fresh work on resumed task',
      )
    } finally {
      watch.disconnect()
    }
    verify(result, saved, true)
    assert(stop && !stop.disabled, 'missing stop control while running')
    assert(editor?.isConnected && !editor.readOnly && !editor.disabled, 'lost the writable chat editor')
    assert(transcript?.isConnected && !transcript.contains(editor), 'editor scrolls with the transcript')
    assert(
      transcript.querySelector('.chat-latest .user-message')?.textContent === prompt,
      'lost original question',
    )
    if (!finish) {
      assert(stop.isConnected && !query('.chat-dock .send-task'), 'incorrect controls on the running task')
      assert(
        result.interrupted && result.results.some((r) => r.status === 'stopped'),
        'task already ended (carried ' + saved.rows.length + ', total ' + result.results.length + ')',
      )
      assert(query('[data-task-active]'), 'resumed demo ended before second shutdown')
      // No fault injection and no flush here. Shut down with the demo active.
      return 'interrupt:' + JSON.stringify(evidence(result))
    }
    assert(
      result.results.some((r) => r.final && r.status === 'done' && !r.carried),
      'no fresh final result',
    )
    // Only the last launch is guaranteed to run the new comparison UI.
    await checkComparison(result)
    assert(query('.chat-dock .follow-up textarea') === editor, 'replaced editor on completion')
    assert(editor.value === followUp, 'lost the pending follow-up draft')
    // React may reuse the same button node when switching from Stop to Send.
    assert(
      !query('.chat-dock .stop-reply') && query('.chat-dock .send-task:enabled'),
      'send control did not return',
    )
    assert(!JSON.stringify(history()).includes(followUp), 'unsent follow-up leaked into task history')
    assert(typeof window.concentusFlushHistory === 'function', 'missing native quit handshake')
    await click('aside .bottom > button')
    await click('dialog[open] .storage-setting')
    await element('dialog[open] .local-store dl')
    const metrics = document.querySelectorAll('dialog[open] .local-store dd')
    assert(history().length === 3 && metrics[0].textContent === '3', 'missing history after two resumes')
    assert(metrics[1].textContent === '0 / 20', 'completed chain is still pending')
    const book = await new Promise((resolve, reject) => {
      const req = indexedDB.open('concentus-history', 1)
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const read = db.transaction('history').objectStore('history').get('index:v2')
        read.onsuccess = () => resolve(read.result)
        read.onerror = () => reject(read.error)
        db.close()
      }
    })
    assert(book?.rows.length === 3 && book.rows[0].head.id === result.id, 'missing task index after recovery')
    // Use the installed WebView against its restored IndexedDB and loopback
    // service. A read-only check must neither select nor reveal chat content.
    await click('.local-review > summary')
    const scopes = document.querySelectorAll('.local-review .review-scope input')
    assert(scopes.length >= 5 && Array.from(scopes).every((item) => !item.checked), 'unexpected review scope')
    await click('.local-review .review-scope input')
    await click('.local-review .run-review')
    await element('.local-review .review-count')
    const reviewed = document.querySelectorAll('.local-review .review-findings label')
    assert(reviewed.length === 3 && history().length === 3, 'restored history review incomplete')
    assert(!query('.local-review').textContent.includes(prompt), 'review revealed the original prompt')
    assert(!query('.local-review .review-findings input:checked'), 'automatic cleanup selection')
    await click('dialog[open] .dialog-inner > .line > button.icon')
    await wait(() => !query('dialog[open]'), 'storage closing')
    // Exercise the packaged UI, authenticated local service and real scheduler.
    // The final launch always runs the current client, including upgrade tests.
    await click('.chat-dock .chat-mode')
    const auto = await element('.chat-dock .mode-switch button:nth-child(5)')
    auto.click()
    await wait(() => auto.getAttribute('aria-pressed') === 'true', 'Auto selected')
    assert(editor.value === followUp, 'switching to Auto discarded the draft')
    const response = await fetch('/api/independent/live-budget', {
      method: 'POST',
      headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'parallel',
        automatic: true,
        prompt,
        demo: true,
        steps: [
          { provider: 'codex', model: '' },
          { provider: 'agy', model: '' },
        ],
        team: { auto: true, independent: true, rounds: 2, live: true, lead: 0, reviewer: 1, callBudget: 4 },
      }),
    })
    assert(response.ok, 'Auto offline rehearsal HTTP ' + response.status)
    const rows = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert(
      rows.some((r) => r.index === 0 && r.status === 'done' && r.attempted === false),
      'Auto planning used a model',
    )
    assert(rows.filter((r) => r.status === 'done' && r.index > 0).length === 3, 'wrong Auto call count')
    assert(
      rows.some((r) => r.status === 'done' && r.final) && rows.at(-1)?.finished,
      'Auto final review missing',
    )
    await click('aside nav button:first-child')
    await click('button.temporary-toggle')
    await wait(() => query('.temporary-toggle')?.getAttribute('aria-checked') === 'true', 'temporary mode')
    const marker = 'desktop-undo-fixture-3310'
    type(await element('.task-home .composer textarea'), marker)
    await wait(() => query('.task-home .composer textarea')?.value === marker, 'temporary text')
    await click('aside nav button:first-child')
    await wait(() => query('.task-home .composer textarea')?.value === '', 'empty replacement task')
    await click('button.temporary-toggle')
    await wait(() => query('.temporary-toggle')?.getAttribute('aria-checked') === 'false', 'regular mode')
    await click('.toast button')
    await wait(() => query('.task-home .composer textarea')?.value === marker, 'undo content')
    assert(query('.temporary-toggle').getAttribute('aria-checked') === 'true', 'undo lost temporary mode')
    await window.concentusFlushHistory()
    assert(!JSON.stringify(localStorage).includes(marker), 'temporary undo persisted text')
    return 'resumed'
  } catch (error) {
    return 'failed: ' + error.message
  }
}

// Called only by the offline macOS host, after it advances the CLI fixture.
// A ready badge from a previous scan must never count as a successful refresh.
async function checkLoginRefresh() {
  const row = '.connection-list article[aria-label="Antigravity"]'
  const button = () => document.querySelector('.model-refresh button')
  const pause = () => new Promise((resolve) => setTimeout(resolve, 40))
  const number = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value) : 0)
  const label = (value, allowed) => (allowed.includes(value) ? value : 'unknown')
  const issue = (value) => (['unavailable', 'timeout', 'unknown'].includes(value) ? value : undefined)
  function scans() {
    const entries = window.concentusScanTrace?.()
    if (!Array.isArray(entries)) return []
    return entries.slice(-20).map((entry) => {
      const agy = entry.clients?.find((client) => client.id === 'agy')
      return {
        id: number(entry.id),
        reason: label(entry.reason, ['manual', 'return', 'normal', 'change']),
        outcome: label(entry.outcome, ['running', 'applied', 'stale', 'failed']),
        elapsedMs: number(entry.elapsedMs),
        status: label(agy?.status, ['ready', 'login', 'installed', 'missing']),
        attempts: number(agy?.attempts),
        probeMs: number(agy?.elapsedMs),
        issue: issue(agy?.issue),
        retryCause: issue(agy?.retryCause),
      }
    })
  }
  const times = []
  let retries = 0
  for (let i = 0; i < 20; i++) {
    const start = performance.now()
    const elapsed = () => number(performance.now() - start)
    const failure = (stage) =>
      'WebKit login refresh failed ' +
      JSON.stringify({ round: i + 1, stage, elapsedMs: elapsed(), scans: scans().slice(-5) })
    while (button()?.disabled !== false && elapsed() < 15000) await pause()
    if (button()?.disabled !== false || elapsed() >= 15000) return failure('button')
    const before = Math.max(0, ...scans().map((scan) => scan.id))
    // Compete with the debounced return-to-app scan, in both event orders.
    if (i % 2) window.dispatchEvent(new Event('focus'))
    button().click()
    if (!(i % 2)) window.dispatchEvent(new Event('focus'))
    let stage = 'manual'
    while (elapsed() < 15000) {
      const scan = scans().find((item) => item.id > before && item.reason === 'manual')
      if (scan && scan.outcome !== 'running') {
        if (scan.outcome !== 'applied' || scan.status !== 'ready') return failure('result')
        stage = 'ready badge'
        if (document.querySelector(row + ' .status.ready') && button()?.disabled === false) {
          times.push(elapsed())
          if (scan.attempts > 1) retries++
          break
        }
      }
      await pause()
    }
    if (times.length !== i + 1) return failure(stage)
  }
  times.sort((a, b) => a - b)
  return (
    'WebKit login refresh 20/20 ' +
    JSON.stringify({ p50Ms: times[9], p95Ms: times[18], maxMs: times[19], retries })
  )
}
