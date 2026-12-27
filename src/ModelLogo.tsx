import { systemText } from './i18n'
import { createContext, useContext, useEffect, useState } from 'react'
import { publisherKey, type ModelIdentity } from '../shared/publisher.mjs'
import { api, type Provider } from './data'
import { Logo } from './ui'
import launcherIcons from 'virtual:launcher-icons'

type Icons = (typeof import('virtual:publisher-icons'))['default']
let loaded: Icons | undefined
let loading: Promise<Icons> | undefined

function useIcons(enabled: boolean) {
  const [icons, setIcons] = useState(loaded)
  useEffect(() => {
    if (!enabled || icons) return
    let active = true
    loading ??= import('virtual:publisher-icons').then((m) => (loaded = m.default))
    void loading.then(
      (map) => {
        if (active) setIcons(map)
      },
      () => {
        loading = undefined
      },
    )
    return () => {
      active = false
    }
  }, [enabled, icons])
  return icons
}

type Props = { model: ModelIdentity & { provider: Provider | null } }
type CachedIcon = { host: string; src: string }
const empty = new Map<string, CachedIcon>()
export const PublisherImages = createContext(empty)

// Fetch the bounded image map only when it changes, never once per row.
export function usePublisherImages(revision?: string) {
  const [images, setImages] = useState(empty)
  useEffect(() => {
    if (!revision) {
      setImages(empty)
      return
    }
    const controller = new AbortController()
    void api('publisher-icons', undefined, controller.signal)
      .then((response) => response.json())
      .then((entries: [string, CachedIcon][]) => {
        if (!controller.signal.aborted)
          setImages(
            new Map(entries.filter(([, icon]) => /^data:image\/(?:png|svg\+xml);base64,/.test(icon.src))),
          )
      })
      .catch(() => {})
    return () => controller.abort()
  }, [revision])
  return images
}

export function ModelLogo({ model }: Props) {
  const [failed, setFailed] = useState('')
  const key = publisherKey(model)
  const providerOnly = !model.router && !model.model && !model.slug && model.provider
  const initialIcon = launcherIcons.get(key)
  const icons = useIcons(!!key && !providerOnly && !initialIcon)
  const icon = initialIcon ?? icons?.get(key)
  const cached = useContext(PublisherImages).get(key)
  const src = icon?.src || cached?.src
  if (providerOnly) return <Logo id={providerOnly} />
  if (src && failed !== src) {
    return (
      <img
        className={'logo publisher' + (icon?.mono ? ' mono' : !icon ? ' cached' : '')}
        data-publisher={key}
        title={icon?.name ? systemText(icon.name) : key + ' · ' + cached?.host}
        alt=""
        src={src}
        onError={() => setFailed(src)}
      />
    )
  }
  const name =
    (icon?.name && systemText(icon.name)) ||
    model.router?.split('/')[0] ||
    model.creator ||
    model.model?.split('/')[0] ||
    model.slug ||
    '?'
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0]?.slice(0, 2)
  return (
    <span className="logo initials" data-publisher={key} title={name} aria-hidden="true">
      <b>{letters?.toUpperCase() || '?'}</b>
    </span>
  )
}
