// Display only. A publisher never grants a route or changes a requested model ID.
const aliases = new Map(
  Object.entries({
    amazon: 'aws',
    amazonfmr: 'aws',
    anthropicai: 'anthropic',
    baiduqianfan: 'baidu',
    bytedanceseed: 'bytedance',
    cohereforai: 'cohere',
    coherelabs: 'cohere',
    deepseekai: 'deepseek',
    googledeepmind: 'google',
    ibmgranite: 'ibm',
    inclusionai: 'ling',
    liquidai: 'liquid',
    metallama: 'meta',
    metamodels: 'meta',
    minimaxai: 'minimax',
    mistralai: 'mistral',
    moonshotai: 'moonshot',
    recursivesi: 'recursive',
    rekaai: 'reka',
    stepfunai: 'stepfun',
    subquadratic: 'subq',
    xiaomi: 'xiaomimimo',
    zai: 'zhipu',
    zaiorg: 'zhipu',
    zhipuai: 'zhipu',
  }),
)

// Model listings and downloaded models do not always include an author.
const families = new Map(
  Object.entries({
    claude: 'anthropic',
    gpt: 'openai',
    chatgpt: 'openai',
    grok: 'xai',
    gemini: 'google',
    gemma: 'google',
    llama: 'meta',
    muse: 'meta',
    kimi: 'moonshot',
    glm: 'zhipu',
    chatglm: 'zhipu',
    codegeex: 'zhipu',
    qwq: 'qwen',
    qvq: 'qwen',
    ernie: 'baidu',
    doubao: 'bytedance',
    hunyuan: 'tencent',
    hy: 'tencent',
    mixtral: 'mistral',
    codestral: 'mistral',
    magistral: 'mistral',
    ministral: 'mistral',
    step: 'stepfun',
    mimo: 'xiaomimimo',
    phi: 'microsoft',
    nemotron: 'nvidia',
    granite: 'ibm',
    command: 'cohere',
    sonar: 'perplexity',
    inkling: 'thinkingmachines',
  }),
)

const direct = new Map(
  Object.entries({
    codex: 'openai',
    claude: 'anthropic',
    gemini: 'google',
    agy: 'google',
    qwencli: 'qwen',
    qianfan: 'baidu',
    doubao: 'bytedance',
    hunyuan: 'tencent',
    museManual: 'meta',
    pangu: 'huawei',
  }),
)
const platforms = new Set(['openrouter', 'openwebui', 'ollama', 'siliconflow', 'bedrock'])

export function brandKey(value) {
  const key = value.toLowerCase().replace(/[.\s_-]+/g, '')
  return aliases.get(key) ?? key
}

export function publisherKey({ provider, router, model, slug, creator }) {
  const id = (router || model || slug || '').trim().toLowerCase()
  // The same alias also appears in saved steps, which have no catalog metadata.
  if (id.split(':')[0] === 'cognitivecomputations/dolphin-mistral-24b-venice-edition') return 'venice'
  const owner = id.match(/^([a-z0-9][a-z0-9._-]*)\/.+/)?.[1]
  // A fine-tune may mention another vendor. Its explicit owner always wins.
  if (owner && owner !== 'models' && owner !== 'library') return brandKey(owner)
  if (!provider && creator) return brandKey(creator)
  if (provider && !platforms.has(provider)) return direct.get(provider) ?? brandKey(provider)
  const bare = id.replace(/^(?:library|models)\//, '').replace(/^(?:us|eu|apac|global)\./, '')
  const first = bare.match(/^[a-z]+/)?.[0] || bare.split(/[.:_-]/)[0]
  return families.get(first) ?? brandKey(first)
}
