import { useState } from 'react'
import icons from 'virtual:publisher-icons'
import { publisherKey, type ModelIdentity } from '../shared/publisher.mjs'
import type { Provider } from './data'
import { Logo } from './ui'

type Props = { model: ModelIdentity & { provider: Provider | null } }

export function ModelLogo({ model }: Props) {
  const [failed, setFailed] = useState('')
  const key = publisherKey(model)
  const icon = icons.get(key)
  if (!model.router && !model.model && !model.slug && model.provider) return <Logo id={model.provider} />
  if (icon && failed !== key) {
    return (
      <img
        className={'logo publisher' + (icon.mono ? ' mono' : '')}
        data-publisher={key}
        title={icon.name}
        alt=""
        src={icon.src}
        onError={() => setFailed(key)}
      />
    )
  }
  const name =
    icon?.name ||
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
