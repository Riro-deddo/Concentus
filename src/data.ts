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
import { clientsByProvider } from '../shared/policy.mjs'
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
  (Object.keys(catalog) as Cloud[]).map((id) => [id, { ...catalog[id], logo: logos[id] }]),
) as Record<Cloud, (typeof catalog)[Cloud] & { logo: string }>
const accounts = {
  openwebui: {
    name: 'Open WebUI',
    logo: webui,
    url: 'https://docs.openwebui.com/reference/api/users/',
    hint: '用本机 Open WebUI 的邮箱和密码登录，自动获取该账号可用的模型。',
  },
  pangu: {
    name: '华为云盘古',
    logo: huawei,
    url: 'https://support.huaweicloud.com/api-pangulm/pangulm_05_0009.html',
    hint: '用华为云 IAM 用户登录，调用西南-贵阳一已部署的盘古文本对话服务。',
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
      hint: '需有 Muse Code 的 Power Usage 或 Maximum Usage 订阅。在客户端选择 Wonder Full，复制任务并回填回答。',
    }
  return {
    name: cloud[api].name + ' 网页版',
    url,
    logo: logos[api],
    hint: '在官网选择模型并发送任务，然后将回复粘贴回工作台。无需 API Key。',
  }
}
export const webClients: Client[] = manualIds.map((id) => ({
  id,
  name: siteSource(id).name,
  models: [],
  status: 'web',
  detail: id === 'museManual' ? '在 Muse Code 中手动发送' : '登录状态由浏览器管理',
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
    command: 'codex login',
    url: 'https://developers.openai.com/codex/cli/',
    hint: '在官方客户端选择使用 ChatGPT 账号登录。',
  },
  qwencli: {
    name: 'Qwen Code',
    logo: qwen,
    command: 'qwen',
    url: 'https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/',
    hint: '在最新版客户端输入 /auth，选择 Qwen Account with Subscription 并在浏览器授权。适用于 chat.qwen.ai 的 Plus 或 Pro 订阅。用量按客户端当前配置结算。',
  },
  agy: {
    name: 'Antigravity',
    logo: agy,
    command: 'agy login',
    url: 'https://antigravity.google/docs/cli/overview/',
    hint: 'Google 个人账号使用 Antigravity CLI。可指定账号支持的 Gemini 模型 ID。',
  },
  gemini: {
    name: 'Gemini CLI',
    logo: gemini,
    command: 'gemini',
    url: 'https://geminicli.com/docs/get-started/authentication/',
    hint: '仅适用于仍受支持的企业授权等方式。个人账号请使用 Antigravity。',
  },
  claude: {
    name: 'Claude Code',
    logo: claude,
    command: 'claude auth login',
    url: 'https://code.claude.com/docs/en/setup',
    hint: '通过官方 Claude Code 完成账号授权，使用该客户端可用的模型。',
  },
  ollama: {
    name: 'Ollama',
    logo: ollama,
    command: 'ollama list',
    url: 'https://ollama.com/download',
    hint: '启动本机 Ollama 并下载模型。仅连接 127.0.0.1:11434，无需云端账号。',
  },
}
export type Provider = keyof typeof sources
export type Client = {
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
export type Mode = 'single' | 'parallel' | 'relay'
export type Step = { provider: Provider; model: string; instruction: string }
export type Slot = Step & {
  id: string
  policy?: 'fixed' | 'latest' | 'smart' | 'value' | 'domestic'
  budget?: number
}
export type Spec = { mode: Mode; prompt: string; steps: Step[]; demo: boolean; handoff?: boolean }
export type Result = {
  status: 'waiting' | 'running' | 'done' | 'error' | 'skipped' | 'stopped' | 'handoff'
  webPrompt?: string
  output?: string
  error?: string
}
export type Run = Spec & { id: string; time: number; results: Result[] }
export type View = 'compose' | 'history' | 'connect' | 'results' | 'guide'
export const pages = {
  compose: '新建任务',
  history: '任务历史',
  connect: '模型连接',
  results: '执行结果',
  guide: '使用指南',
}
export const labels = { single: '单模型', parallel: '并行对比', relay: '模型接力' }
export const modes = Object.keys(labels) as Mode[]
export const templates = [
  {
    label: '灵感发散',
    mode: 'parallel',
    text: '请围绕以下主题提出 5 个不同方向的创意。每个创意用一句话说明亮点，再给出一个可以立即动手的验证步骤。\n\n主题：',
    roles: [],
  },
  {
    label: '交叉审阅',
    mode: 'relay',
    text: '请审阅以下方案，区分已知事实和待验证的假设，给出能落地的修改建议。\n\n方案：',
    roles: ['找出最重要的风险，逐条给出理由。', '独立复核上一棒的判断，指出遗漏并按优先级给出修改清单。'],
  },
  {
    label: '写作接力',
    mode: 'relay',
    text: '请根据以下素材写一篇简洁、自然的中文短文。不编造数字或来源。\n\n素材：',
    roles: ['梳理素材，提炼主题并写出初稿。', '对照素材校对事实、精简重复内容，直接输出定稿。'],
  },
] as const
export const statuses = {
  web: '手动操作',
  ready: '已连接',
  login: '待登录',
  installed: '已安装',
  missing: '未连接',
  configured: '已配置',
}
export const stateNames = {
  handoff: '待回填',
  waiting: '等待中',
  running: '执行中',
  done: '已完成',
  error: '失败',
  skipped: '已跳过',
  stopped: '已停止',
}
export function slot(provider: Provider, model = '', instruction = ''): Slot {
  return { provider, model, instruction, id: crypto.randomUUID() }
}
export function available(client?: Client) {
  return (
    client &&
    (fromList(client.id)
      ? client.models.length > 0 && (client.id === 'ollama' || client.status === 'ready')
      : client.status === 'ready' ||
        client.status === 'installed' ||
        client.status === 'configured' ||
        client.status === 'web')
  )
}
export function initialSlots(clients: Client[]) {
  const sorted = [...clients].sort((a, b) => Number(!!available(b)) - Number(!!available(a)))
  const preferred = new Set<Provider>(sorted.filter((c) => !isWeb(c.id) && available(c)).map((c) => c.id))
  if (!preferred.size) for (const client of clients) if (isWeb(client.id)) preferred.add(client.id)
  for (const id of ['codex', 'agy', 'claude'] as const) preferred.add(id)
  return [...preferred].slice(0, 3).map((id) => slot(id, clients.find((c) => c.id === id)?.models[0]))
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
export function modelLogo(step: Step) {
  const provider = rankedModel(step)?.provider as Provider | undefined
  if (provider === 'openrouter') return 'meta'
  return provider || step.provider
}
export function display(step: Step) {
  return sources[step.provider].name + (step.model ? ' · ' + step.model : '')
}
export function fallback(i: number, length: number) {
  return !i
    ? '给出初稿，供后续步骤完善。'
    : i === length - 1
      ? '核对原始任务，修正并给出最终答案。'
      : '检查并改进上一棒的答案。'
}

export async function api(path: string, body?: object, signal?: AbortSignal) {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Local-Client': '1', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal,
  })
  if (!response.ok) throw Error((await response.json()).error || '请求失败')
  return response
}

export async function stream(
  spec: Spec,
  signal: AbortSignal,
  update: (index: number, result: Result) => void,
) {
  const response = await api('run', spec, signal)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) throw Error('服务连接已中断。')
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      const { finished, index, ...result } = JSON.parse(line)
      if (finished) return
      update(index, result)
    }
  }
}

const historyKey = 'concentus:history:v1'
export function readHistory(): Run[] {
  try {
    const value = JSON.parse(localStorage.getItem(historyKey) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}
export function saveHistory(runs: Run[]) {
  const kept = runs.slice(0, 20)
  while (kept.length > 1 && JSON.stringify(kept).length > 1_800_000) kept.pop()
  localStorage.setItem(historyKey, JSON.stringify(kept))
  return kept
}
export function exportRun(run: Run) {
  const items = run.steps.map((s, i) => {
    const r = run.results[i]
    const role = run.mode === 'relay' ? (s.instruction || fallback(i, run.steps.length)) + '\n\n' : ''
    return '## ' + (i + 1) + '. ' + display(s) + '\n\n' + role + (r.output || r.error || stateNames[r.status])
  })
  const md =
    '# ' +
    brand +
    ' · ' +
    labels[run.mode] +
    (run.demo ? ' · 离线演练' : '') +
    '\n\n' +
    [run.prompt, ...items].join('\n\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }))
  a.download = brand + '-' + run.time + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
