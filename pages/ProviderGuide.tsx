import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'
import type { Lang } from './engine.mjs'
import { external, icons, repo, type Words } from './model'
import './providerGuide.css'

const providers = [
  {
    id: 'deepseek',
    site: 'deepseekWeb',
    console: 'https://platform.deepseek.com/api_keys',
    docs: 'https://api-docs.deepseek.com/zh-cn/',
    model: 'deepseek-flash',
  },
  {
    id: 'doubao',
    site: 'doubaoWeb',
    console: 'https://ark.volcengine.com/region:cn-beijing/apiKey',
    docs: 'https://docs.volcengine.com/docs/ark/text-generation?lang=zh',
    model: 'doubao-seed-2-2-turbo-261215',
  },
  {
    id: 'kimi',
    site: 'moonshotWeb',
    console: 'https://platform.kimi.com/console/api-keys',
    docs: 'https://platform.kimi.com/docs/get-api-key',
    model: 'kimi-k3.1-pro',
  },
]

function ModelExample({ value, words: { t } }: { value: string; words: Words }) {
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'manual'>('idle')
  useEffect(() => {
    if (feedback !== 'copied') return
    const timeout = window.setTimeout(() => setFeedback('idle'), 2200)
    return () => window.clearTimeout(timeout)
  }, [feedback])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback('copied')
    } catch {
      setFeedback('manual')
    }
  }
  return (
    <div className="provider-example">
      <code>{value}</code>
      <button type="button" data-copy-models onClick={copy} aria-live="polite">
        {feedback === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
        {feedback === 'copied' ? t('已复制', 'Copied') : t('复制示例', 'Copy example')}
      </button>
      {feedback === 'manual' && (
        <small role="status">{t('请选中示例文字手动复制。', 'Select and copy the example manually.')}</small>
      )}
    </div>
  )
}

export function ProviderGuide({ words, lang }: { words: Words; lang: Lang }) {
  const { name, t } = words
  const [provider, select] = useState(providers[0])
  const instructions = useRef<HTMLDetailsElement>(null)
  const prefix = provider.id.toUpperCase()
  const gateways = `${repo}/tree/main/gateway${lang === 'en' ? '#personal-gateway' : ''}`
  const platform = provider.id === 'doubao' ? t('火山方舟', 'Volcengine Ark') : name(provider.site)
  const hint = {
    deepseek: t('使用已开通的模型 ID。', 'Use an enabled model ID.'),
    doubao: t(
      '仅北京区，使用模型 ID 或接入点 ID（ep-…）。',
      'Beijing only. Use a model or endpoint ID (ep-…).',
    ),
    kimi: t('使用中国大陆站的密钥和模型 ID。', 'Use a mainland China key and model ID.'),
  }[provider.id]

  return (
    <section className="provider-guide" aria-label={t('个人网关接入指南', 'Personal gateway setup')}>
      <div className="provider-options" role="group" aria-label={t('查看厂商设置', 'Show provider setup')}>
        {providers.map((item) => (
          <button
            type="button"
            key={item.id}
            data-provider={item.id}
            onClick={() => {
              select(item)
              if (instructions.current) instructions.current.open = true
            }}
            aria-pressed={provider.id === item.id}
            aria-controls="provider-instructions"
          >
            <img src={icons[item.site]} alt="" />
            {name(item.site)}
          </button>
        ))}
      </div>
      <p>
        {t(
          '一次连接多家官方 API，按厂商计费。已有网关可直接在下方连接。',
          'One gateway connects multiple paid APIs. Already have one? Connect below.',
        )}
      </p>
      <details ref={instructions} id="provider-instructions">
        <summary>
          {t('首次接入', 'Set up')} · {name(provider.site)}
        </summary>
        <ol>
          <li>
            <a data-console href={provider.console} {...external}>
              {t(`在 ${platform} 创建 API Key`, `Create an API key on ${platform}`)}
              <ArrowUpRight aria-hidden />
            </a>
            <span>{hint}</span>{' '}
            <a href={provider.docs} {...external}>
              {t('官方示例', 'Official example')}
              <ArrowUpRight aria-hidden />
            </a>
          </li>
          <li>
            <a href={gateways} {...external}>
              {t('部署个人网关', 'Deploy your gateway')}
              <ArrowUpRight aria-hidden />
            </a>
            {t('将密钥存为服务端机密 ', 'Store the key as the server secret ')}
            <code>{prefix}_API_KEY</code>
            {t('，再按示例配置模型。', ', then set your model IDs.')}
            <ModelExample key={provider.id} value={`${prefix}_MODELS=${provider.model}`} words={words} />
          </li>
          <li>
            {t(
              '可在同一网关添加多家模型。下方填网关地址和独立访问码，连接后自动读取全部模型。',
              'Repeat for other providers on the same gateway. Enter its URL and dedicated token below to load all configured models.',
            )}
          </li>
        </ol>
      </details>
    </section>
  )
}
