import { t } from './i18n'

export type UpdateReceipt = {
  from: string
  version: string
  stage: 'handoff' | 'verify' | 'mount' | 'copy' | 'signature' | 'restart'
  result: 'pending' | 'delayed' | 'installed' | 'restored' | 'failed' | 'unconfirmed' | 'paused'
  elapsedMs: number
  at: number
}

export function updateReceipt(r: UpdateReceipt) {
  const stage = {
    handoff: t('等待客户端接收', 'Handoff'),
    verify: t('验证更新包', 'Package verification'),
    mount: t('挂载映像', 'Mounting image'),
    copy: t('复制应用', 'Copying app'),
    signature: t('检查签名', 'Checking signature'),
    restart: t('重启检查', 'Restart check'),
  }
  const result = {
    pending: t('正在更新', 'In progress'),
    delayed: t('等待安装程序回报', 'Awaiting installer'),
    installed: t('更新已完成', 'Update installed'),
    restored: t('已恢复原版本', 'Previous version restored'),
    failed: t('安装未完成', 'Install failed'),
    unconfirmed: t('未收到完成确认，请核对当前版本', 'No confirmation. Check the current version.'),
    paused: t('已暂停安装', 'Install paused'),
  }
  return [
    'v' + r.from + ' → v' + r.version,
    result[r.result],
    ...(['installed', 'restored'].includes(r.result) ? [] : [stage[r.stage]]),
    Math.ceil(r.elapsedMs / 1000) + t(' 秒', ' s'),
  ].join(' · ')
}
