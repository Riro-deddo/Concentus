import childProcess from 'node:child_process'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { loginTarget, spawnLogin, waitForLoginStart } from './login-terminal.mjs'
import { inspectClient, locateClient } from './client-locations.mjs'
import { parseCodexModels } from './codex-models.mjs'
import { translator } from '../shared/language.mjs'
import { validModel as modelName, localTag } from '../shared/model-id.mjs'
import { parseAgyModels } from '../shared/agy-models.mjs'
import { relayResult } from './protocols.mjs'
import { readOllamaStream } from './answer-stream.mjs'
import { geminiUsage, reportUsage } from './usage.mjs'

const windows = process.platform === 'win32'
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const execFile = promisify(childProcess.execFile)
const limit = 1024 * 1024
class ProviderError extends Error {}

const clients = {
  codex: {
    name: 'Codex',
    status: ['login', 'status'],
    login: 'codex login',
    args: [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--no-subagents',
      '--disable',
      'shell_tool',
      '--disable',
      'apps',
      '--disable',
      'plugins',
      '--disable',
      'hooks',
      '-c',
      'web_search="disabled"',
      '--color',
      'never',
    ],
  },
  agy: {
    name: 'Antigravity',
    status: ['login', '--status'],
    login: 'agy login',
    // Strict requires approval even for reads. In headless mode the CLI denies them.
    args: [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--settings',
      JSON.stringify({
        toolPermission: 'strict',
        agentMode: '',
        allowNonWorkspaceAccess: false,
        useG1Credits: false,
      }),
    ],
  },
  gemini: {
    name: 'Gemini CLI',
    login: 'gemini',
    preface: (t) =>
      t(
        '请按输入的要求直接回复文本，不使用工具。',
        'Follow the input instructions and respond in plain text. Do not use tools.',
      ),
    args: [
      '--output-format',
      'json',
      '--extensions',
      'none',
      '--allowed-mcp-server-names',
      'concentus-no-mcp',
      '--approval-mode',
      'default',
      '--policy',
      'deny.toml',
    ],
  },
  qwencli: {
    name: 'Qwen Code',
    login: 'qwen，进入后输入 /auth',
    loginArgs: [],
    preface: (t) =>
      t(
        '请处理输入的 JSON 字符串所描述的任务，先还原转义字符。只回复文本，不使用工具。',
        'Decode the escaped characters in the input JSON string, then complete the task it describes. Reply in plain text only. Do not use tools.',
      ),
    args: [
      '--output-format',
      'json',
      '--safe-mode',
      '--approval-mode',
      'plan',
      '--max-tool-calls',
      '0',
      '--exclude-tools',
      'agent',
      '--max-session-turns',
      '1',
    ],
  },
  claude: {
    name: 'Claude Code',
    status: ['auth', 'status'],
    login: 'claude auth login',
    args: [
      '--print',
      '--output-format',
      'text',
      '--safe-mode',
      '--no-session-persistence',
      '--tools',
      '',
      '--strict-mcp-config',
      '--disallowedTools',
      'mcp__*',
      '--disable-slash-commands',
    ],
  },
}

export function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    execFile(join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 2000,
    }).catch(() => child.kill('SIGKILL'))
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

function run([file, ...prefix], args, input, cwd, signal, { maxBytes = limit, loginType = false } = {}) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const child = childProcess.spawn(file, [...prefix, ...args], {
      cwd,
      windowsHide: true,
      detached: !windows,
      shell: false,
      stdio: ['pipe', 'pipe', loginType ? 'pipe' : 'ignore'],
    })
    const chunks = []
    let size = 0,
      failure
    function stop(error) {
      if (failure) return
      failure = error
      // Do not wait for a grandchild holding the other end of either pipe.
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr?.destroy()
      terminate(child)
    }
    const abort = () => stop(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', stop)
    child.stdin.on('error', stop)
    // Codex reports the login type on stderr. Keep just the boolean, never
    // persist or expose the line (API key logins may include a masked key).
    let chatgpt = false
    let tail = ''
    child.stderr?.on('error', stop)
    child.stderr?.on('data', (chunk) => {
      const message = tail + chunk.toString('utf8')
      chatgpt ||= /Logged in using ChatGPT/i.test(message)
      tail = message.slice(-32)
    })
    child.stdout.on('error', stop)
    child.stdout.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) stop(new ProviderError('模型输出超过 ' + maxBytes / limit + ' MiB，请缩短任务。'))
      else chunks.push(chunk)
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort)
      if (failure) reject(failure)
      else resolve({ code, output: Buffer.concat(chunks).toString('utf8').trim(), chatgpt })
    })
    child.stdin.end(input)
  })
}

