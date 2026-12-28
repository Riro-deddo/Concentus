// Exercise the built UI, not test-only React state. Every browser request
// terminates in this process, including the synthetic compatible gateway.
const assert = require('node:assert/strict')
const path = require('node:path')
const { realpath } = require('node:fs/promises')
const { chromium } = require('playwright-core')

const home = 'http://127.0.0.1:43135/Concentus/'
const endpoint = 'https://gateway.example/v1'
const token = 'fixture-only-test-token'
const models = ['first-model', 'second-model']
const lead = JSON.stringify({
  tasks: [
    { id: 1, task: 'ANGLE-0' },
    { id: 2, task: 'ANGLE-1' },
  ],
})
const verdict = 'Both teams agreed to read together.'
const headers = {
  'Access-Control-Allow-Origin': new URL(home).origin,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
}

function response(content, useStream) {
  const usage = { prompt_tokens: 10, completion_tokens: 4, cost: 0.001 }
  if (!useStream)
    return { headers, json: { choices: [{ message: { content }, finish_reason: 'stop' }], usage } }
  const events = [
    { choices: [{ delta: { content: content.slice(0, 4) }, finish_reason: null }] },
    { choices: [{ delta: { content: content.slice(4) }, finish_reason: 'stop' }] },
    { choices: [], usage },
  ]
  return {
    headers,
    contentType: 'text/event-stream',
    body: events.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n',
  }
}

