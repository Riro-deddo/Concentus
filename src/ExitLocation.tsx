import { useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, MapPin } from 'lucide-react'
import { api, type Client, type Cloud } from './data'
import { apiError, type ApiIssue } from './apiNetwork'
import { locale, t } from './i18n'
import './exit-location.css'

type Location = { ip: string; country: string; countryCode: string; region: string; city: string }
type Props = { provider: Cloud; status: NonNullable<Client['apiStatus']> }

const errors: Record<string, [string, string]> = {
  locationBusy: ['出口 IP 查询正在进行，请稍候。', 'An exit IP check is already in progress.'],
  locationProxy: ['请先保存并启用代理。', 'Save and enable a proxy first.'],
  locationTimeout: ['检测超时，请稍后手动重试。', 'Check timed out. Retry manually later.'],
  locationInvalid: ['未收到有效的出口信息。', 'The lookup returned no valid exit information.'],
  locationUnavailable: ['位置查询服务暂时不可用。', 'The location service is unavailable.'],
  locationLimit: ['查询过于频繁，请稍后再试。', 'Too many checks. Try again later.'],
  locationCert: ['无法验证位置服务的证书。', 'Could not verify the location service certificate.'],
  locationRedirect: ['位置服务发生重定向，检测已停止。', 'Lookup stopped at a redirect.'],
  locationConnect: ['无法通过已保存的代理进行检测。', 'Cannot check through this saved proxy.'],
}

function place(result: Location) {
  let country = result.country
  try {
    if (result.countryCode)
      country =
        new Intl.DisplayNames([locale()], { type: 'region', fallback: 'none' }).of(result.countryCode) ||
        country
  } catch {
    /* Use the returned country name on older WebViews. */
  }
  return (
    [...new Set([country, result.region, result.city].filter(Boolean))].join(' · ') ||
    t('暂无地理位置', 'Location unavailable')
  )
}

// Separate from connection tests. Only an explicit click may contact GeoJS.
// The parent keys this panel by provider and saved route revision.
export function ExitLocation({ provider, status }: Props) {
  const reason = status.reason === 'cooldown' && status.retryAt <= Date.now() ? undefined : status.reason
  if (!status.enabled || reason || status.paused)
    return <small>{status.enabled ? apiError(reason || 'paused') : t(...errors.locationProxy)}</small>
  return <ActiveLookup key={provider + ':' + status.revision} provider={provider} status={status} />
}

function ActiveLookup({ provider, status }: Props) {
  const [result, setResult] = useState<Location>()
  const [show, setShow] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const current = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      current.current?.abort()
      current.current = null
    },
    [],
  )

  async function check() {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    setError('')
    setShow(false)
    setBusy(true)
    setResult(undefined)
    try {
      const res = await api(
        'network/' + provider,
        { action: 'location', revision: status.revision },
        controller.signal,
      )
      const { location } = await res.json()
      if (controller.signal.aborted) return
      if (!location || typeof location.ip !== 'string' || !location.ip) {
        setError(t(...errors.locationInvalid))
        return
      }
      setResult(location)
    } catch (err) {
      if (controller.signal.aborted) return
      const code = (err as ApiIssue).code
      setError(code && Object.hasOwn(errors, code) ? t(...errors[code]) : apiError(code))
    } finally {
      if (current.current === controller) {
        setBusy(false)
        current.current = null
      }
    }
  }
  return (
    <section className="exit-location">
      <small>
        {t(
          '点击检测后，GeoJS 会看到本次代理出口 IP。不会发送模型密钥或任务内容。',
          'Only on request, GeoJS sees the proxy exit IP. No model key or task content is sent.',
        )}
      </small>
      <button type="button" className="outline" onClick={check} disabled={busy}>
        {busy ? <i className="spinner" /> : <MapPin />}
        {busy ? t('正在检测…', 'Checking…') : t('检测出口 IP', 'Check exit IP')}
      </button>
      {error && (
        <small className="error" role="alert">
          {error}
        </small>
      )}
      {result && (
        <div className="exit-result">
          <strong role="status">{place(result)}</strong>
          <div>
            <code dir="ltr">{show ? result.ip : t('IP 已隐藏', 'IP hidden')}</code>
            <button type="button" className="text" aria-pressed={show} onClick={() => setShow((v) => !v)}>
              {show ? <EyeOff /> : <Eye />}
              {show ? t('隐藏 IP', 'Hide IP') : t('显示 IP', 'Show IP')}
            </button>
          </div>
          <small>
            {t(
              '位置仅为估算。分流或轮换代理访问模型时，出口可能不同。关闭面板即清除结果。',
              'Approximate only. Split routing or rotation can give model traffic a different exit. Closing this panel clears the result.',
            )}
          </small>
        </div>
      )}
    </section>
  )
}