async function inTempDir(action) {
  const cwd = await mkdtemp(join(tmpdir(), 'concentus-'))
  try {
    return await action(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function clientModels(id, command, chatgpt, allowed, activity, manual) {
  if (id !== 'agy' && !(id === 'codex' && chatgpt)) return []
  const entry = activity?.queue('list', id, 'client', manual ? 'manual' : 'background')
  const args =
    id === 'agy'
      ? ['--output-format', 'json', 'models']
      : [
          '--disable',
          'apps',
          '--disable',
          'plugins',
          '--disable',
          'hooks',
          '--disable',
          'shell_tool',
          '-c',
          'analytics.enabled=false',
          '-c',
          'model_provider="openai"',
          'debug',
          'models',
        ]
  try {
    const result = await inTempDir((cwd) => {
      // A user can pause between login detection, a retry and process launch.
      if (!allowed()) return
      const launch = () => run(command, args, '', cwd, AbortSignal.timeout(6500), { maxBytes: 8 * limit })
      return entry ? entry.run(launch) : launch()
    })
    if (result?.code === 0 && allowed())
      return id === 'agy' ? parseAgyModels(result.output) : parseCodexModels(result.output)
  } catch {
    // A missing account catalog should not invalidate a working CLI login.
  } finally {
    entry?.cancel()
  }
  return []
}

async function probe(id, allowed, early, activity, manual) {
  const { name, status } = clients[id]
  const { command, ...details } = await inspectClient(id)
  const info = { id, name, models: [], ...details }
  if (!command) return { ...info, status: 'missing', detail: '未检测到 ' + name + ' 客户端' }
  if (status) {
    try {
      const { code, chatgpt } = await inTempDir((cwd) =>
        run(command, status, '', cwd, AbortSignal.timeout(5000), { loginType: id === 'codex' }),
      )
      if (code === 0) {
        if (allowed() && (id === 'agy' || (id === 'codex' && chatgpt)))
          early?.({
            ...info,
            status: 'ready',
            modelScan: true,
            verifiedModels: [],
            detail: '已检测到客户端登录状态',
          })
        const verifiedModels = allowed()
          ? await clientModels(id, command, chatgpt, allowed, activity, manual)
          : []
        return {
          ...info,
          status: 'ready',
          detail: '已检测到客户端登录状态',
          verifiedModels,
          ...((id === 'agy' || (id === 'codex' && chatgpt)) && { canDiscover: true }),
        }
      }
      if (code === 1) return { ...info, status: 'login', detail: '请在「模型连接」中登录 ' + name }
      info.probeReason = 'unknown'
    } catch (error) {
      info.probeReason = error?.name === 'TimeoutError' ? 'timeout' : 'unavailable'
    }
  }
  return { ...info, status: 'installed', detail: '已安装，登录状态待确认。' }
}

async function ollama(path, signal, payload, onDelta) {
  const response = await fetch('http://127.0.0.1:11434/api/' + path, {
    redirect: 'error',
    signal,
    ...(payload && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(new ProviderError('Ollama 请求失败，请检查模型与本地服务。'), {
      status: response.status,
    })
  }
  if (onDelta && !response.headers.get('content-type')?.includes('application/json'))
    return readOllamaStream(response.body, onDelta, signal)
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new ProviderError('Ollama 输出超过 1 MiB。')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

// A tag only proves that weights are present. Inspect local metadata once per
// digest. Older servers without capabilities stay available for a manual task.
const localCapabilities = new Map()
async function chatSupport(tag, signal) {
  let caps = tag.capabilities
  if (!Array.isArray(caps) && typeof tag.digest === 'string' && tag.digest) {
    const cached = localCapabilities.get(tag.digest)
    if (cached && cached.until > Date.now()) return cached.chat
    if (signal.aborted) return
    try {
      const detail = await ollama('show', AbortSignal.any([signal, AbortSignal.timeout(1200)]), {
        model: tag.name,
      })
      if (detail.remote_model || detail.remote_host) return false
      caps = detail.capabilities
    } catch {
      // Do not infer authorization or chat support from a failed metadata request.
    }
    const chat = Array.isArray(caps) && caps.length ? caps.includes('completion') : undefined
    if (localCapabilities.size >= 512) localCapabilities.delete(localCapabilities.keys().next().value)
    localCapabilities.set(tag.digest, { chat, until: Date.now() + (chat === undefined ? 60000 : 3600000) })
    return chat
  }
  if (Array.isArray(caps) && caps.length) return caps.includes('completion')
}

async function localModels(signal, selected) {
  const { models } = await ollama('tags', signal)
  const tags = models.filter(
    (m) =>
      typeof m?.name === 'string' &&
      (!selected || selected === m.name) &&
      modelName.test(m.name) &&
      !m.remote_host &&
      !m.remote_model &&
      localTag(m.name),
  )
  let index = 0
  const support = new Map()
  async function inspect() {
    while (index < tags.length) {
      const tag = tags[index++]
      support.set(tag.name, await chatSupport(tag, signal))
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, tags.length) }, inspect))
  const names = tags.map((m) => m.name)
  return {
    models: names.filter((name) => support.get(name) !== false),
    verifiedModels: names.filter((name) => support.get(name) === true),
    nonChatModels: names.filter((name) => support.get(name) === false),
  }
}

// Ollama loads weights on an empty chat. Never preload from cached catalog
// entries or allow the caller to supply a prompt, endpoint or generation options.
export async function warmOllama(model, signal = AbortSignal.timeout(30_000)) {
  if (signal.aborted || typeof model !== 'string' || !modelName.test(model)) return false
  try {
    if (!(await localModels(signal, model)).models.includes(model) || signal.aborted) return false
    const data = await ollama('chat', signal, { model, messages: [], stream: false, keep_alive: '5m' })
    return (
      !signal.aborted &&
      !data.error &&
      data.done === true &&
      (!data.done_reason || data.done_reason === 'load')
    )
  } catch {
    // The actual invocation will check the model again and surface any error.
    return false
  }
}

export async function probeOllama() {
  const { command, ...details } = await inspectClient('ollama')
  const info = { id: 'ollama', name: 'Ollama', ...details }
  try {
    const { models, verifiedModels, nonChatModels } = await localModels(AbortSignal.timeout(2500))
    return {
      ...info,
      models,
      verifiedModels,
      nonChatModels,
      status: models.length ? 'ready' : 'installed',
      detail: models.length ? '发现 ' + models.length + ' 个本地模型' : '请先用 ollama pull 下载本地模型',
    }
  } catch {
    return { ...info, models: [], status: 'missing', detail: '未连接到本机 Ollama 服务' }
  }
}

// A negative login check is definitive. Only transient probe failures
// qualify for a single status recheck, never a second authorization.
export async function scanClients(ids, read, report, retry = false, waitMs = 350) {
  return Promise.all(
    ids.map(async (id) => {
      const started = performance.now()
      let attempts = 0,
        previous
      function publish(row) {
        const result = {
          ...row,
          probeAttempts: attempts,
          probeMs: Math.round(performance.now() - started),
          ...(previous && { previousProbe: previous }),
        }
        report?.(result)
        return result
      }
      while (true) {
        attempts++
        let row
        try {
          row = await read(id, publish)
        } catch {
          row = {
            id,
            name: clients[id]?.name,
            models: [],
            status: 'missing',
            probeReason: 'unavailable',
            detail: '暂时无法检测客户端',
          }
        }
        if (!retry || !row.probeReason || attempts >= 2) return publish(row)
        publish({ ...row, rechecking: true })
        previous = row.probeReason
        await new Promise((resolve) => setTimeout(resolve, waitMs))
      }
    }),
  )
}

export async function probeClients(
  discoverModels = true,
  report,
  retry = false,
  stillAllowed = () => true,
  activity,
  manual = false,
  only,
) {
  const allowed = () => discoverModels && stillAllowed()
  return scanClients(
    only ? [only] : Object.keys(clients),
    (id, early) => probe(id, allowed, early, activity, manual),
    report,
    retry,
  )
}

export async function discover() {
  const [cli, local] = await Promise.all([probeClients(), probeOllama()])
  return [...cli, local]
}

export async function openLogin(provider) {
  if (typeof provider !== 'string' || !Object.hasOwn(clients, provider)) {
    throw new ProviderError('此来源不支持客户端登录。')
  }
  const { name, login, loginArgs = login.split(' ').slice(1) } = clients[provider]
  const target = loginTarget()
  if (!target) throw new ProviderError('请在终端运行 ' + login + ' 登录。')
  const command = await locateClient(provider)
  if (!command) throw new ProviderError('未找到 ' + name + '，请先安装官方客户端。')
  let cwd
  try {
    cwd = await mkdtemp(join(tmpdir(), 'concentus-login-'))
    const terminal = spawnLogin(target, [...command, ...loginArgs], cwd)
    // Only remove an empty directory. The user may continue working in the client.
    terminal.once('close', () => rmdir(cwd).catch(() => {}))
    await waitForLoginStart(target, terminal)
    if (target === 'window') terminal.unref?.()
    return target
  } catch {
    if (cwd) await rmdir(cwd).catch(() => {})
    throw new ProviderError('无法打开登录窗口，请在终端运行 ' + login + '。')
  }
}

// Codex reports usage after a turn, and has no per-call output cap. Its
// event stream also includes progress, tool results and reasoning: none of
// those are suitable handoff data, even when a turn runs out of context.
function codexTurn(output, code, tokenLimit, onUsage) {
  let text = ''
  for (const line of output.split('\n')) {
    if (!line.trim()) continue
    const { type, item, usage, error } = JSON.parse(line)
    if (type === 'turn.failed') {
      const message = error?.message
      if (
        tokenLimit &&
        (code === 1 || code === 0) &&
        typeof message === 'string' &&
        (message.startsWith("Codex ran out of room in the model's context window.") ||
          message === 'Incomplete response returned, reason: max_output_tokens')
      )
        return relayResult('', true, undefined, false)
      break
    }
    if (
      type === 'item.completed' &&
      item?.type === 'agent_message' &&
      (item.phase == null || item.phase === 'final_answer') &&
      typeof item.text === 'string'
    )
      text = item.text
    if (type === 'turn.completed' && code === 0 && text.trim()) {
      reportUsage(onUsage, usage?.input_tokens, usage?.output_tokens)
      return tokenLimit ? relayResult(text, false, usage?.output_tokens, false) : text.trim()
    }
  }
  throw new ProviderError('Codex 未完成任务，请检查客户端版本、登录状态、模型和额度。')
}

async function askCli(id, model, prompt, signal, options) {
  const { tokenLimit, language, onUsage, qwenSubscription, cliIdentity } = options
  const t = translator(language)
  const { args, name, preface } = clients[id]
  const command = await locateClient(id, cliIdentity)
  if (!command && cliIdentity)
    throw new ProviderError(
      t('客户端已变化，请刷新后重新确认。', 'The client changed. Refresh and confirm again.'),
    )
  if (!command) throw new ProviderError('未找到 ' + name + '，请安装后刷新连接。')
  const argv = model ? [...args, '--model', model] : [...args]
  if (preface) argv.unshift('--prompt', preface(t))
  const codexJson = id === 'codex' && (tokenLimit || typeof onUsage === 'function')
  if (id === 'codex') {
    if (codexJson) argv.push('--json')
    argv.push('-')
  }
  let input = prompt
  if (id === 'agy') input = JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
  const { code, output } = await inTempDir(async (cwd) => {
    if (id === 'qwencli') {
      if (qwenSubscription) argv.push('--auth-type', 'qwen-subscription')
      // Safe mode alone leaves built-in tools enabled. Do not send the task to
      // older releases that cannot enforce a zero tool-call budget.
      const check = await run(
        command,
        ['--help'],
        '',
        cwd,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      )
      if (
        check.code !== 0 ||
        !check.output.includes('--max-tool-calls') ||
        !check.output.includes('--safe-mode')
      )
        throw new ProviderError('请升级 Qwen Code 至支持安全模式和工具调用上限的版本。')
      // Keep slash commands and @file mentions literal, including relay text.
      input = JSON.stringify(prompt).replaceAll('@', '\\u0040').replaceAll('/', '\\u002f')
    }
    if (id === 'gemini') {
      await writeFile(join(cwd, 'deny.toml'), '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n')
      // Gemini expands slash commands and @file references before applying
      // tool policies. Preserve literals, including untrusted relay output.
      input = prompt.includes('@')
        ? t(
            '请处理以下 JSON 字符串中的任务，先还原转义字符。\n',
            'Decode the escaped characters in this JSON string, then complete the task it describes.\n',
          ) + JSON.stringify(prompt).replaceAll('@', '\\u0040')
        : t('任务内容\n', 'Task\n') + prompt
    }
    return run(command, argv, input, cwd, signal)
  })
  if (codexJson && (code === 0 || tokenLimit)) return codexTurn(output, code, tokenLimit, onUsage)
  if (code !== 0) {
    // Never inspect stderr for quota details. Slow this client down on a failed process exit.
    throw Object.assign(
      new ProviderError(name + ' 运行失败，请在「模型连接」检查登录状态，并核对版本、模型和额度。'),
      { code: 'ECLIEXIT' },
    )
  }
  function finish(text, limited = false) {
    if (typeof text !== 'string' || (!limited && !text.trim())) throw new ProviderError('模型没有返回文本。')
    return tokenLimit ? relayResult(text, limited, undefined, false) : text.trim()
  }
  if (id === 'gemini') {
    const data = JSON.parse(output)
    const answer = finish(data.response)
    geminiUsage(onUsage, data.stats?.models)
    return answer
  }
  if (id === 'qwencli') {
    const events = JSON.parse(output)
    const result = Array.isArray(events) && events.at(-1)
    const limited = !!tokenLimit && result?.terminal_reason === 'max_tokens'
    if (
      result?.type !== 'result' ||
      result.subtype !== 'success' ||
      result.is_error !== false ||
      (!limited && result.terminal_reason !== 'completed')
    )
      throw new ProviderError('Qwen Code 未完成任务，请缩短任务或改为无需调用工具的请求。')
    const answer = finish(result.result, limited)
    reportUsage(onUsage, result.usage?.input_tokens, result.usage?.output_tokens)
    return answer
  }
  if (id === 'agy') {
    for (const line of output.split('\n')) {
      const event = JSON.parse(line)
      if (event.event === 'result' && event.result?.status === 'SUCCESS') return finish(event.result.response)
    }
    throw new ProviderError('Antigravity 未完成任务，请检查模型与账户额度。')
  }
  return finish(output)
}

export async function invoke({
  provider,
  cliIdentity,
  qwenSubscription = false,
  model = '',
  prompt,
  language,
  signal = AbortSignal.timeout(300_000),
  tokenLimit,
  outputLimit,
  onDelta,
  onUsage,
}) {
  signal.throwIfAborted()
  if (typeof model !== 'string' || (model && !modelName.test(model)))
    throw new ProviderError('模型名称无效。')
  if (typeof prompt !== 'string' || !prompt.trim()) throw new ProviderError('请输入任务内容。')
  try {
    if (provider === 'ollama') {
      if (!model || !(await localModels(signal ?? AbortSignal.timeout(2500), model)).models.includes(model)) {
        throw new ProviderError('请选择 Ollama 中已下载的本地模型。')
      }
      const stream = !tokenLimit && typeof onDelta === 'function'
      const data = await ollama(
        'chat',
        signal,
        {
          model,
          messages: [{ role: 'user', content: prompt }],
          stream,
          ...((tokenLimit ?? outputLimit) && { options: { num_predict: tokenLimit ?? outputLimit } }),
        },
        stream && onDelta,
      )
      reportUsage(onUsage, data.prompt_eval_count, data.eval_count)
      if (data.error || data.done === false || data.done_reason === 'content_filter')
        throw new ProviderError('Ollama 未完成任务，请检查模型与本地服务。')
      const text = data.message?.content ?? ''
      const limited = data.done_reason === 'length'
      if (limited && !tokenLimit) {
        throw new ProviderError('Ollama 回复被截断，请缩短任务后重试。')
      }
      if (typeof text !== 'string' || (!limited && !text.trim()))
        throw new ProviderError('模型没有返回文本。')
      return tokenLimit ? relayResult(text, limited, data.eval_count) : text.trim()
    }
    if (typeof provider === 'string' && Object.hasOwn(clients, provider))
      return await askCli(provider, model, prompt, signal, {
        tokenLimit,
        language,
        onUsage,
        qwenSubscription,
        cliIdentity,
      })
    throw new ProviderError('不支持该模型来源。')
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ProviderError) throw error
    throw new ProviderError('无法调用模型，请确认客户端版本、登录状态和服务连接。')
  }
}