async function check(browser, root, locale) {
  const context = await browser.newContext({
    locale,
    viewport: { width: 1250, height: 900 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const l = (s) => page.locator(s)
  const issues = []
  const calls = []
  let phase = 'connect'
  let gate
  let catalog = 0

  const selectModels = async (count = 2) => {
    await l('.pick-model').click()
    if (!catalog) {
      await l('[data-gateway]').click()
      await l('[name=url]').fill(endpoint)
      await l('[name=key]').fill(token)
      await l('.picker button[type=submit]').click()
    }
    for (const id of models.slice(0, count)) await l('[data-model="' + id + '"]').click()
    await l('.apply-models').click()
    assert.equal(await l('[data-site][aria-pressed=true]').count(), count)
  }
  const approve = async (count) => {
    const before = calls.length
    await l('#start:enabled').click()
    await l('.approval[open]').waitFor()
    assert.equal(await l('.recipients b').count(), count)
    assert((await l('.recipients').textContent()).includes(endpoint))
    assert.equal(calls.length, before)
    await l('.confirm-run').click()
  }
  const newTask = async (mode, count = 2) => {
    await l('#new-task').click()
    assert.equal(await l('#prompt').inputValue(), '')
    assert.equal(await l('.initial-note').inputValue(), '')
    if (mode === 'auto') {
      assert.equal(await l('.roles .lead').inputValue(), '1')
      assert.equal(await l('.roles .reviewer').inputValue(), '0')
      assert.equal(await l('[name=maxTokens]').inputValue(), '6144')
      assert.equal(await l('[data-site][aria-pressed=true]').count(), 2)
    } else {
      await l('.reset-setup').click()
      await selectModels(count)
    }
    await l('[data-mode=' + mode + ']').click()
  }
  const finish = async (count) => {
    await l('.finished').waitFor()
    assert.equal(
      await l('.usage b')
        .textContent()
        .then((v) => v.endsWith('API ' + count + ' / ' + count)),
      true,
    )
    const usage = await l('.usage span').textContent()
    assert.match(usage, new RegExp('^(In |输入 )' + count * 10 + ' · (Out |输出 )' + count * 4 + ' tokens'))
    assert(usage.endsWith('$' + (count * 0.001).toFixed(5)))
  }
  try {
    context.on('page', () => issues.push('Unexpected tab'))
    page.on('pageerror', (e) => issues.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') issues.push(m.text())
    })
    await context.routeWebSocket('**/*', (socket) => {
      issues.push('Unexpected socket')
      return socket.close()
    })
    await context.route('**/*', async (route) => {
      const req = route.request()
      if (
        req.url().startsWith(home) &&
        req.method() === 'GET' &&
        ['document', 'script', 'stylesheet', 'image', 'font', 'other'].includes(req.resourceType())
      ) {
        const name = new URL(req.url()).pathname.slice('/Concentus/'.length) || 'index.html'
        const file = await realpath(path.resolve(root, name)).catch(() => null)
        if (file?.startsWith(root + path.sep)) return route.fulfill({ path: file })
      }
      if ([endpoint + '/models', endpoint + '/chat/completions'].includes(req.url())) {
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
        const h = req.headers()
        if (h.authorization !== 'Bearer ' + token || h.cookie || h.referer)
          issues.push('Unexpected gateway headers')
        if (req.method() === 'GET' && req.url() === endpoint + '/models') {
          catalog++
          return route.fulfill({ headers, json: { data: models.map((id) => ({ id })) } })
        }
        if (req.method() === 'POST' && req.url() === endpoint + '/chat/completions') {
          const body = req.postDataJSON()
          if (
            !models.includes(body.model) ||
            body.stream !== true ||
            body.messages?.length !== 1 ||
            body.messages[0].role !== 'user' ||
            req.postData().includes(token)
          )
            issues.push('Unexpected payload')
          const index = calls.length
          calls.push({ model: body.model, prompt: body.messages[0].content, limit: body.max_tokens })
          if (gate) await gate.promise
          let answer
          if (phase === 'team')
            answer =
              index === 0
                ? lead
                : index === 5
                  ? verdict + '\n<concentus-review>[]</concentus-review>'
                  : 'OPINION-' + index
          else if (phase === 'simple') answer = 'Hello'
          else if (phase === 'relay') answer = 'Bring a photo to the park.'
          else if (phase === 'stop') answer = lead
          else issues.push('Unapproved request')
          return route.fulfill(response(answer || 'Unexpected call', index % 2 === 0))
        }
      }
      issues.push('Unexpected ' + req.resourceType())
      return route.abort()
    })
    await page.goto(home)
    await selectModels()
    await l('[data-mode=team]').click()
    await l('.roles .lead').selectOption('1')
    await l('.roles .reviewer').selectOption('0')
    await l('#prompt').fill('Plan two neighborhood reading activities')
    await l('.limits summary').click()
    await l('.initial-note').fill('Include families.')
    await l('[name=maxCalls]').fill('5')
    assert(await l('#start').isDisabled())
    await l('[name=maxCalls]').fill('6')
    await l('[name=maxTokens]').fill('1535')
    assert(await l('#start').isDisabled())
    await l('[name=maxTokens]').fill('6144')
    assert.equal(calls.length, 0)

    phase = 'team'
    gate = Promise.withResolvers()
    await approve(2)
    await l('.task-notes summary').click()
    await l('.board-input').fill('Keep admission free.')
    await l('.task-notes select').selectOption({ index: 1 })
    await l('.post-note').click()
    gate.resolve()
    gate = undefined
    await finish(6)
    assert.equal(calls.length, 6)
    assert.equal(calls[0].model, models[1])
    assert.equal(calls[5].model, models[0])
    assert.equal(
      calls.reduce((sum, c) => sum + c.limit, 0),
      6144,
    )
    for (const call of calls) {
      assert.equal(call.limit, 1024)
      assert(call.prompt.includes('Include families.'))
      assert.equal(call.prompt.includes('Keep admission free.'), call.model === models[0])
    }
    for (const start of [1, 3]) {
      const pair = calls.slice(start, start + 2)
      assert.deepEqual(pair.map((c) => c.model).sort(), models)
      for (const { prompt } of pair) {
        if (start === 1) assert.doesNotMatch(prompt, /ANGLE-|OPINION-/)
        else {
          for (const n of [1, 2]) assert(prompt.includes('OPINION-' + n))
          assert.match(prompt, /ANGLE-/)
          assert.doesNotMatch(prompt, /OPINION-[34]/)
        }
      }
    }
    for (const n of [1, 2, 3, 4]) assert(calls[5].prompt.includes('OPINION-' + n))
    assert.equal((await l('.output pre').textContent()).trim(), verdict)
    assert.equal(await l('[data-step]').count(), 6)
    assert.equal(await l('.task-notes pre').count(), 2)

    phase = 'simple'
    await newTask('auto')
    await l('#prompt').fill('Translate 你好 into English.')
    await approve(1)
    await finish(1)
    assert.equal(calls.length, 7)
    assert.equal(calls[6].model, models[0])
    assert.equal(calls[6].prompt, 'Translate 你好 into English.')
    assert((await l('.conversation').textContent()).includes('Hello'))

    phase = 'relay'
    await newTask('relay', 1)
    await l('.manual-toggle').click()
    await l('[data-site=deepseekWeb]').click()
    await l('[data-earlier=deepseekWeb]').click()
    await l('#prompt').fill('Draft an invitation')
    await approve(2)
    await l('textarea.reply').fill(
      'Our town has a park.\n<concentus-handoff>{"progress":"Theme chosen","next":"Invite a photo"}</concentus-handoff>',
    )
    const consent = l('.forward input')
    assert(!(await consent.isChecked()))
    assert(await l('.submit').isDisabled())
    assert.equal(calls.length, 7)
    await consent.check()
    await l('.submit').click()
    await finish(1)
    assert.equal(calls.length, 8)
    for (const part of ['Theme chosen', 'Invite a photo', 'Our town has a park.'])
      assert(calls[7].prompt.includes(part))
    assert((await l('.conversation').textContent()).includes('Bring a photo to the park.'))

    phase = 'stop'
    await newTask('team')
    await l('#prompt').fill('Test a cancellation')
    gate = Promise.withResolvers()
    const started = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url() === endpoint + '/chat/completions',
    )
    await approve(2)
    const request = await started
    const aborted = page.waitForEvent('requestfailed', (r) => r === request)
    await l('.job-bar .stop').click()
    await aborted
    gate.resolve()
    await l('.job-bar .stop').waitFor({ state: 'detached' })
    assert.equal(await l('.finished').count(), 0)
    const notice = l('.conversation .warning[role=status]')
    assert.equal(
      await notice.innerText(),
      locale === 'zh-CN' ? '已停止，已发送的请求仍可能计费。' : 'Stopped. Sent requests may still be billed.',
    )
    const status = await l('.entry[aria-current=page] small').innerText()
    assert(status.endsWith(locale === 'zh-CN' ? '已停止' : 'Stopped'))

    // A manual task stopped before any API calls should not show a billing warning.
    await l('#new-task').click()
    await l('.reset-setup').click()
    await l('.manual-toggle').click()
    await l('[data-mode=single]').click()
    await l('#prompt').fill('Cancel before sending')
    await l('#start:enabled').click()
    await l('textarea.reply').waitFor()
    await l('.job-bar .stop').click()
    assert.equal(await notice.innerText(), locale === 'zh-CN' ? '任务已停止。' : 'Task stopped.')
    assert.equal(calls.length, 9)
    // Reorder API choices while preserving the lead and review assignments.
    await l('#new-task').click()
    await l('[data-mode=team]').click()
    await selectModels()
    await l('.roles .lead').selectOption('1')
    await l('.roles .reviewer').selectOption('0')
    await l('.pick-model').click()
    await l('.filterbar input').fill('second model')
    assert.equal(await l('[data-model]').count(), 1)
    await l('.selected-only').click()
    assert.equal(await l('[data-model]').count(), 2)
    await l('.move-up').last().click()
    await l('.apply-models').click()
    assert.equal(await l('.roles .lead').inputValue(), '0')
    assert.equal(await l('.roles .reviewer').inputValue(), '1')
    await l('#prompt').fill('Unrelated new draft')
    await l('.limits summary').click()
    await l('.initial-note').fill('Private draft note')
    await l('.session-find').click()
    await l('.session-search input').fill('neighborhood')
    assert.equal(await l('.entry').count(), 1)
    await l('.entry button').first().click()
    await l('.output .follow-answer').click()
    assert.equal(await l('#prompt').inputValue(), '')
    assert.equal(await l('[data-mode=single]').getAttribute('aria-pressed'), 'true')
    assert.equal(await l('[data-site][aria-pressed=true]').count(), 1)
    const recipient = await l('[data-site][aria-pressed=true]').getAttribute('data-site')
    assert(recipient.endsWith(':' + models[0]))
    await l('.quote summary').click()
    const quote = l('.quote textarea')
    assert.equal(await quote.inputValue(), verdict)
    await l('#prompt').fill('Shorten the selected answer.')
    await quote.fill(token)
    assert(await l('#start').isDisabled())
    await quote.fill('x'.repeat(12000))
    assert(await l('#start').isDisabled())
    await quote.fill('Two reading activities')
    assert(await quote.isVisible())
    await l('#start:enabled').click()
    assert.equal(calls.length, 9)
    const preview = await l('.approval pre').textContent()
    assert(preview.includes('Two reading activities'))
    assert(!preview.includes('draft') && !preview.includes(verdict))
    await l('.approval .light').click()
    assert.equal(calls.length, 9)
    phase = 'simple'
    await approve(1)
    await finish(1)
    assert.equal(calls.length, 10)
    assert.equal(calls[9].model, models[0])
    assert.equal(calls[9].prompt, preview)
    assert.equal(await l('.entry').count(), 6)
    await l('#new-task').click()
    assert.equal(await l('#prompt').inputValue(), 'Unrelated new draft')
    assert.equal(await l('.initial-note').inputValue(), 'Private draft note')
    assert.equal(await l('.roles .lead').inputValue(), '0')
    assert.equal(await l('.quote').count(), 0)
    assert.equal(catalog, 1)
    assert(
      !(await page.evaluate(
        (secret) =>
          [document.body.innerText, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(
            (text) => text.includes(secret),
          ),
        token,
      )),
    )
    assert.deepEqual(issues, [])
    console.log(
      locale,
      'automation passed: roles, budget, isolated answers, discussion, board, usage, routing, consent, cancellation, selection order, search, quoted follow-ups and draft restore',
    )
  } catch (error) {
    console.error(locale, phase, calls.length, issues, await l('[role=alert]').allTextContents())
    throw error
  } finally {
    gate?.resolve()
    await context.close()
  }
}
async function main() {
  const root = await realpath(path.resolve(process.argv[2] || 'dist/pages'))
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const locale of ['zh-CN', 'en-US']) await check(browser, root, locale)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
