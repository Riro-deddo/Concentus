import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Download, LogIn, Plus } from 'lucide-react'
import { api, sources, statuses, type Client, type Provider } from './data'
import { Logo } from './ui'

type Props = {
  clients: Client[]
  canLogin: boolean
  refresh: () => void
  use: (id: Provider) => void
  notify: (message: string) => void
}

const external = { target: '_blank', rel: 'noreferrer' }

function clientHint({ id, status, models }: Client) {
  if (id === 'ollama') {
    if (status === 'missing') return '如已安装，请启动本机 Ollama 服务。'
    if (status === 'installed') return '在 Ollama 中下载模型后即可选用。'
    return models.join(' · ')
  }
  if (id === 'qwencli' && (status === 'installed' || status === 'login'))
    return '在客户端输入 /auth，选择 Qwen Account with Subscription。'
  return sources[id].hint
}

export function ClientList({ clients, canLogin, refresh, use: select, notify }: Props) {
  const [opening, setOpening] = useState<Provider>()
  const [failed, setFailed] = useState<Provider>()
  const checkOnReturn = useRef(false)

  // Only re-probe on return from a user-initiated setup step. Launching
  // a client or visiting its website does not prove the user signed in.
  function setup() {
    checkOnReturn.current = true
  }
  useEffect(() => {
    function onFocus() {
      if (!checkOnReturn.current) return
      checkOnReturn.current = false
      refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  async function login(id: Provider) {
    if (opening) return
    setOpening(id)
    setFailed(undefined)
    setup()
    try {
      const { terminal } = await (await api('login', { provider: id })).json()
      notify(terminal ? '请回到启动和声的终端完成登录。' : '请在 ' + sources[id].name + ' 中完成登录。')
    } catch (e) {
      setFailed(id)
      notify((e as Error).message)
    } finally {
      setOpening(undefined)
    }
  }

  return (
    <div className="connection-list">
      {clients.map((client) => {
        const { id, status } = client
        const source = sources[id]
        if (!('installUrl' in source)) return null
        const local = id === 'ollama'
        const missing = status === 'missing'
        const ready = status === 'ready'
        const unknown = !local && status === 'installed'
        const needsModel = local && status === 'installed'
        const label = missing && !local ? '未安装' : needsModel ? '暂无模型' : statuses[status]
        return (
          <article key={id} aria-label={source.name}>
            <Logo id={id} />
            <div className="name">
              <h3>{source.name}</h3>
              <span className={'status ' + status}>{label}</span>
            </div>
            <div className="client-hint">
              {clientHint(client)}
              {unknown && (
                <div>
                  无法确认登录状态。已登录可直接
                  <button className="text" onClick={() => select(id)}>
                    选用
                  </button>
                  。
                </div>
              )}
              {failed === id && !missing && !ready && (
                <a className="text" href={source.url} {...external} onClick={setup}>
                  查看官方登录指引
                </a>
              )}
            </div>
            <div className="connect-actions">
              {ready ? (
                <button className="primary" onClick={() => select(id)}>
                  <Plus />
                  选用
                </button>
              ) : missing || needsModel ? (
                <a
                  className="outline"
                  href={needsModel ? 'https://ollama.com/library' : source.installUrl}
                  title={needsModel ? '打开 Ollama 模型库' : '打开 ' + source.name + ' 官方安装页'}
                  {...external}
                  onClick={setup}
                >
                  <Download />
                  {needsModel ? '下载模型' : '安装'}
                </a>
              ) : canLogin ? (
                <button className="outline" disabled={!!opening} onClick={() => login(id)}>
                  <LogIn />
                  {opening === id ? '打开中…' : '登录'}
                </button>
              ) : (
                <a
                  className="outline"
                  href={source.url}
                  title="查看官方登录指引"
                  {...external}
                  onClick={setup}
                >
                  <ArrowUpRight />
                  登录指引
                </a>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}
