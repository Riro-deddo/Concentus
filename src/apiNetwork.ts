import { api, type Client, type Provider } from './data'
import { t } from './i18n'

type SettingsInput = {
  enabled: boolean
  type: 'http' | 'https'
  host: string
  port: number
  auth: boolean
  autoRefresh: boolean
  maxCalls?: number
  maxOutput?: number
}
export type ApiSettings = SettingsInput & {
  revision: string
  hasCredentials: boolean
  paused: boolean
  retryAt: number
  corrupt: boolean
  reason?: string
}
export type ApiReply = { settings: ApiSettings; client: Client }
export type ApiIssue = Error & Partial<ApiReply> & { code?: string }
export type ApiAction =
  | { action: 'test' | 'save'; settings: SettingsInput & { username?: string; password?: string } }
  | { action: 'pause' | 'resume' | 'clear' | 'query' | 'reload' }

// Only present known, local messages. A proxy response must never surface in the UI.
const errors: Record<string, [string, string]> = {
  external: [
    '网络设置已在另一服务中更改。此连接已停止。请重新读取并核对后保存。',
    'Another service changed these settings. This connection is blocked. Reload, review and save to continue.',
  ],
  reviewing: ['请核对并保存已重新读取的网络设置。', 'Review and save the reloaded network settings.'],
  directTest: [
    '请先保存关闭代理的设置，再测试当前网络。',
    'Save with the proxy off before testing the current network.',
  ],
  busy: [
    '请先暂停此连接，再更改设置。已发出的请求可能计费。',
    'Pause this connection before changing settings. Requests already sent may incur charges.',
  ],
  stale: [
    '连接已更改。请重新打开高级设置，核对后再操作。',
    'The connection changed. Reopen advanced settings to review it.',
  ],
  invalid: ['请检查代理设置和调用上限。', 'Check the proxy settings and usage limits.'],
  host: [
    '仅填写主机名或 IP 地址，端口请单独填写。',
    'Enter only a hostname or IP address. Use the separate port field.',
  ],
  port: ['端口须为 1 至 65535 的整数。', 'Enter a port from 1 to 65535.'],
  credentials: ['请填写代理用户名和密码。', 'Enter both the proxy username and password.'],
  auth: ['仅 HTTPS 代理支持身份验证。', 'Proxy authentication requires an HTTPS proxy.'],
  missing: ['请先配置 API 密钥。', 'Set up an API key first.'],
  paused: ['此连接已暂停。恢复后请手动重试。', 'This connection is paused. Resume and retry manually.'],
  cooldown: ['请等限流结束后手动重试。', 'Wait for the rate limit to expire, then retry manually.'],
  corrupt: [
    '无法读取代理配置，连接已停止。请重新设置或清除代理。',
    'Unreadable proxy settings. The connection is blocked until you repair or clear them.',
  ],
  proxy: [
    '无法连接到你配置的代理。请检查设置，或关闭代理后手动重试。',
    'Cannot reach your proxy. Check the settings or turn it off, then retry manually.',
  ],
  proxyAuth: [
    '代理拒绝认证（407）。请核对代理用户名和密码。',
    'Proxy authentication failed (407). Check the proxy username and password.',
  ],
  proxyCert: [
    '无法验证代理证书，连接已停止。',
    'Could not verify the proxy certificate. The connection was stopped.',
  ],
  targetCert: [
    '无法验证服务商证书，连接已停止。',
    'Could not verify the provider certificate. The connection was stopped.',
  ],
  interrupted: [
    '请求已中断，可能已计费。请核对已收到的内容。',
    'Request interrupted. Check any partial result. Charges may apply.',
  ],
  network: ['无法连接到服务商，请检查网络。', 'Cannot reach the provider. Check your network.'],
  redirect: [
    '已阻止重定向，未向新地址发送请求。',
    'Redirect blocked. No request was sent to the new address.',
  ],
  api401: ['密钥验证失败，请重新配置 API 密钥。', 'API key rejected. Set up your API key again.'],
  api402: ['请核对 API 账号的账单。', 'Check billing for your API account.'],
  api403: [
    '服务商拒绝了本次请求，请核对账号权限。',
    'The provider denied this request. Check account permissions.',
  ],
  api429: ['已触发限流，请稍后手动重试。', 'Rate limited. Retry manually later.'],
  spending: ['已达到费用上限，请核对账号预算。', 'Spending limit reached. Check your account budget.'],
  query: [
    '模型查询失败，请检查连接后手动重试。',
    'Could not list models. Check the connection and retry manually.',
  ],
  save: ['无法保存设置，请检查本机服务。', 'Could not save settings. Check the local service.'],
  offline: ['离线模式下无法联网，请先检查同步设置。', 'Offline mode is enabled. Check your sync settings.'],
}

export function apiError(code?: string) {
  return code && Object.hasOwn(errors, code)
    ? t(...errors[code])
    : t('操作失败，请检查本机服务后重试。', 'Check your local service and try again.')
}

export async function apiAction(
  provider: Provider,
  revision: string,
  action: ApiAction,
  signal?: AbortSignal,
): Promise<ApiReply> {
  try {
    return await (await api('network/' + provider, { revision, ...action }, signal)).json()
  } catch (err) {
    const issue = err as ApiIssue
    throw Object.assign(Error(apiError(issue.code)), {
      code: issue.code,
      settings: issue.settings,
      client: issue.client,
    })
  }
}

export function setApiPaused(provider: Provider, revision: string, paused: boolean) {
  return apiAction(provider, revision, { action: paused ? 'pause' : 'resume' })
}
