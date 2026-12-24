import { translator } from './language.mjs'
import { confirmedModels } from './policy.mjs'

// Use only observations from the current connection. No subprocesses, model
// probes, account identifiers, URLs or raw command output belong in this view.
export function loginChecks(client, language, terminal) {
  const t = translator(language)
  const rows = []
  const add = (label, state, text) => rows.push({ label, state, text })
  const { status, browserLogin, browserError, qwenLogin, qwenError } = client
  const missing = client.cliInstalled === false || status === 'missing'
  const phase = qwenLogin || browserLogin
  const ready = status === 'ready' && !client.qwenBlocked
  const connectionLost = qwenError === 'network'
  const rejected = qwenError === 'expired' || qwenError === 'denied'
  const checking = (client.qwenModelCheck && !rejected) || qwenError === 'subscription'
  const refresh = t('无法连接 Qwen，请联网后刷新状态', 'Cannot reach Qwen. Reconnect and refresh status.')
  const verifying = phase === 'verifying' || browserError === 'unverified'
  const waiting = phase === 'waiting'
  const handoffFailed = browserError === 'open' || (waiting && qwenError === 'failed')
  const terminalFailed = terminal === 'failed' || terminal === 'busy'
  const offline = phase === 'offline'
  const count = confirmedModels(client).length

  const component = t('命令行组件', 'Command-line component')
  if (!missing) add(component, 'ok', t('已检测到', 'Detected'))
  else if (client.desktopInstalled)
    add(component, 'issue', t('仅检测到桌面版，需安装 CLI', 'Desktop app only. Install the CLI.'))
  else add(component, 'issue', t('未检测到，请安装后刷新', 'Not detected. Install it and refresh.'))

  const handoff = terminal ? t('终端交接', 'Terminal handoff') : t('授权交接', 'Sign-in handoff')
  if (missing) add(handoff, 'idle', t('尚未启动', 'Not started'))
  else if (terminalFailed)
    add(
      handoff,
      'issue',
      t('未能启动，请重试或查看官方指引', 'Could not start. Retry or check the official guide.'),
    )
  else if (terminal)
    add(
      handoff,
      'ok',
      terminal === 'terminal'
        ? t('请查看启动和声的终端', 'Check the terminal that started Concentus.')
        : t('已请求启动，请查看新终端', 'Launch requested. Check the new terminal.'),
    )
  else if (ready || verifying || checking) add(handoff, 'ok', t('客户端已返回', 'The client responded.'))
  else if (offline) add(handoff, 'idle', t('联网授权已关闭', 'Online sign-in is disabled.'))
  else if (handoffFailed)
    add(handoff, 'issue', t('未能打开浏览器，请重新打开', 'Browser launch failed. Reopen the page.'))
  else if (waiting)
    add(handoff, 'pending', t('已请求打开浏览器，请查看授权页', 'Browser requested. Check the sign-in page.'))
  else if (phase === 'starting') add(handoff, 'pending', t('正在启动授权流程', 'Starting sign-in.'))
  else if (connectionLost) add(handoff, 'issue', refresh)
  else if (phase === 'failed') add(handoff, 'issue', t('流程中断，请重新登录', 'Sign-in stopped. Try again.'))
  else add(handoff, 'idle', t('尚未启动', 'Not started'))

  const auth = t('登录确认', 'Sign-in confirmation')
  if (missing || offline || terminalFailed) add(auth, 'idle', t('未检查', 'Not checked'))
  else if (ready || checking) add(auth, 'ok', t('客户端已确认登录', 'Sign-in confirmed by the client.'))
  else if (rejected)
    add(
      auth,
      'issue',
      qwenError === 'expired'
        ? t('授权已过期，请重新登录', 'Authorization expired. Sign in again.')
        : t('授权被拒绝，请检查账号权限', 'Authorization denied. Check account access.'),
    )
  else if (terminal || (!phase && status === 'installed'))
    add(
      auth,
      'idle',
      t('终端登录无网页回调，完成后刷新状态', 'No browser callback here. Refresh after terminal sign-in.'),
    )
  else if (phase === 'failed')
    add(auth, 'issue', t('未收到有效确认，请重试', 'No valid confirmation. Try again.'))
  else if (phase === 'verifying')
    add(auth, 'pending', t('授权流程已返回，正在复查登录状态', 'Authorization returned. Checking sign-in.'))
  else if (waiting)
    add(
      auth,
      'pending',
      t('等待官方客户端接收授权回调', 'Waiting for the official client to receive authorization.'),
    )
  else add(auth, 'idle', t('尚未确认', 'Not confirmed'))

  const models = t('具体型号', 'Model access')
  if (count) add(models, 'ok', t(`已确认 ${count} 款`, `${count} verified`))
  else if (checking) {
    if (connectionLost) add(models, 'issue', refresh)
    else if (phase === 'failed')
      add(
        models,
        'issue',
        t(
          '未确认订阅型号，请检查套餐并重试',
          'Could not verify a subscription model. Check your plan and retry.',
        ),
      )
    else add(models, 'pending', t('正在查询订阅的默认型号', 'Checking the default subscription model.'))
  } else if (client.workspaceDefault && !client.qwenBlocked)
    add(models, 'idle', t('仅验证了默认配置，未确认具体型号', 'Only the default configuration is verified.'))
  else
    add(
      models,
      'idle',
      t('未确认具体型号，诊断不会发送测试任务', 'No verified model. Diagnostics do not send test prompts.'),
    )
  return rows
}
