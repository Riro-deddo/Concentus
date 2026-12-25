import { validPool } from '../shared/saved-flows.mjs'
import { validMaterials } from '../shared/materials.mjs'
import { question } from '../shared/conversation.mjs'
import {
  called,
  cumulativeTotals,
  discussionTotals,
  runTotals,
  validTotals,
  type ExecutionTotals,
} from '../shared/execution-log.mjs'
import { systemText, t } from './i18n'
import openai from '@lobehub/icons-static-svg/icons/openai.svg'
import agy from '@lobehub/icons-static-svg/icons/antigravity-color.svg'
import gemini from '@lobehub/icons-static-svg/icons/gemini-color.svg'
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg'
import ollama from '@lobehub/icons-static-svg/icons/ollama.svg'
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import zhipu from '@lobehub/icons-static-svg/icons/zhipu-color.svg'
import moonshot from '@lobehub/icons-static-svg/icons/kimi-color.svg'
import qwen from '@lobehub/icons-static-svg/icons/qwen-color.svg'
import doubao from '@lobehub/icons-static-svg/icons/doubao-color.svg'
import siliconflow from '@lobehub/icons-static-svg/icons/siliconcloud-color.svg'
import hunyuan from '@lobehub/icons-static-svg/icons/hunyuan-color.svg'
import qianfan from '@lobehub/icons-static-svg/icons/baiducloud-color.svg'
import minimax from '@lobehub/icons-static-svg/icons/minimax-color.svg'
import stepfun from '@lobehub/icons-static-svg/icons/stepfun-color.svg'
import ling from '@lobehub/icons-static-svg/icons/ling-color.svg'
import meta from '@lobehub/icons-static-svg/icons/meta-color.svg'
import xai from '@lobehub/icons-static-svg/icons/grok.svg'
import bedrock from '@lobehub/icons-static-svg/icons/bedrock-color.svg'
import mistral from '@lobehub/icons-static-svg/icons/mistral-color.svg'
import openrouter from '@lobehub/icons-static-svg/icons/openrouter-color.svg'
import subq from './subq.svg'
import webui from '@lobehub/icons-static-svg/icons/openwebui.svg'
import huawei from '@lobehub/icons-static-svg/icons/huaweicloud-color.svg'
import catalog from '../shared/cloud.json'
import board from '../shared/routes.json'
import { clientsByProvider, modelAccess } from '../shared/policy.mjs'
export { clientsByProvider }
import sites from '../shared/web.json'

export type Cloud = keyof typeof catalog
export type Web = keyof typeof sites
export const web = sites as Record<Web, { api: Cloud; url: string }>
const manualIds = Object.keys(web) as Web[]
export const webIds = manualIds.filter((id) => id !== 'museManual')
export function isWeb(id: Provider): id is Web {
  return Object.hasOwn(web, id)
}
const logos = {
  deepseek,
  zhipu,
  moonshot,
  qwen,
  doubao,
  siliconflow,
  hunyuan,
  qianfan,
  minimax,
  stepfun,
  ling,
  meta,
  xai,
  bedrock,
  mistral,
  openrouter,
  subq,
  openai,
  anthropic: claude,
  google: gemini,
}
export const cloud = Object.fromEntries(
  (Object.keys(catalog) as Cloud[]).map((id) => [
    id,
    {
      ...catalog[id],
      logo: logos[id],
      get name() {
        return systemText(catalog[id].name)
      },
      get hint() {
        return systemText(catalog[id].hint)
      },
    },
  ]),
) as Record<Cloud, (typeof catalog)[Cloud] & { logo: string }>
const accounts = {
  openwebui: {
    name: 'Open WebUI',
    logo: webui,
    url: 'https://docs.openwebui.com/reference/api/users/',
    get hint() {
      return t(
        '用本机 Open WebUI 的邮箱和密码登录，自动获取该账号可用的模型。',
        'Sign in to Open WebUI on this computer to load the models available to your account.',
      )
    },
  },
  pangu: {
    get name() {
      return t('华为云盘古', 'Huawei Cloud Pangu')
    },
    logo: huawei,
    url: 'https://support.huaweicloud.com/api-pangulm/pangulm_05_0009.html',
    get hint() {
      return t(
        '用华为云 IAM 用户登录，调用西南-贵阳一已部署的盘古文本对话服务。',
        'Sign in with Huawei Cloud IAM to use your deployed Pangu chat service in CN Southwest (Guiyang 1).',
      )
    },
  },
}
export function isCloud(id: Provider): id is Cloud {
  return Object.hasOwn(cloud, id)
}
export function fromList(id: Provider) {
  return id === 'ollama' || Object.hasOwn(accounts, id)
}
export function category(id: Provider) {
  return isWeb(id)
    ? '网页版'
    : isCloud(id)
      ? '模型 API'
      : Object.hasOwn(accounts, id)
        ? '账号登录'
        : '本机客户端'
}

