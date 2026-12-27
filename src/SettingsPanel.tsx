import { useState } from 'react'
import {
  BookOpen,
  Activity,
  HardDrive,
  Download,
  ExternalLink,
  RefreshCw,
  ChevronRight,
  Languages,
  Moon,
  ShieldCheck,
  SquarePen,
  Sun,
} from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import { language, setLanguage, t } from './i18n'
import { setDraftPreference, useDraftPreference } from './draftStorage'
import { onDemand } from './onDemand'
import type { Client } from './data'
import type { Catalog } from './catalog'

const PrivacyCenter = onDemand(() => import('./PrivacyCenter').then((m) => m.default))

function DraftSetting() {
  const enabled = useDraftPreference()
  const [confirm, setConfirm] = useState(false)
  const [failed, setFailed] = useState(false)
  function change(on: boolean) {
    setFailed(!setDraftPreference(on))
    setConfirm(false)
  }
  return (
    <div className="draft-setting">
      <button
        role="switch"
        aria-checked={enabled}
        aria-describedby="draft-policy"
        onClick={() => (enabled ? setConfirm(!confirm) : change(true))}
      >
        <SquarePen /> {t('本机保存草稿', 'Save drafts on this device')} <i />
      </button>
      <p id="draft-policy">
        {t(
          '任务、追问和工作区正文以明文保存在本机 7 天，含直接插入正文的文字。独立资料卡、接收人和项目文件选择仅留在当前窗口，重开后请重新添加。请勿填写密钥。',
          'Task, follow-up and workspace text, including passages inserted into the text, stays on this device in plain text for 7 days. Add separate cards, their recipients and project file selections again after reopening. Avoid secrets.',
        )}
      </p>
      {confirm && enabled && (
        <>
          <p role="alert">
            {t(
              '关闭将清除本机草稿和暂存方案的恢复凭据，已打开的内容仍可编辑。',
              'Turning this off clears saved drafts and keys for stashed changes. Open drafts remain editable.',
            )}
          </p>
          <div>
            <button onClick={() => setConfirm(false)}>{t('取消', 'Cancel')}</button>
            <button className="danger" onClick={() => change(false)}>
              {t('关闭并清除', 'Turn off and clear')}
            </button>
          </div>
        </>
      )}
      {failed && (
        <p role="alert">
          {t(
            '本机存储不可用，请检查浏览器设置。',
            'Local storage is unavailable. Check your browser settings.',
          )}
        </p>
      )}
    </div>
  )
}

function DesktopDownloads({ desktop }: { desktop: boolean }) {
  const release = 'https://github.com/Riro-deddo/Concentus/releases/latest'
  function link(href: string, label: string) {
    return (
      <a href={href} target="_blank" rel="noreferrer" key={href}>
        <Download />
        {label}
        <ChevronRight />
      </a>
    )
  }
  if (desktop)
    return (
      <a href={release} target="_blank" rel="noreferrer">
        <ExternalLink />
        {t('GitHub 发布页', 'Releases on GitHub')}
        <ChevronRight />
      </a>
    )

  const mac = link(`${release}/download/Concentus-macOS.dmg`, t('下载 macOS 客户端', 'Download for macOS'))
  const windows = link(
    `${release}/download/Concentus-Setup-x64.exe`,
    t('下载 Windows 客户端', 'Download for Windows'),
  )
  return navigator.userAgent.includes('Macintosh') ? [mac, windows] : [windows, mac]
}

type Props = {
  clients: Client[]
  catalog?: Catalog
  changeCatalog: (snapshot: Catalog) => void
  dark: boolean
  desktop: boolean
  toggle: () => void
  manageStorage: () => void
  guide: () => void
  health: () => void
  update?: () => void
  version?: string
}

export default function SettingsPanel(p: Props) {
  const [privacy, setPrivacy] = useState(false)
  if (privacy)
    return (
      <PrivacyCenter
        clients={p.clients}
        catalog={p.catalog}
        changeCatalog={p.changeCatalog}
        back={() => setPrivacy(false)}
      />
    )
  return (
    <div className="settings-list">
      <label className="language-setting">
        <Languages /> {t('语言', 'Language')}
        <select value={language()} onChange={(e) => setLanguage(e.target.value === 'zh' ? 'zh' : 'en')}>
          <option lang="zh-CN" value="zh">
            简体中文
          </option>
          <option lang="en" value="en">
            English
          </option>
        </select>
      </label>
      <button onClick={p.toggle} role="switch" aria-checked={p.dark}>
        {p.dark ? <Moon /> : <Sun />} {t('深色模式', 'Dark mode')} <i />
      </button>
      <DraftSetting />
      <button className="privacy-setting" onClick={() => setPrivacy(true)}>
        <ShieldCheck />
        {t('隐私检查中心', 'Privacy center')}
        <ChevronRight />
      </button>
      <button className="storage-setting" onClick={p.manageStorage} aria-haspopup="dialog">
        <HardDrive />
        {t('本地存储', 'Local storage')}
        <ChevronRight />
      </button>
      <button className="health-setting" aria-haspopup="dialog" onClick={p.health}>
        <Activity />
        {t('健康检查与诊断', 'Health & diagnostics')}
        <ChevronRight />
      </button>
      <button onClick={p.guide}>
        <BookOpen />
        {t('使用指南', 'Guide')} <ChevronRight />
      </button>
      {p.update && (
        <button className="update-setting" aria-haspopup="dialog" onClick={p.update}>
          <RefreshCw />
          {t('检查更新', 'Check for updates')}
          {p.version && <small>v{p.version}</small>}
          <ChevronRight />
        </button>
      )}
      <DesktopDownloads desktop={p.desktop} />
      <a href="https://github.com/Riro-deddo/Concentus" target="_blank" rel="noreferrer">
        <img alt="" src={github} />
        Riro-deddo / Concentus <ChevronRight />
      </a>
    </div>
  )
}
