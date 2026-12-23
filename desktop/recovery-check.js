// Shared by the disposable WebView2 and WebKit profiles. No direct calls to
// model APIs or fabricated checkpoints: only the reusable demo preset is seeded.
async function checkRecovery(again, root, inspectClient = false) {
  const query = (selector) => document.querySelector(selector)
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const history = () => JSON.parse(localStorage.getItem('concentus:history:v1') || '[]')
  const note = 'Keep task state local to this project.'
  const draft = 'Unsent project A task across a restart.'
  const prompt = 'Plan a weekend book club.'
  function assert(value, detail) {
    if (!value) throw Error(detail)
  }
  async function wait(read, label) {
    const deadline = Date.now() + 15000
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
  function type(field, value) {
    const prototype =
      field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  async function open(name) {
    if (query('.ws-title')) await click('.ws-title > button')
    type(await element('.ws-open input'), root + '/' + name)
    await pause(100)
    await click('.ws-open .ws-row button')
    await wait(() => query('.ws-title h1')?.textContent === name && !query('.ws-open'), name)
    await click('button.ws-memory-toggle')
    return element('#project-notes')
  }
  try {
    await element('.service .on')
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
      await click('.model-refresh button')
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
      const start = await element('button.send-task')
      assert(/^(Start demo|开始演练)$/.test(start.getAttribute('aria-label')), 'expected offline demo')
      start.click()
      await wait(() => {
        const run = history()[0]
        return (
          run?.demo &&
          run.prompt === prompt &&
          run.interrupted &&
          run.results.some((r) => r.status === 'done') &&
          run.results.some((r) => r.status === 'stopped')
        )
      }, 'an unfinished task with completed steps')
      assert(query('[data-task-active]'), 'demo should still be in progress at shutdown')
      return 'interrupt'
    }

    assert(field.value === note, 'project notes missing after relaunch')
    await click('button.ws-memory-cancel')
    assert(!(await element('input.ws-memory-share')).checked, 'sharing enabled after relaunch')
    assert((await element('.ws-compose textarea')).value === draft, 'draft missing after relaunch')
    assert(!(await open('Project B')).value, 'notes crossed project boundary')
    assert(!(await element('.ws-compose textarea')).value, 'draft crossed project boundary')
    await click('button.ws-memory-cancel')
    assert((await open('Project A')).value === note, 'original project notes changed')
    assert((await element('.ws-compose textarea')).value === draft, 'original project draft changed')
    await click('button.ws-memory-clear')
    await click('button.ws-memory-confirm')
    await wait(() => !query('#project-notes'), 'memory editor closing')
    await click('button.ws-memory-toggle')
    assert(!(await element('#project-notes')).value, 'cleared notes returned')
    await click('button.ws-memory-cancel')

    const previous = history()[0]
    assert(previous?.interrupted && previous.demo && previous.prompt === prompt, 'missing demo checkpoint')
    assert(!query('[data-task-active]'), 'unexpected automatic restart')
    await click('.history-entry > button:first-child')
    await click('.resume-task button')
    await click('dialog[open] .resume-confirm')
    const result = await wait(() => {
      const run = history()[0]
      if (run && run.id !== previous.id && !run.interrupted && !query('[data-task-active]')) return run
    }, 'resumed task completion')
    assert(result.demo && result.prompt === prompt, 'changed task during resume')
    assert(
      result.results.some((r) => r.carried && r.status === 'done'),
      'no completed steps reused',
    )
    assert(
      result.results.some((r) => r.final && r.status === 'done' && !r.carried),
      'no fresh final result',
    )
    return 'resumed'
  } catch (error) {
    return 'failed: ' + error.message
  }
}