export const brand = 'Concentus'
function siteSource(id: Web) {
  const { api, url } = web[id]
  if (id === 'museManual')
    return {
      name: 'Muse Wonder Full',
      url,
      logo: meta,
      get hint() {
        return t(
          '需有 Muse Code 的 Power Usage 或 Maximum Usage 订阅。在客户端选择 Wonder Full，复制任务并回填回答。',
          'Requires a Power Usage or Maximum Usage subscription to Muse Code. Select Wonder Full in the client, send the task and paste the reply here.',
        )
      },
    }
  return {
    get name() {
      return cloud[api].name + t(' 网页版', ' web')
    },
    url,
    logo: logos[api],
    get hint() {
      return t(
        '在官网选择模型并发送任务，然后将回复粘贴回工作台。无需 API Key。',
        'Select a model on the provider’s website, send your task and paste the reply here. No API key needed.',
      )
    },
  }
}
export const webClients: Client[] = manualIds.map((id) => ({
  id,
  get name() {
    return siteSource(id).name
  },
  models: [],
  status: 'web',
  get detail() {
    return id === 'museManual'
      ? t('在 Muse Code 中手动发送', 'Send manually in Muse Code')
      : t('登录状态由浏览器管理', 'Your browser manages sign-in')
  },
}))
export const sources = {
  ...cloud,
  ...accounts,
  ...(Object.fromEntries(manualIds.map((id) => [id, siteSource(id)])) as Record<
    Web,
    ReturnType<typeof siteSource>
  >),
  codex: {
    name: 'Codex',
    logo: openai,
    installUrl: 'https://learn.chatgpt.com/docs/codex/cli',
    url: 'https://developers.openai.com/codex/cli/',
    get hint() {
      return t('使用 ChatGPT 账号连接 Codex CLI。', 'Connect the Codex CLI with your ChatGPT account.')
    },
  },
  qwencli: {
    name: 'Qwen Code',
    logo: qwen,
    get installUrl() {
      return t(
        'https://qwenlm.github.io/qwen-code-docs/zh/users/quickstart/',
        'https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/',
      )
    },
    url: 'https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/',
    get hint() {
      return t(
        '支持 chat.qwen.ai 的 Plus 和 Pro 订阅，用量按客户端当前配置结算。',
        'Supports Plus and Pro subscriptions at chat.qwen.ai. Usage is billed according to your client settings.',
      )
    },
  },
  agy: {
    name: 'Antigravity',
    logo: agy,
    installUrl: 'https://antigravity.google/docs/getting-started/?tab=cli',
    url: 'https://antigravity.google/docs/install/?tab=cli',
    get hint() {
      return t(
        '使用 Google 个人账号连接 Antigravity CLI。',
        'Connect the Antigravity CLI with your personal Google account.',
      )
    },
  },
  gemini: {
    name: 'Gemini CLI',
    logo: gemini,
    installUrl: 'https://geminicli.com/docs/get-started/installation/',
    url: 'https://geminicli.com/docs/get-started/authentication/',
    get hint() {
      return t(
        '适用于受支持的企业授权。个人账号请使用 Antigravity。',
        'For supported enterprise accounts. For personal accounts, use Antigravity.',
      )
    },
  },
  claude: {
    name: 'Claude Code',
    logo: claude,
    get installUrl() {
      return t('https://code.claude.com/docs/zh-CN/quickstart', 'https://code.claude.com/docs/en/quickstart')
    },
    get url() {
      return t(
        'https://code.claude.com/docs/zh-CN/authentication',
        'https://code.claude.com/docs/en/authentication',
      )
    },
    get hint() {
      return t('使用 Claude Code 已授权的模型。', 'Use the models authorized in Claude Code.')
    },
  },
  ollama: {
    name: 'Ollama',
    logo: ollama,
    installUrl: 'https://ollama.com/download',
    url: 'https://docs.ollama.com/cli#start-ollama',
    get hint() {
      return t(
        '仅使用本机已下载的模型，无需登录。',
        'Use models downloaded to this computer. No sign-in needed.',
      )
    },
  },
}
// Desktop hosts intercept this reserved address. It is never requested.
export const sideBrowser = 'https://side-browser.concentus.invalid/'
export type Provider = keyof typeof sources
export type Client = {
  probeAttempts?: number
  probeMs?: number
  probeReason?: 'unknown' | 'timeout' | 'unavailable'
  previousProbe?: 'unknown' | 'timeout' | 'unavailable'
  rechecking?: boolean
  modelScan?: boolean
  cliSource?: 'managed' | 'system'
  cliVersion?: string
  cliAlternative?: 'managed' | 'system'
  cliRepairable?: boolean
  setupRepair?: boolean
  cliPinnedVersion?: string
  browserLogin?: 'available' | 'starting' | 'waiting' | 'verifying' | 'failed'
  browserError?: 'unsupported' | 'open' | 'expired' | 'failed' | 'unverified'
  qwenLogin?: 'available' | 'starting' | 'waiting' | 'connected' | 'failed' | 'offline'
  qwenBlocked?: boolean
  qwenModelCheck?: boolean
  qwenError?: 'unsupported' | 'network' | 'expired' | 'subscription' | 'denied' | 'busy' | 'failed'
  desktopInstalled?: boolean
  cliInstalled?: boolean
  setupAction?: 'install' | 'start'
  setupRetry?: number
  setupResuming?: boolean
  setupCancellable?: boolean
  setupStatus?: 'installing' | 'starting' | 'failed' | 'complete' | 'paused'
  setupInfo?: {
    id: string
    action: 'install' | 'repair' | 'start'
    version?: string
    stage: string
    issue?: string
    speed?: number
    retries: number
    elapsedMs?: number
    waitSeconds?: number
    received: number
    attempts: { offset: number; http?: number; ms?: number; received: number; issue?: string }[]
  }
  setupBytes?: number
  setupPercent?: number
  setupError?:
    | 'network'
    | 'verify'
    | 'storage'
    | 'incomplete'
    | 'unsupported'
    | 'start'
    | 'unavailable'
    | 'cancelled'
  workspaceDefault?: boolean
  verifiedModels?: string[]
  retiredModels?: string[]
  deniedModels?: string[]
  limitedModels?: string[]
  nonChatModels?: string[]
  accountModels?: string[]
  discoveryError?: string
  discoveredAt?: string
  canDiscover?: boolean
  id: Provider
  name: string
  status: 'missing' | 'installed' | 'login' | 'ready' | 'configured' | 'web'
  origin?: string
  expiresAt?: number
  models: string[]
  detail: string
}
export function setupBusy(client: Client) {
  return client.setupStatus === 'installing' || client.setupStatus === 'starting'
}
export type Mode = 'single' | 'parallel' | 'relay'
export type Step = { material?: string; provider: Provider; model: string; instruction: string }
export type Slot = Step & {
  id: string
  detected?: boolean
  policy?: 'fixed' | 'latest' | 'smart' | 'value' | 'domestic'
  budget?: number
}
export type Thread = {
  parentId?: string
  question: string
  turns: import('../shared/conversation.mjs').ThreadTurn[]
}
export type Spec = {
  automatic?: boolean
  routing?: 'direct' | 'review' | 'complex'
  sharedMaterial?: string
  limits?: import('../shared/budget-controls.mjs').BudgetLimits
  thread?: Thread
  resume?: import('../shared/relay-checkpoint.mjs').CheckpointPart[]
  resumeTeam?: import('../shared/team-checkpoint.mjs').TeamCheckpoint
  mode: Mode
  language?: 'zh' | 'en'
  prompt: string
  steps: Step[]
  demo: boolean
  handoff?: boolean
  team?: {
    independent?: boolean
    auto?: boolean
    lead: number
    reviewer: number
    rounds?: number
    live?: boolean
    blind?: boolean
    callBudget?: number
  }
  tokenLimit?: number
}
export type Result = {
  elapsedMs?: number
  reportedUsd?: number
  estimatedUsd?: number
  effectiveTokenLimit?: number
  budget?: import('../shared/budget-controls.mjs').BudgetSummary
  trace?: import('../shared/review-trace.mjs').TraceEntry[]
  status: 'waiting' | 'running' | 'done' | 'error' | 'skipped' | 'stopped' | 'handoff'
  attempted?: boolean
  duplicateOf?: number
  sequence?: number
  tasks?: string[]
  seenThrough?: number
  alias?: string
  replyTo?: number
  delta?: string
  webPrompt?: string
  output?: string
  error?: string
  assignment?: string
  note?: string
  inputTokens?: number
  carried?: boolean
  compacted?: boolean
  handover?: { progress: string; next: string }
  exhausted?: boolean
  outputTokens?: number
  limitApplied?: boolean
  continued?: boolean
  final?: boolean
}
export type Run = Spec & {
  autoPool?: import('../shared/saved-flows.mjs').SavedFlow['steps']
  prior?: import('../shared/execution-log.mjs').ExecutionTotals
  budget?: import('../shared/budget-controls.mjs').BudgetSummary
  id: string
  time: number
  results: Result[]
  hiddenFromRecent?: boolean
  interrupted?: boolean
  resumedBy?: string
}
export type View = 'compose' | 'workspace' | 'history' | 'connect' | 'results' | 'guide'
export const pages = {
  get workspace() {
    return t('工作区', 'Workspace')
  },
  get compose() {
    return t('新建任务', 'New task')
  },
  get history() {
    return t('历史记录', 'History')
  },
  get connect() {
    return t('我的模型', 'My models')
  },
  get results() {
    return t('对话', 'Conversation')
  },
  get guide() {
    return brand
  },
}
export const labels = {
  get single() {
    return t('单模型', 'Single')
  },
  get parallel() {
    return t('并行对比', 'Compare')
  },
  get relay() {
    return t('模型接力', 'Relay')
  },
}
export const defaultRounds = 2
export function runRows({ team, steps }: Spec): Step[] {
  if (!team) return steps
  const rows = [steps[team.lead], ...steps]
  for (let round = 1; round <= (team.rounds ?? 0) && round <= 3; round++) rows.push(...steps)
  return [...rows, steps[team.reviewer]]
}
export function exportStage(run: Run, index: number) {
  if (!run.team) return t('第 ', 'Step ') + (index + 1) + t(' 步', '')
  if (index === run.results.length - 1) return t('检验与汇总', 'Review and synthesis')
  if (run.team.blind) {
    if (!index) return t('评判标准', 'Criteria')
    if (index > run.steps.length) return t('匿名互评', 'Blind review')
    return (
      t('独立答案', 'Independent answer') + (run.results[index].alias ? ' · ' + run.results[index].alias : '')
    )
  }
  if (!run.team.rounds)
    return index === 0 ? t('主模型分工', 'Task assignment') : t('子任务 ', 'Subtask ') + index
  if (index === 0 && run.team.auto) return t('本地规划', 'Local plan')
  if (index === 0 && run.team.independent) return t('审查重点', 'Review focus')
  if (index === 0) return t('主模型开场', 'Opening')
  const round = Math.floor((index - 1) / run.steps.length)
  const participant = ((index - 1) % run.steps.length) + 1
  if (run.team.live) {
    const { replyTo } = run.results[index]
    return (
      '#' +
      participant +
      (replyTo
        ? t(' 回复 #', ' responds to #') + replyTo
        : round
          ? t(' 讨论', ' discussion')
          : t(' 提案', ' proposal'))
    )
  }
  return (
    (round ? t('第 ', 'Round ') + round + t(' 轮讨论', '') : t('初始提案', 'Initial proposals')) +
    ' · #' +
    participant
  )
}
export function runTitle(spec: Spec) {
  if (spec.automatic || spec.team?.auto)
    return spec.team ? t('自动 · 并行协作', 'Auto · Team') : t('自动 · 单模型', 'Auto · Single')
  if (spec.team?.blind) return t('并行协作 · 匿名互评', 'Team · Blind review')
  if (spec.team?.live) return t('并行协作 · 实时讨论', 'Team · Live discussion')
  if (spec.team) return t('并行协作', 'Team')
  if (spec.mode === 'relay' && !spec.tokenLimit) return t('分步改写（旧版）', 'Sequential rewrite (legacy)')
  return labels[spec.mode]
}
export const statuses = {
  get web() {
    return t('手动操作', 'Manual')
  },
  get ready() {
    return t('已连接', 'Connected')
  },
  get login() {
    return t('待登录', 'Sign in')
  },
  get installed() {
    return t('已安装', 'Installed')
  },
  get missing() {
    return t('未连接', 'Not connected')
  },
  get configured() {
    return t('已配置', 'Configured')
  },
}
export const stateNames = {
  get handoff() {
    return t('待回填', 'Awaiting reply')
  },
  get waiting() {
    return t('等待中', 'Waiting')
  },
  get running() {
    return t('执行中', 'Running')
  },
  get done() {
    return t('已完成', 'Complete')
  },
  get error() {
    return t('失败', 'Failed')
  },
  get skipped() {
    return t('已跳过', 'Skipped')
  },
  get stopped() {
    return t('已停止', 'Stopped')
  },
}
export function slot(provider: Provider, model = '', instruction = ''): Slot {
  return { provider, model, instruction, id: crypto.randomUUID() }
}
export function available(client?: Client) {
  return (
    client &&
    !client.qwenBlocked &&
    (!client.browserLogin || client.status === 'ready') &&
    (fromList(client.id)
      ? client.models.length > 0 && (client.id === 'ollama' || client.status === 'ready')
      : client.status === 'ready' ||
        client.status === 'installed' ||
        client.status === 'configured' ||
        client.status === 'web')
  )
}
export function initialSlots(clients: Client[]) {
  if (!clients.length) return [slot('codex'), slot('agy')]
  const ready = clients
    .filter((c) => !isWeb(c.id) && available(c))
    .sort((a, b) => Number(b.status === 'ready') - Number(a.status === 'ready'))
  const all = ready.flatMap((c) => {
    const ids = c.verifiedModels?.length ? c.verifiedModels : c.id === 'ollama' ? [] : [c.models[0] || '']
    return ids
      .filter((model) => routeAvailable({ provider: c.id, model, instruction: '' }, c))
      .map((model) => ({ ...slot(c.id, model), detected: true }))
  })
  if (all.length) return all
  return clients.filter((c) => isWeb(c.id) && c.id !== 'museManual').map((c) => slot(c.id))
}
export function reconcileSlots(slots: Slot[], selected: string[], clients: Client[]) {
  const key = (s: Step) => s.provider + '|' + s.model
  const fresh = initialSlots(clients)
  const candidates = new Map(fresh.map((s) => [key(s), s]))
  const kept = slots.filter((s) => !s.detected || selected.includes(s.id) || candidates.has(key(s)))
  for (const s of kept) if (!s.policy || s.policy === 'fixed') candidates.delete(key(s))
  return [...kept, ...candidates.values()]
}

