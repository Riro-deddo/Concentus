import { useEffect, useState } from 'react'
import { t } from './i18n'
import type { Run } from './data'
import { awaitingLegacyHistory } from './historyStore'
import {
  cleanableHistory,
  cleanupReceipt,
  periods,
  pruneExpired,
  retentionDays,
  saveRetention,
} from './historyExpiry'
import { clearPrivacyEvents, privacyCounts } from './privacyEvents'

type Props = {
  runs: Run[]
  changed: (rows: Run[]) => void
  disabled: boolean
  protectedId?: string
}

function PrivacyTotals() {
  const [counts, update] = useState(privacyCounts)
  const [failed, error] = useState(false)
  const [confirm, ask] = useState(false)
  useEffect(() => {
    function refresh() {
      update(privacyCounts())
      ask(false)
    }
    window.addEventListener('concentus:privacy-count', refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener('concentus:privacy-count', refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])
  const labels = [
    t('已拦截', 'Blocked'),
    t('已脱敏', 'Redacted'),
    t('风险提醒', 'Warnings'),
    t('跳过保存', 'Skipped saves'),
  ]
  return (
    <details className="model-profiles privacy-totals" onToggle={() => ask(false)}>
      <summary>{t('隐私事件统计', 'Privacy event counts')}</summary>
      <p>
        {t(
          '仅在本机按类别计数。不记录原文、账号、时间或网络地址。',
          'Only totals by category are stored locally. No text, accounts, times or network addresses.',
        )}
      </p>
      {counts && (
        <dl>
          {labels.map((label, i) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{counts[i]}</dd>
            </div>
          ))}
        </dl>
      )}
      {(!counts || failed) && (
        <p role="alert" className="error">
          {t('无法核实计数，请检查存储权限。', 'Cannot verify counts. Check storage access.')}
        </p>
      )}
      {counts?.some(Boolean) && (
        <div className="storage-buttons">
          {confirm && (
            <button className="outline" onClick={() => ask(false)}>
              {t('取消', 'Cancel')}
            </button>
          )}
          <button
            className={confirm ? 'danger' : 'text'}
            onClick={() => {
              if (!confirm) return ask(true)
              error(!clearPrivacyEvents())
              ask(false)
              update(privacyCounts())
            }}
          >
            {confirm ? t('确认清空计数', 'Confirm reset') : t('清空计数', 'Reset counts')}
          </button>
        </div>
      )}
    </details>
  )
}

export function DataControls({ runs, disabled, changed, protectedId }: Props) {
  const [days, setDays] = useState(retentionDays)
  const [choice, choose] = useState(days)
  const [receipt, showReceipt] = useState(cleanupReceipt)
  const [notice, message] = useState('')
  const [working, wait] = useState(false)
  const pending = awaitingLegacyHistory()
  const locked = disabled || working
  useEffect(() => {
    const refresh = () => {
      const next = retentionDays()
      setDays(next)
      choose(next)
      showReceipt(cleanupReceipt())
    }
    window.addEventListener('storage', refresh)
    window.addEventListener('concentus:cleanup-receipt', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('concentus:cleanup-receipt', refresh)
    }
  }, [])
  async function apply() {
    if (locked || choice === days || (pending && choice)) return
    wait(true)
    try {
      if (days !== retentionDays()) throw new Error()
      saveRetention(choice)
      setDays(choice)
      if (choice) {
        try {
          const next = await pruneExpired(() => protectedId)
          if (next) changed(next)
          message(t('已开启，定期检查过期任务。', 'Enabled. Expired tasks will be checked periodically.'))
        } catch {
          message(
            t(
              '设置已保存，本次清理未完成，将稍后重试。',
              'Preference saved. Cleanup did not finish and will retry later.',
            ),
          )
        }
      } else message(t('自动清理已关闭。', 'Automatic cleanup is off.'))
    } catch {
      setDays(retentionDays())
      choose(retentionDays())
      message(t('未能保存，请检查存储权限后重试。', 'Could not save. Check storage access and try again.'))
    } finally {
      wait(false)
    }
  }
  const period = (n: number) => (n ? n + t(' 天', ' days') : t('关闭', 'Off'))
  let count: number | undefined
  if (choice && !pending) {
    try {
      count = cleanableHistory(runs, protectedId, choice).size
    } catch {
      // Stay disabled when local follow-up drafts cannot be checked.
    }
  }
  return (
    <>
      <details className="model-profiles data-expiry">
        <summary>
          {t('已完成任务自动清理', 'Completed task cleanup')} · {period(days)}
        </summary>
        <p>
          {t(
            '按单条记录的创建时间清理。新的追问可能仍保留旧问答，可在本地隐私体检中选择整段对话。开启时、启动后、返回窗口和使用期间每小时检查。保留未完成断点、未到期的续跑链和本机草稿引用的任务。',
            'Each record expires separately. Later turns can retain earlier answers. Select the full conversation in Local privacy review to remove those copies. Checks run on activation, startup, return and hourly while open. Open checkpoints, newer continuation chains and tasks linked to local drafts stay.',
          )}
        </p>
        <label>
          {t('保留期限', 'Keep for')}
          <select
            value={choice}
            disabled={locked}
            onChange={(e) => {
              choose(Number(e.target.value))
              message('')
            }}
          >
            {periods.map((n) => (
              <option key={n} value={n}>
                {period(n)}
              </option>
            ))}
          </select>
        </label>
        {choice !== days && (
          <>
            {!!choice && (
              <p>
                {count === undefined
                  ? t('请先核对旧版历史和存储权限。', 'Review older records and storage access first.')
                  : t(
                      '当前预计立即永久删除 ' + count + ' 条。已导出的备份不受影响。',
                      'Estimated immediate permanent deletions · ' +
                        count +
                        '. Exported backups stay unchanged.',
                    )}
              </p>
            )}
            <button
              className={choice ? 'danger' : 'outline'}
              disabled={locked || (!!choice && count === undefined)}
              onClick={() => void apply()}
            >
              {choice ? t('确认开启并清理', 'Enable and clean up') : t('关闭自动清理', 'Turn off cleanup')}
            </button>
          </>
        )}
        {notice && <p role="status">{notice}</p>}
        {receipt && (
          <p className={receipt.unchecked ? 'error' : ''}>
            {t(
              '上次自动清理移除 ' + receipt.removed + ' 条，保留 ' + receipt.kept + ' 条。',
              'Last automatic cleanup removed ' + receipt.removed + ' and kept ' + receipt.kept + '. ',
            )}
            {!receipt.unchecked
              ? t('已核验。', 'Verified.')
              : t(
                  '未能核实的副本数为 ' + receipt.unchecked + '，请检查存储权限。',
                  'Unverified copies · ' + receipt.unchecked + '. Check storage access.',
                )}
          </p>
        )}
      </details>
      <details className="model-profiles data-scope">
        <summary>{t('其他本地数据与清理方式', 'Other local data and removal')}</summary>
        <p>
          {t(
            '断点与任务正文一起保存。在搜索任务中逐条删除，或清空历史。后续对话可能另存上文。',
            'Checkpoints stay with task history. Delete tasks in Search tasks or clear history. Later turns can retain earlier context.',
          )}
        </p>
        <p>
          {t(
            '草稿默认关闭。开启后保留 7 天。在设置中关闭「本机保存草稿」可清除本机草稿及暂存方案恢复凭据。',
            'Drafts are off by default. Enabled drafts last 7 days. Disable Save drafts on this device in Settings to remove drafts and stashed-change recovery keys.',
          )}
        </p>
        <p>
          {t(
            '打开对应工作区，在「项目记忆」中清除记忆，在「留言板」中清空讨论。任务留言板需在对应任务内清空。',
            'In each workspace, use Project memory → Clear memory and Board → Clear board. Clear a task board in that task.',
          )}
        </p>
        <p>
          {t(
            '工作区的「项目快照」可逐条删除。每个项目最多保留 20 批，30 天后过期。自动清理历史不影响项目数据。',
            'Delete individual backups under Snapshots in each workspace. Each project keeps up to 20 batches for 30 days. History cleanup leaves project data intact.',
          )}
        </p>
        <p>
          {t(
            '已下载的备份、导出文件和其他设备上的副本需另行删除。',
            'Remove downloaded backups, exported files and copies on other devices separately.',
          )}
        </p>
      </details>
      <PrivacyTotals />
    </>
  )
}
