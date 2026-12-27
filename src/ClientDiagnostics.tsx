import { useState, type ReactNode } from 'react'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { loginChecks, type LoginState } from '../shared/client-diagnostics.mjs'
import { type Client, sources } from './data'
import { t, language } from './i18n'
import './client-diagnostics.css'

type Props = {
  client: Client
  notice?: LoginState
  refresh: (reason: 'manual', client: Client['id']) => Promise<void>
  children?: ReactNode
}

export function ClientDiagnostics({ client, notice, refresh, children }: Props) {
  const [checking, setChecking] = useState(false)
  const checks = loginChecks(client, language(), notice)
  const missing = client.status === 'missing' || client.cliInstalled === false
  const source = sources[client.id]
  async function check() {
    setChecking(true)
    try {
      await refresh('manual', client.id)
    } finally {
      setChecking(false)
    }
  }
  return (
    <details className="login-diagnostics">
      <summary>{t('登录诊断', 'Sign-in diagnostics')}</summary>
      <dl>
        {checks.map(({ label, state, text }) => (
          <div key={label} data-check={state}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <div className="client-links">
        <button
          className="text"
          disabled={checking}
          title={t('仅刷新此客户端', 'Refresh only this client')}
          onClick={check}
        >
          <RefreshCw className={checking ? 'spin' : ''} />
          {checking ? t('刷新中', 'Refreshing') : t('刷新状态', 'Refresh status')}
        </button>
        {children}
        <a
          className="text"
          href={missing && 'installUrl' in source ? source.installUrl : source.url}
          target="_blank"
          rel="noreferrer"
        >
          {missing ? t('安装指引', 'Install guide') : t('官方登录指引', 'Sign-in guide')} <ArrowUpRight />
        </a>
      </div>
    </details>
  )
}