export function routeAvailable(s: Step, c?: Client, manualRetry = false) {
  if (!c || !available(c)) return false
  if (c.qwenLogin === 'connected' && s.model && c.verifiedModels?.includes(s.model) !== true) return false
  const access = modelAccess(c, s.model)
  if (access === 'retired') return false
  if (access === 'denied' && !manualRetry) return false
  if (fromList(s.provider)) return c.models.includes(s.model)
  return !s.model || isWeb(s.provider) || access !== 'absent'
}
export function rankedModel({ provider, model }: Step) {
  if (!model) return
  return board.models.find((m) =>
    provider === 'openrouter'
      ? m.router === model
      : m.model === model &&
        (m.provider === provider || clientsByProvider[m.provider as Provider]?.includes(provider)),
  )
}
export function modelName(step: Step) {
  return rankedModel(step)?.name || step.model || sources[step.provider].name
}
export function display(step: Step) {
  return sources[step.provider].name + (step.model ? ' · ' + step.model : '')
}
export function fallback(i: number, length: number) {
  return !i
    ? t('给出初稿，供后续步骤完善。', 'Prepare a first draft for the next steps.')
    : i === length - 1
      ? t(
          '核对原始任务，修正并给出最终答案。',
          'Check the original task, make corrections and deliver the final answer.',
        )
      : t('检查并改进上一棒的答案。', 'Review and improve the previous answer.')
}

