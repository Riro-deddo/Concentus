import { t } from './i18n'
import type { Client } from './data'

const phases = {
  prepare: ['准备中', 'Preparing'],
  connect: ['正在连接', 'Connecting'],
  headers: ['等待响应', 'Waiting for response'],
  receive: ['正在下载', 'Downloading'],
  received: ['已下载', 'Downloaded'],
  verify: ['校验安装包', 'Checking package'],
  unpack: ['解包', 'Unpacking'],
  validate: ['核对组件', 'Checking CLI'],
  activate: ['切换版本', 'Activating'],
  start: ['启动服务', 'Starting service'],
  discover: ['重新识别', 'Detecting CLI'],
  complete: ['已完成', 'Completed'],
  paused: ['已暂停', 'Paused'],
  waiting: ['等待重试', 'Waiting to retry'],
  cleanup: ['清理下载', 'Removing download'],
} as const
const issues = {
  dns: ['域名解析失败，请检查网络或 DNS。', 'Name lookup failed. Check the network or DNS.'],
  connect: ['连接中断，可稍后重试。', 'Connection interrupted. Try again later.'],
  timeout: ['连接或接收超时，可稍后重试。', 'Connection or transfer timed out. Try again later.'],
  denied: [
    '官方源拒绝访问，请检查网络限制或使用官方安装指引。',
    'The source denied access. Check network restrictions or use official instructions.',
  ],
  notFound: [
    '官方源缺少此版本，请检查和声更新或手动安装。',
    'Package no longer available. Check for Concentus updates or install manually.',
  ],
  throttled: ['官方源暂时限流。', 'The source is rate limiting downloads.'],
  upstream: ['官方源暂时不可用，请稍后重试。', 'The source is temporarily unavailable. Try again later.'],
  interrupted: ['下载中断。', 'Download interrupted.'],
  tls: [
    '无法验证安全连接，请检查系统时间和证书。',
    'Cannot verify the connection. Check your clock and certificates.',
  ],
  http: ['官方源响应异常，请查看安装指引。', 'Unexpected response. See installation instructions.'],
  locked: ['本地文件被占用，请释放后重试。', 'File in use. Close the other app and retry.'],
  permission: ['当前用户无写入权限。', 'Your account cannot write here.'],
  space: ['可用磁盘空间不足。', 'Insufficient disk space.'],
  cleanup: ['清理未完成，请释放占用后重试清理。', 'Cleanup incomplete. Release the file and retry cleanup.'],
  storage: ['本地读写失败，请检查磁盘和目录权限。', 'Local I/O failed. Check disk and folder permissions.'],
  discover: ['请重新检测已安装的组件。', 'Check the installed CLI again.'],
  unknown: ['安装未完成，请查看本地诊断。', 'Setup incomplete. Check local diagnostics.'],
  network: ['下载连接失败。', 'Download failed.'],
  verify: ['安装包校验失败。', 'Package verification failed.'],
  unavailable: ['组件暂不可用。', 'CLI unavailable.'],
  incomplete: ['安装目录已有文件，需先核对。', 'Check the existing installation folder.'],
  cancelled: ['已取消。', 'Cancelled.'],
  start: ['启动失败。', 'Start failed.'],
  unsupported: ['此平台不支持自动安装。', 'Automatic setup is unsupported on this platform.'],
} as const
export function setupIssue(value?: string) {
  const pair = value && Object.hasOwn(issues, value) ? issues[value as keyof typeof issues] : undefined
  return pair ? t(pair[0], pair[1]) : ''
}
export function stageName(value?: string) {
  const pair = value && Object.hasOwn(phases, value) ? phases[value as keyof typeof phases] : undefined
  return pair ? t(pair[0], pair[1]) : ''
}
export function rate(client: Client) {
  const speed = client.setupInfo?.speed
  const remaining = (client.setupBytes || 0) - (client.setupInfo?.received || 0)
  if (!speed || speed <= 0 || remaining <= 0) return ''
  const seconds = Math.ceil(remaining / speed)
  const unit =
    speed < 1048576
      ? Math.max(1, Math.round(speed / 1024)) + ' KiB/s'
      : (speed / 1048576).toFixed(1) + ' MiB/s'
  const time =
    seconds < 60
      ? t(seconds + ' 秒', seconds + ' s')
      : t(Math.ceil(seconds / 60) + ' 分钟', Math.ceil(seconds / 60) + ' min')
  return ' · ' + unit + ' · ' + t('约剩 ' + time, '~' + time + ' left')
}

// Do not spread provider or installation objects into exported data.
export function diagnostic(c: Client) {
  const s = c.setupInfo
  const number = (v?: number) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)
  const status = ['paused', 'starting', 'installing', 'complete', 'failed'].find((k) => k === c.setupStatus)
  if (!status) return
  const safeIssue = (v?: string) => (v && Object.hasOwn(issues, v) ? v : undefined)
  const phase = s?.stage && Object.hasOwn(phases, s.stage) ? s.stage : undefined
  return {
    status,
    action: c.setupRepair ? 'repair' : s?.action === 'start' ? 'start' : 'install',
    id:
      s?.id && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s.id)
        ? s.id
        : undefined,
    version: s?.version && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(s.version) ? s.version : undefined,
    phase,
    issue: safeIssue(s?.issue) ?? safeIssue(c.setupError),
    percent: number(c.setupPercent),
    retry: number(c.setupRetry),
    retries: number(s?.retries),
    waitSeconds: number(s?.waitSeconds),
    elapsedMs: number(s?.elapsedMs),
    received: number(s?.received),
    bytes: number(c.setupBytes),
    retained: !!c.setupCancellable && status !== 'installing',
    attempts: Array.isArray(s?.attempts)
      ? s.attempts
          .slice(-12)
          .map((a) => ({
            http: number(a?.http),
            offset: number(a?.offset),
            received: number(a?.received),
            ms: number(a?.ms),
            issue: safeIssue(a?.issue),
          }))
      : [],
  }
}

export function diagnosticLabel(d: NonNullable<ReturnType<typeof diagnostic>>) {
  const title =
    d.action === 'repair'
      ? t('修复', 'Repair')
      : d.action === 'start'
        ? t('启动', 'Start')
        : t('安装', 'Setup')
  const phase =
    stageName(d.phase) ||
    {
      paused: t('已暂停', 'Paused'),
      starting: t('启动中', 'Starting'),
      failed: t('失败', 'Failed'),
      complete: t('已完成', 'Completed'),
      installing: t('进行中', 'In progress'),
    }[d.status as 'paused' | 'starting' | 'failed' | 'complete' | 'installing']
  const item = d.attempts.at(-1)
  return [
    title + (d.version ? ' v' + d.version : ''),
    phase,
    d.percent !== undefined ? d.percent + '%' : '',
    d.retry ? t('第 ' + d.retry + ' 次重试', 'Retry ' + d.retry) : '',
    item?.http && item.http >= 400 ? 'HTTP ' + item.http : '',
    setupIssue(d.issue),
    d.retained ? t('已保留下载', 'Download retained') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
