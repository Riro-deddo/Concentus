import { useMemo, useState } from 'react'
import { ArrowLeft, ShieldCheck, ClipboardCheck, MapPin } from 'lucide-react'
import { cloud, isCloud } from './data'
import { t } from './i18n'
import { ExitLocation } from './ExitLocation'
import { riskLabel } from './PrivacyPreview'
import { scanPrivacy } from '../shared/privacy-review.mjs'
import { NetworkOverview, type NetworkProps } from './NetworkOverview'
import './privacy-center.css'

type Props = NetworkProps & { back: () => void }

function LocalCheck() {
  const [sample, setSample] = useState('')
  // Accept the entire paste. Never present a successful scan of a prefix as
  // a result for the full log. A separate limit bounds synchronous work.
  const tooLong = sample.length > 1024 * 1024
  const risks = useMemo(() => (tooLong ? [] : scanPrivacy(sample)), [tooLong, sample])
  return (
    <section>
      <h4>
        <ClipboardCheck />
        {t('检查一段文字', 'Check text locally')}
      </h4>
      <p>
        {t(
          '文字只在此窗口检查，不会发送或保存。请勿粘贴真实密钥。',
          'Checked in this window only. Never sent or saved. Do not paste real secrets.',
        )}
      </p>
      <textarea
        rows={3}
        value={sample}
        onChange={(e) => setSample(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        aria-label={t('待检查文字', 'Text to check')}
        placeholder={t('粘贴日志片段，例如 09:30:00+08:00', 'Paste an excerpt, e.g. 09:30:00+08:00')}
      />
      {sample.length > 0 && (
        <div className="privacy-findings">
          <small role="status">
            {tooLong
              ? t(
                  '内容过长，未检查任何文字。请分段粘贴后再检查。',
                  'Too long. Nothing was checked. Paste shorter sections and try again.',
                )
              : risks.length
                ? risks.map(riskLabel).join(t('、', ', '))
                : t(
                    '未匹配已知格式，仍请核对原文。',
                    'No known pattern found. Check the original before sharing.',
                  )}
            <span className={tooLong ? 'scan-incomplete' : 'scan-complete'}>
              {tooLong ? t('检查不完整', 'Incomplete') : t('已检查全文', 'Full text checked')}
              {' · '}
              {tooLong ? 0 : sample.length} / {sample.length}
              {t(' 个字符单元', ' character units')}
            </span>
          </small>
          <button className="text" onClick={() => setSample('')}>
            {t('清空', 'Clear')}
          </button>
        </div>
      )}
    </section>
  )
}

export default function PrivacyCenter({ clients, back, catalog, changeCatalog }: Props) {
  const [id, setId] = useState<string>()
  const routes = clients.filter((c) => isCloud(c.id) && c.apiStatus?.enabled)
  const target = id === undefined ? routes[0] : routes.find((c) => c.id === id)
  return (
    <div className="privacy-center">
      <div className="privacy-title">
        <button type="button" className="icon" onClick={back} aria-label={t('返回设置', 'Back to settings')}>
          <ArrowLeft />
        </button>
        <h3>{t('隐私检查中心', 'Privacy center')}</h3>
      </div>
      <section>
        <h4>
          <MapPin />
          {t('代理出口位置', 'Proxy exit location')}
        </h4>
        {routes.length ? (
          <>
            <select
              aria-label={t('已配置代理的 API', 'API with a saved proxy')}
              value={target?.id ?? ''}
              onChange={(e) => setId(e.target.value)}
            >
              {!target && (
                <option value="" disabled>
                  {t('连接已更改，请重新选择', 'Connection changed. Choose again.')}
                </option>
              )}
              {routes.map(
                (c) =>
                  isCloud(c.id) && (
                    <option key={c.id} value={c.id}>
                      {cloud[c.id].name}
                    </option>
                  ),
              )}
            </select>
            {target && isCloud(target.id) && target.apiStatus && (
              <ExitLocation
                provider={target.id}
                status={target.apiStatus}
                key={[target.id, target.apiStatus.revision, target.apiStatus.reason].join(':')}
              />
            )}
          </>
        ) : (
          <p>
            {t(
              '还没有启用代理的 API。前往「我的模型 → API → 高级设置」保存并启用代理后，再回到这里检测。',
              'No API proxy is enabled. Save and enable one under My models → API → Advanced settings, then return here.',
            )}
          </p>
        )}
      </section>
      <LocalCheck />
      <NetworkOverview clients={clients} catalog={catalog} changeCatalog={changeCatalog} />
      <section>
        <h4>
          <ShieldCheck />
          {t('不同接入方式能看到什么', 'What each connection can see')}
        </h4>
        <dl>
          <dt>{t('模型 API · 发送前检查', 'Model APIs · checked before sending')}</dt>
          <dd>
            {t(
              '确认时展开「发送预览」。本机路径、内网和时区只提醒。检测到已知密钥或部分明文凭据时拦截该次调用。',
              'Open Send preview at confirmation. Paths, network addresses and time zones trigger warnings. Known keys and some credential patterns block the API call.',
            )}
          </dd>
          <dt>{t('网页登录 · 由网站处理', 'Web sign-in · handled by the site')}</dt>
          <dd>
            {t(
              '网页可读取浏览器时区和语言。引用时请检查选段。',
              'Websites can read browser time zones and languages. Review selections before sharing.',
            )}
          </dd>
          <dt>
            {t(
              '本机客户端、账号与本地服务 · 独立连接',
              'Clients, accounts and local services · separate connections',
            )}
          </dt>
          <dd>
            {t(
              '工作台会检查传给这些连接的任务文字。它们使用自己的网络设置，可能访问云端，另行读取或发送的内容不在检查范围内。',
              'Concentus checks task text before handing it off. These connections use their own network settings and may contact the cloud. Separate reads and requests are outside these checks.',
            )}
          </dd>
        </dl>
      </section>
    </div>
  )
}