export async function api(path: string, body?: object, signal?: AbortSignal) {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const message = systemText((await response.json()).error || t('请求失败', 'Request failed'))
    throw Object.assign(Error(message), { status: response.status })
  }
  return response
}

export async function stream(
  spec: Spec,
  signal: AbortSignal,
  update: (index: number, result: Result) => void,
  handoff?: (index: number, prompt: string) => Promise<string | null>,
  budgetStamp?: string,
  materialKey?: string,
) {
  // An older server must reject the new route instead of silently running independent calls.
  const path = spec.limits
    ? 'budget-run'
    : spec.resumeTeam
      ? 'resume-team'
      : spec.resume
        ? 'resume-relay'
        : spec.team?.blind
          ? 'blind-review'
          : spec.team?.callBudget
            ? 'live-budget'
            : spec.team?.live
              ? 'live'
              : spec.team?.rounds
                ? 'discussion'
                : spec.team || spec.tokenLimit
                  ? 'workflow'
                  : 'run'
  const response = await api(
    spec.team?.independent ? 'independent/' + path : path,
    {
      ...spec,
      ...(materialKey && (spec.sharedMaterial || spec.steps.some((s) => s.material)) && { materialKey }),
      executionDetails: true,
      ...(!spec.demo && !spec.team && spec.mode !== 'relay' && { streamAnswers: true }),
      ...(spec.limits && { budgetStamp }),
    },
    signal,
  )
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let replyError: unknown
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      throw replyError ?? Error(t('服务连接已中断。', 'Connection to the local service was interrupted.'))
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      const { finished, index, ticket, ...result } = JSON.parse(line)
      if (finished) return
      if (ticket && handoff && result.status === 'handoff') {
        // Do not block delivery of sibling reports while a web reply is being entered.
        void handoff(index, result.webPrompt)
          .then((output) => api('reply', { ticket, output }, signal))
          .catch((error) => {
            replyError = error
            void reader.cancel().catch(() => {})
          })
      } else update(index, result)
    }
  }
}

