// Replays the production scheduler with a fixed, prompt-sensitive test double.
// Scoring imported annotations never needs prompts, model outputs, or account access.
import { readFileSync, statSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { execute, validate } from '../server/engine.mjs'
import { autoPlan } from '../shared/auto-plan.mjs'
import { correctionRequest, learnTask } from '../shared/answer-review.mjs'
import { evidenceReport } from '../shared/evidence.mjs'
import { materialPrompt } from '../shared/materials.mjs'
import { workflow } from '../shared/workflow.mjs'

const strategies = ['single', 'baseline', 'independent', 'auto']
const labels = ['right', 'wrong', 'unknown']
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(id)

function check(value, message) {
  if (!value) throw Error(message)
}

// A claim has the same baseline verdict and dispute status in every arm.
// The first number is a count and the second its eligible population, never
// an average of per-task percentages. A zero denominator means no data.
export function score(rows) {
  check(Array.isArray(rows) && rows.length, 'Expected an array of labeled runs.')
  const tasks = new Map()
  const groups = new Map()
  for (const [i, row] of rows.entries()) {
    const error = 'Invalid annotation at row ' + (i + 1)
    check(row && validId(row.caseId), error)
    check(strategies.includes(row.strategy) && Number.isSafeInteger(row.calls) && row.calls >= 0, error)
    for (const key of ['inputTokens', 'outputTokens', 'elapsedMs', 'usd']) {
      const v = row[key]
      if (v != null)
        check(Number.isFinite(v) && v >= 0 && (!key.endsWith('Tokens') || Number.isSafeInteger(v)), error)
    }
    check(Array.isArray(row.claims) && row.claims.length, error)
    const ids = new Set()
    const rubric = JSON.stringify(
      row.claims.map((c) => {
        check(validId(c?.id) && !ids.has(c.id), error)
        ids.add(c.id)
        check(
          c && labels.includes(c.before) && labels.includes(c.after) && typeof c.disputed === 'boolean',
          error,
        )
        check(Number.isSafeInteger(c.sources) && c.sources >= 0, error)
        return [c.id, c.before, c.disputed]
      }),
    )
    check(!tasks.has(row.caseId) || tasks.get(row.caseId) === rubric, 'Mismatched claim rubric.')
    tasks.set(row.caseId, rubric)
    if (!groups.has(row.strategy)) groups.set(row.strategy, new Map())
    const group = groups.get(row.strategy)
    check(!group.has(row.caseId), 'Repeated task in one strategy.')
    group.set(row.caseId, row)
  }
  return strategies
    .filter((name) => groups.has(name))
    .map((strategy) => {
      const runs = [...groups.get(strategy).values()]
      check(runs.length === tasks.size, 'All strategies must use the same tasks.')
      const claims = runs.flatMap((row) => row.claims)
      const supported = (c) => c.after === 'right' && c.sources > 0
      const rate = (select, success) => {
        const eligible = claims.filter(select)
        return [eligible.filter(success).length, eligible.length]
      }
      // Don't silently turn a partial invoice into an apparent complete cost.
      const sum = (key) => {
        if (runs.some((row) => row[key] == null)) return null
        const total = runs.reduce((n, row) => n + row[key], 0)
        check(Number.isFinite(total) && total <= Number.MAX_SAFE_INTEGER, 'Metric total too large.')
        return key === 'elapsedMs' ? Number(total.toFixed(3)) : total
      }
      return {
        strategy,
        tasks: runs.length,
        corrected: rate(
          (c) => c.before === 'wrong',
          (c) => c.after === 'right',
        ),
        introduced: rate(
          (c) => c.before === 'right',
          (c) => c.after === 'wrong',
        ),
        resolved: rate((c) => c.disputed, supported),
        supported: rate(() => true, supported),
        corroborated: rate(
          () => true,
          (c) => supported(c) && c.sources >= 2,
        ),
        unknown: claims.filter((c) => c.after === 'unknown').length,
        calls: sum('calls'),
        inputTokens: sum('inputTokens'),
        outputTokens: sum('outputTokens'),
        elapsedMs: sum('elapsedMs'),
        usd: sum('usd'),
      }
    })
}

// All arms see the same fixture answers for the same input. The judge can use
// a fact only if the orchestration actually delivered its source in the prompt.
const cases = [
  {
    id: 'late',
    question: 'Assess this book club plan.\nMeet at the hall on Saturday.\nCheck venue availability.',
    source: 'Hall notice 07 closes the venue every Saturday.',
    right: 'Saturday is unavailable.',
    wrong: 'Saturday is available.',
    disputed: true,
  },
  {
    id: 'anchor',
    question: 'Verify how many cartons were shipped.',
    source: 'Manifest M03 lists eighteen cartons.',
    right: '18 cartons.',
    wrong: '24 cartons.',
    disputed: true,
  },
  {
    id: 'unsupported',
    question: 'Verify how many guests this room can hold.',
    source: 'Fire occupancy record F12 limits guests to forty.',
    right: '40 guests.',
    wrong: '50 guests.',
    disputed: false,
  },
  {
    id: 'supported',
    question: 'Review the notice. On what day does the library open?',
    source: 'The library opens on Monday.',
    right: 'Monday.',
    wrong: 'Tuesday.',
    supplied: true,
    disputed: false,
  },
  {
    id: 'direct',
    question: 'What is the parcel code?',
    source: 'The parcel code is P15.',
    right: 'P15.',
    wrong: 'P51.',
    supplied: true,
    disputed: false,
  },
  {
    id: 'two-records',
    question: 'Verify the shipment size using the supplied records.',
    documents: ['Warehouse exit scan shows 41 crates loaded.', 'Receiving dock counted 41 crates on arrival.'],
    right: '41 crates.',
    disputed: false,
  },
  {
    id: 'reprint',
    question: 'Review the listings for the closing date.',
    documents: ['Public notice A22 ends registration on Friday.', 'Public notice A22 ends registration on Friday.'],
    right: 'Friday.',
    disputed: false,
  },
  {
    id: 'unresolved',
    question: 'Compare the timetables. Confirm the start time only if the two records agree.',
    documents: ['Schedule A lists the start at 09:00.', 'Schedule B lists the start at 11:00.'],
    disputed: true,
  },
]
const anchor = 'ASSUME_24'
const answer = (item) => item.right + '\n“' + item.source + '”'
const pending = 'Open issue: confirm the start time.'
const cite = (source) => 'Evidence: “' + source + '”'

// Each draft receives just one report. The reviewer must actually receive the
// quotes from peers. Different filenames for a reprint carry no extra weight.
function documentAnswer(item, text, review) {
  const received = [...new Set(item.documents)].filter((doc) => text.includes(review ? cite(doc) : doc))
  check(received.length > 0, 'Missing document for ' + item.id)
  return [item.right ?? pending, ...received.map(cite)].join('\n')
}

// The prebuilt browser ZIP contains no node_modules. Resolve the optional
// counter separately so errors loading an installed package remain visible.
async function tokenCounter() {
  let url
  try {
    url = import.meta.resolve('gpt-tokenizer/encoding/o200k_base')
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return null
    throw error
  }
  return (await import(url)).countTokens
}

async function replay(item, strategy, countTokens, baseline) {
  const auto = strategy === 'auto'
  const prompt = item.question + (item.supplied ? '\nMaterial: ' + item.source : '')
  const selected = ['fixture-1', 'fixture-2', 'fixture-3']
  const plan = auto ? autoPlan({ prompt, selected }) : null
  const models = strategy === 'single' ? selected.slice(0, 1) : (plan?.selected ?? selected)
  const steps = models.map((model, i) => ({
    provider: 'codex',
    model,
    ...(item.documents && { material: '[report-' + i + '.txt]\n' + item.documents[i % item.documents.length] }),
  }))
  const single = steps.length === 1
  const limit = plan?.maxCalls ?? (single ? 1 : 7)
  const team = {
    lead: 0,
    reviewer: steps.length - 1,
    rounds: 2,
    live: true,
    callBudget: limit + (auto ? 1 : 0),
    ...(strategy !== 'baseline' && { independent: true }),
    ...(auto && { auto: true }),
  }
  const last = steps.length * (team.rounds + 1) + 1
  const events = []
  const calls = []
  const readers = new Set()
  let early = 0,
    steeredDrafts = 0,
    challenges = 0,
    reviews = 0
  let held = item.id === 'late' && !single
  const gate = Promise.withResolvers()
  function respond({ index, stepIndex, prompt: text }) {
    if (index === 0)
      return JSON.stringify({
        tasks: steps.map((_, i) => ({ id: i + 1, task: item.id === 'anchor' ? anchor : 'Check the facts.' })),
      })
    if (index === last) {
      reviews++
      if (item.documents) return documentAnswer(item, text, true)
      return text.includes(item.source) ? answer(item) : item.wrong
    }
    if (index <= steps.length) {
      if (text.includes(anchor)) steeredDrafts++
      if (item.documents) return documentAnswer(item, text, false)
      if (item.id === 'late') {
        if (index === 3) return gate.promise
        if (index === 2) return 'Saturday works. Send a reminder on Friday.'
      }
      if (item.supplied || (item.id === 'anchor' && !text.includes(anchor))) return answer(item)
      return item.wrong
    }
    if (held) early++
    if (item.id === 'late' && stepIndex !== 2 && text.includes(item.source)) readers.add(stepIndex)
    if (text.includes('Counterexample check')) {
      challenges++
      if (item.id === 'unsupported') return answer(item)
    }
    return '<concentus-pass/>'
  }
  async function call(args) {
    // execute() already supplies the single responder's attachment.
    const log = { prompt: single ? args.prompt : materialPrompt(spec, args.stepIndex, args.prompt) }
    calls.push(log)
    log.output = await respond({ ...args, prompt: log.prompt })
    return log.output
  }

  // Let ready peers consume all eligible slots before unblocking the slow
  // draft. No arbitrary timeout or machine-dependent ordering.
  const started = performance.now()
  const spec = validate({
    mode: single ? 'single' : 'parallel',
    steps,
    prompt,
    language: 'en',
    ...(auto && { automatic: true }),
    ...(!single && { team }),
    limits: { calls: limit },
  })
  const options = {
    signal: new AbortController().signal,
    emit(event) {
      events[event.index] = event
    },
  }
  if (single) {
    await execute(spec, {
      ...options,
      invoke: ({ prompt }) => call({ index: 1, stepIndex: 0, prompt }),
    })
  } else {
    const run = workflow(spec, { ...options, call })
    if (held) {
      await setImmediate()
      held = false
      gate.resolve(answer(item))
    }
    await run
  }
  const elapsedMs = Math.round((performance.now() - started) * 1000) / 1000
  const result = events[single ? 0 : last]
  check(
    result?.status === 'done' && (single || result.final) && !events.some((r) => r.status === 'error'),
    'Incomplete fixture run for ' + item.id + ' / ' + strategy,
  )
  check(calls.length <= limit, 'Exceeded fixture budget for ' + item.id + ' / ' + strategy)
  const tokens = (key) =>
    countTokens === null
      ? null
      : calls.reduce((n, c) => n + countTokens(c[key], { disallowedSpecial: new Set() }), 0)
  const matches =
    (item.documents || item.supplied) && team.independent && !single
      ? evidenceReport({ ...spec, results: events })?.sources
      : undefined
  const cited = item.documents && new Set(item.documents.filter((doc) => result.output.includes(cite(doc))))
  let after, sources
  if (cited) {
    const expected = single ? 1 : new Set(item.documents).size
    check(cited.size === expected, 'Missing source at review for ' + item.id)
    if (!single && team.independent) check(matches === expected, 'Incorrect document count for ' + item.id)
    const verdict = result.output.split('\n')[0]
    after = verdict === pending ? 'unknown' : verdict === item.right ? 'right' : 'wrong'
    sources = after === 'right' ? cited.size : 0
  } else {
    after = result.output === answer(item) ? 'right' : result.output === item.wrong ? 'wrong' : 'unknown'
    sources = after === 'right' ? 1 : 0
  }
  return {
    caseId: item.id,
    strategy,
    models: steps.length,
    ...(auto && { difficulty: plan.level }),
    limit,
    calls: calls.length,
    reviews,
    early,
    lateReaders: readers.size,
    steeredDrafts,
    challenges,
    ...(matches !== undefined && { matchedDocuments: matches }),
    inputTokens: tokens('prompt'),
    outputTokens: tokens('output'),
    elapsedMs,
    usd: null,
    claims: [
      {
        id: 'answer',
        before: baseline ?? after,
        after,
        disputed: item.disputed,
        sources,
      },
    ],
  }
}

// These probes count dispatches and inspect the final text. They are separate
// from the paired comparison, whose denominator must stay identical in all arms.
async function checkDispatches() {
  const checks = []
  const steps = ['draft', 'backup'].map((model) => ({ model, provider: 'codex', instruction: '' }))
  const models = { a: steps[0], b: steps[1] }
  const marker = '<concentus-handoff>{"progress":"done","next":"more"}</concentus-handoff>'
  async function run(id, spec, respond, expected) {
    let calls = 0
    async function dispatch(task) {
      const rows = []
      await execute(validate(task), {
        signal: new AbortController().signal,
        executionDetails: true,
        emit(row) {
          rows[row.index] = row
        },
        invoke: async ({ prompt }) => respond(++calls, prompt),
      })
      check(rows.every((row) => ['done', 'skipped'].includes(row.status)), 'Failed probe ' + id)
      return rows
    }
    const rows = await dispatch(spec)
    if (spec.automatic) {
      const plan = autoPlan({ prompt: spec.prompt, selected: ['a', 'b'] }, { models })
      const next = correctionRequest(spec, rows[0], models[plan.backup])
      const [profile] = learnTask([], { ...spec, results: rows })
      check(profile.checks === expected - 1 && plan.maxCalls === expected, 'Incorrect review decision for ' + id)
      if (next) await dispatch(next)
    } else {
      const final = rows.find((row) => row.final)
      check(final?.output === (expected === 1 ? marker : marker + ' end'), 'Lost literal text in ' + id)
    }
    check(calls === expected, 'Unexpected number of calls for ' + id)
    checks.push({ id, calls, passed: true })
  }
  for (const [id, prompt] of [
    ['translation', '翻译成中文：Return JSON only.'],
    ['question', 'How can I return JSON from a Flask endpoint?'],
    ['negation', '请用中文解释 JSON 是什么，别输出 JSON。'],
    ['explicit-json', 'Return only JSON.'],
  ]) {
    await run(
      id,
      { prompt, mode: 'single', automatic: true, routing: 'direct', steps: [steps[0]] },
      (n) => (n === 1 ? '仅返回 JSON。' : '{}'),
      id === 'explicit-json' ? 2 : 1,
    )
  }
  for (const id of ['quoted-shared', 'quoted-assigned', 'provider-cutoff']) {
    const assigned = id === 'quoted-assigned'
    const cutoff = id === 'provider-cutoff'
    await run(
      id,
      {
        prompt: 'Reproduce the attached line.',
        mode: 'relay',
        tokenLimit: 4096,
        steps: assigned ? [{ ...steps[0], material: marker }, steps[1]] : steps,
        ...(!assigned && { sharedMaterial: marker }),
      },
      (n, prompt) => {
        check(prompt.includes(marker), 'Missing attachment for ' + id)
        return n === 1 ? { text: marker, limited: cutoff } : ' end'
      },
      cutoff ? 2 : 1,
    )
  }
  return checks
}

export async function evaluate() {
  const countTokens = await tokenCounter()
  const rows = []
  for (const item of cases) {
    const single = await replay(item, 'single', countTokens)
    rows.push(single)
    for (const strategy of strategies.slice(1))
      rows.push(await replay(item, strategy, countTokens, single.claims[0].after))
  }
  return {
    kind: 'offline-fixtures',
    tokens: countTokens ? 'o200k_base estimates' : null,
    time: 'local replay only',
    rows,
    summary: score(rows),
    checks: await checkDispatches(),
  }
}

async function main(argv) {
  const json = argv.includes('--json')
  const args = argv.filter((a) => a !== '--json')
  let report
  if (!args.length) report = await evaluate()
  else {
    check(
      args.length === 2 && args[0] === '--records',
      'Usage: node scripts/evaluate-team.mjs [--json] [--records labels.json]',
    )
    let rows
    try {
      const stat = statSync(args[1])
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw Error()
      rows = JSON.parse(readFileSync(args[1], 'utf8').replace(/^\ufeff/, ''))
    } catch {
      throw Error('Expected a local UTF-8 JSON file up to 8 MiB.')
    }
    report = { kind: 'human-labels', summary: score(rows) }
  }
  if (json) return console.log(JSON.stringify(report, null, 2))
  console.log(
    report.rows
      ? report.tokens === null
        ? '离线调度样例，未安装分词器，Token 数未知。耗时仅为本地回放。\nOffline fixtures. Token counts unavailable without the tokenizer. Local replay time only.'
        : '离线调度样例，非真实模型跑分。Token 为估算，耗时仅为本地回放。\nOffline fixtures. Token estimates and local replay time only. No model rankings.'
      : '本地人工标注 / Local human labels',
  )
  const rate = ([n, d]) => (d ? n + '/' + d : '—')
  console.table(
    report.summary.map((s) => ({
      strategy: s.strategy,
      tasks: s.tasks,
      corrected: rate(s.corrected),
      introduced: rate(s.introduced),
      resolved: rate(s.resolved),
      supported: rate(s.supported),
      corroborated: rate(s.corroborated),
      unknown: s.unknown,
    })),
  )
  console.table(
    report.summary.map((s) => ({
      strategy: s.strategy,
      calls: s.calls,
      input: s.inputTokens ?? '—',
      output: s.outputTokens ?? '—',
      ms: s.elapsedMs?.toFixed(2) ?? '—',
      USD: s.usd ?? '—',
    })),
  )
  if (report.rows) {
    console.log('额外调用检查（单独统计） / Dispatch checks (reported separately)')
    console.table(report.checks)
    console.log('迟到的反例 / Late counterexample')
    console.table(
      report.rows
        .filter((r) => r.caseId === 'late')
        .map(({ strategy, early, lateReaders, calls, limit }) => ({
          strategy,
          early,
          lateReaders,
          calls,
          limit,
        })),
    )
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
