type Lang = 'zh' | 'en'
export type Model = Readonly<{
  id: string
  name: string
  context?: number
  inputPrice?: number
  outputPrice?: number
}>
export type ChatRequest = {
  model: string
  prompt: string
  maxTokens: number
  signal?: AbortSignal
  onDelta?: (text: string) => void
}
export type ChatResult = {
  text: string
  inputTokens?: number
  outputTokens?: number
  cost?: number
  limited?: boolean
}
export type Connection = Readonly<{
  id: string
  label: string
  kind: 'openrouter' | 'gateway'
  manual: boolean
  baseURL: string
  models: readonly Model[]
  refresh(signal?: AbortSignal): Promise<readonly Model[]>
  chat(request: ChatRequest): Promise<ChatResult>
  dispose(): void
}>
export function createConnection(options: {
  kind: 'openrouter' | 'gateway'
  key: string
  baseURL?: string
  label?: string
  lang?: Lang
  models?: readonly string[]
}): Connection
export function validateBaseURL(url: string, lang?: Lang): string
export function beginOpenRouterLogin(lang?: Lang, signal?: AbortSignal): Promise<Connection>
export function consumeOpenRouterLogin(lang?: Lang): Promise<true | undefined>
export function containsConnectionKey(text: string): boolean
export function isUnauthorized(error: unknown): boolean