export const historyKey = 'concentus:history:v1'
function validResult(row: Result) {
  return (
    row &&
    ['done', 'skipped', 'error', 'stopped'].includes(row.status) &&
    [row.reportedUsd, row.estimatedUsd].every((n) => n === undefined || (Number.isFinite(n) && n >= 0)) &&
    (row.reportedUsd === undefined || row.estimatedUsd === undefined) &&
    (row.elapsedMs === undefined || (Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0)) &&
    [row.output, row.note, row.assignment, row.error, row.alias, row.webPrompt, row.delta].every(
      (v) => v === undefined || typeof v === 'string',
    ) &&
    [
      row.attempted,
      row.carried,
      row.compacted,
      row.exhausted,
      row.limitApplied,
      row.continued,
      row.final,
    ].every((v) => v === undefined || typeof v === 'boolean') &&
    [
      row.inputTokens,
      row.outputTokens,
      row.effectiveTokenLimit,
      row.sequence,
      row.replyTo,
      row.duplicateOf,
      row.seenThrough,
    ].every((v) => v === undefined || Number.isSafeInteger(v)) &&
    (!row.tasks || (Array.isArray(row.tasks) && row.tasks.every((v) => typeof v === 'string'))) &&
    (!row.handover || (typeof row.handover.progress === 'string' && typeof row.handover.next === 'string')) &&
    (!row.trace ||
      (Array.isArray(row.trace) &&
        row.trace.every(
          (item) =>
            item &&
            ['adopt', 'dispute', 'open'].includes(item.kind) &&
            Number.isSafeInteger(item.index) &&
            typeof item.quote === 'string' &&
            typeof item.reason === 'string' &&
            [item.counter, item.basis, item.before, item.after].every(
              (v) => v === undefined || typeof v === 'string',
            ),
        )))
  )
}
// Keep valid siblings readable when a record is incomplete or from an
// incompatible build. Never feed unvalidated backup fields to the renderer.
export function decodeHistory(value: unknown) {
  const seen = new Set<string>()
  const valid: Run[] = []
  const rejected: unknown[] = []
  if (!Array.isArray(value)) return { valid, rejected: [value] }
  for (const r of value) {
    if (
      typeof r?.id === 'string' &&
      r.id.length &&
      !seen.has(r.id) &&
      (r.resumedBy === undefined || typeof r.resumedBy === 'string') &&
      typeof r.prompt === 'string' &&
      Array.isArray(r.steps) &&
      validMaterials(r) &&
      (r.prior === undefined || validTotals(r.prior)) &&
      [r.demo, r.hiddenFromRecent, r.interrupted, r.handoff].every(
        (v) => v === undefined || typeof v === 'boolean',
      ) &&
      (r.tokenLimit === undefined || Number.isSafeInteger(r.tokenLimit)) &&
      (!r.budget ||
        (typeof r.budget === 'object' &&
          !Array.isArray(r.budget) &&
          Object.entries(r.budget).every(([key, n]) =>
            key === 'relayLimits'
              ? Array.isArray(n) && n.every(Number.isSafeInteger)
              : typeof n === 'number' && Number.isFinite(n),
          ))) &&
      (!r.limits ||
        (typeof r.limits === 'object' &&
          !Array.isArray(r.limits) &&
          Object.values(r.limits).every((n) => typeof n === 'number' && Number.isFinite(n)))) &&
      (!r.thread ||
        ((r.thread.parentId === undefined || typeof r.thread.parentId === 'string') &&
          typeof r.thread.question === 'string' &&
          Array.isArray(r.thread.turns) &&
          r.thread.turns.every(
            (turn: Thread['turns'][number]) =>
              typeof turn?.question === 'string' &&
              typeof turn.answer === 'string' &&
              (!turn.answerOptions ||
                (Array.isArray(turn.answerOptions) &&
                  turn.answerOptions.every(
                    (o) =>
                      o &&
                      typeof o.text === 'string' &&
                      typeof o.label === 'string' &&
                      Number.isInteger(o.id),
                  ))),
          ))) &&
      ['single', 'parallel', 'relay'].includes(r.mode) &&
      Number.isFinite(r.time) &&
      Math.abs(r.time) <= 8.64e15 &&
      Array.isArray(r.steps) &&
      r.steps.length > 0 &&
      r.steps.every(
        (s: Step) =>
          s &&
          typeof s.provider === 'string' &&
          Object.hasOwn(sources, s.provider) &&
          typeof s.model === 'string' &&
          (s.instruction === undefined || typeof s.instruction === 'string'),
      ) &&
      (r.autoPool === undefined || (r.automatic && validPool(r.autoPool, sources))) &&
      (r.routing === undefined || ['direct', 'review', 'complex'].includes(r.routing)) &&
      (r.automatic === undefined ||
        (r.automatic === true && (r.mode === 'single' || r.team?.auto === true))) &&
      (!r.team ||
        (r.mode === 'parallel' &&
          Number.isInteger(r.team.lead) &&
          r.steps[r.team.lead] &&
          Number.isInteger(r.team.reviewer) &&
          r.steps[r.team.reviewer] &&
          (!r.team.auto ||
            (r.team.independent && r.team.live && r.team.rounds === 2 && !!r.team.callBudget)) &&
          [r.team.live, r.team.blind, r.team.independent, r.team.auto].every(
            (v) => v === undefined || typeof v === 'boolean',
          ) &&
          (r.team.callBudget === undefined || Number.isSafeInteger(r.team.callBudget)) &&
          Number.isInteger(r.team.rounds ?? 0) &&
          (r.team.rounds ?? 0) >= 0 &&
          (r.team.rounds ?? 0) <= 3)) &&
      Array.isArray(r.results) &&
      r.results.length === (r.team ? 2 + r.steps.length * (1 + (r.team.rounds ?? 0)) : r.steps.length) &&
      r.results.every(validResult)
    ) {
      seen.add(r.id)
      valid.push(r)
    } else rejected.push(r)
  }
  return { valid, rejected }
}
export function continuationTotals(run: Run) {
  return cumulativeTotals(runTotals(run, runRows(run)), run.prior)
}
const usd = (amount: number) => '$' + Number(amount.toPrecision(10))
function describeTotals(total: ExecutionTotals) {
  return [
    total.partial && !total.attempts
      ? t('调用次数待核对', 'Call count unconfirmed')
      : (total.partial ? t('至少 ', 'At least ') : '') +
        total.attempts +
        t(' 次尝试', total.attempts === 1 ? ' attempt' : ' attempts'),
    total.reportedUsd > 0 && t('服务商回报 ', 'Reported ') + usd(total.reportedUsd),
    total.estimatedUsd > 0 && t('另估算 ', 'Estimated separately ') + usd(total.estimatedUsd),
    total.unknown > 0 && total.unknown + t(' 次费用未知', ' with unknown cost'),
  ]
    .filter(Boolean)
    .join(' · ')
}
export function executionSummary(run: Run) {
  const current = runTotals(run, runRows(run))
  const all = cumulativeTotals(current, run.prior)
  const reused = run.results.filter((row, i) => row.carried && (!run.team?.auto || i > 0)).length
  const discussion = run.team?.callBudget && discussionTotals(run)
  return [
    t('本次自动调用 · ', 'This run · ') + describeTotals(current),
    discussion &&
      t(
        `本次讨论 · 有效发言 ${discussion.published} · 未补充 ${discussion.passed} · 未发送 ${discussion.blocked}`,
        `Discussion · Published ${discussion.published} · Passed ${discussion.passed} · Not sent ${discussion.blocked}`,
      ),
    reused > 0 && t('沿用 ', 'Reused ') + reused + t(' 步，本次未调用', ' steps without a new call'),
    (run.prior || all.partial) && t('历次累计 · ', 'Across runs · ') + describeTotals(all),
    all.partial &&
      t('部分调用未能确认，请核对服务商记录。', 'Some calls are unconfirmed. Check the provider records.'),
  ].filter((v): v is string => typeof v === 'string')
}
export function executionStep(run: Run, step: Step, row: Result) {
  const attempted = called(run, row, step)
  const duration = row.elapsedMs
  const time =
    !attempted || duration === undefined
      ? '—'
      : duration < 1000
        ? duration + ' ms'
        : Number((duration / 1000).toFixed(2)) + ' s'
  const cost = !attempted
    ? '—'
    : row.reportedUsd !== undefined
      ? t('回报 ', 'Reported ') + usd(row.reportedUsd)
      : row.estimatedUsd !== undefined
        ? t('估算 ', 'Estimated ') + usd(row.estimatedUsd)
        : step.provider === 'ollama'
          ? t('本地 $0', 'Local $0')
          : t('未知', 'Unknown')
  const state = row.carried
    ? t('沿用', 'Reused')
    : isWeb(step.provider)
      ? t('手动 · ', 'Manual · ') + stateNames[row.status]
      : row.status === 'error' && !attempted
        ? t('未发送', 'Not sent')
        : stateNames[row.status]
  return { state, time, cost }
}
export function discussionLimit(run: Run) {
  const policy = run.team?.callBudget
  if (!policy) return undefined
  const local = run.team?.auto ? 1 : 0
  const prior = run.results.filter((r, i) => i >= local && r.carried).length
  return Math.min(policy - local, prior + (run.limits?.calls ?? Infinity))
}

export function exportRun(run: Run, usage = '', trace = '') {
  const rows = runRows(run)
  // Unused reply slots share the same stop reason as the review. Keep actual
  // votes, failed calls and the final row, without exporting placeholder turns.
  const indices = rows.flatMap((_, i) => {
    const item = run.results[i]
    return run.team?.callBudget &&
      i > run.steps.length &&
      i < rows.length - 1 &&
      !item.attempted &&
      (item.status === 'skipped' || item.status === 'stopped')
      ? []
      : [i]
  })
  if (run.team?.live) {
    const order = (i: number) =>
      !i ? 0 : i === rows.length - 1 ? Infinity : (run.results[i].sequence ?? rows.length)
    indices.sort((a, b) => order(a) - order(b))
  }
  const items = indices.map((i) => {
    const s = rows[i]
    const r = run.results[i]
    const stage = exportStage(run, i)
    const record = executionStep(run, s, r)
    const role = run.mode === 'relay' && !run.tokenLimit ? s.instruction || fallback(i, run.steps.length) : ''
    return [
      trace && i > 0 && !r.final && '<a id="source-' + i + '"></a>',
      '## ' + stage + (run.team?.auto && !i ? '' : ' · ' + display(s)),
      !run.demo &&
        [record.state, t('耗时 ', 'Elapsed ') + record.time, t('费用 ', 'Cost ') + record.cost].join(' · '),
      role,
      r.assignment,
      r.note && systemText(r.note),
      r.carried && t('沿用已保存的正文，本次未调用。', 'Restored from a saved step. No new call.'),
      r.inputTokens !== undefined && t('输入 Token 数 ', 'Input tokens · ') + r.inputTokens,
      r.outputTokens !== undefined && t('输出 Token 数 ', 'Output tokens · ') + r.outputTokens,
      r.effectiveTokenLimit !== undefined &&
        !run.demo &&
        !r.carried &&
        (r.limitApplied ? t('输出上限 ', 'Output limit · ') : t('提示预算 ', 'Requested limit · ')) +
          r.effectiveTokenLimit +
          t(' Token', ' tokens'),
      r.final && t('### 最终答复', '### Final answer'),
      r.output,
      r.final && trace,
      r.error && systemText(r.error),
      !r.output && !r.error && stateNames[r.status],
    ]
      .filter(Boolean)
      .join('\n\n')
  })
  const md =
    '# ' +
    brand +
    ' · ' +
    runTitle(run) +
    (run.demo ? t(' · 离线演练', ' · Offline demo') : '') +
    '\n\n' +
    [
      ...(run.thread?.turns ?? []).flatMap((turn) => [
        t('## 先前提问', '## Earlier question') + '\n\n' + turn.question,
        t('## 先前回答', '## Earlier answer') + '\n\n' + turn.answer,
      ]),
      question(run),
      run.team?.callBudget && t('总调用预算 ', 'Call budget · ') + discussionLimit(run) + t(' 次', ' calls'),
      run.tokenLimit && t('每棒申请预算 ', 'Requested per step · ') + run.tokenLimit + t(' Token', ' tokens'),
      !run.demo && '## ' + t('执行记录', 'Execution log'),
      !run.demo && executionSummary(run).join('\n\n'),
      run.limits?.calls !== undefined && t('本次调用上限 ', 'Call limit this run · ') + run.limits.calls,
      run.limits?.outputTokens !== undefined &&
        t('每次输出上限 ', 'Output tokens per call · ') + run.limits.outputTokens,
      run.limits?.usd !== undefined && t('本次金额上限 ', 'USD limit this run · ') + usd(run.limits.usd),
      run.budget?.reservedUsd !== undefined &&
        run.limits?.usd !== undefined &&
        t('已预留 ', 'Reserved ') + usd(run.budget.reservedUsd),
      usage,
      ...items,
    ]
      .filter(Boolean)
      .join('\n\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }))
  a.download = brand + '-' + run.time + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
