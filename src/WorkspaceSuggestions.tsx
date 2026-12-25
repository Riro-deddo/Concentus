import { useState } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { t } from './i18n'
import { Modal } from './ui'
import './workspace-suggestions.css'

export type Suggestions = {
  suggestions: {
    path: string
    bytes: number
    reason: 'test' | 'source' | 'name' | 'content' | 'import' | 'explicit'
  }[]
  selectedBytes: number
  truncated: boolean
}

function explain(reason: Suggestions['suggestions'][number]['reason']) {
  return {
    explicit: t('任务中提到的文件', 'Mentioned in the task'),
    name: t('文件名或目录匹配', 'Name or folder matches'),
    content: t('正文命中关键词', 'Content matches keywords'),
    test: t('相关测试', 'Related test'),
    source: t('测试对应的实现', 'Implementation for test'),
    import: t('直接依赖', 'Direct import'),
  }[reason]
}

type Props = {
  value: Suggestions
  selected: string[]
  disabled: boolean
  close: () => void
  add: (paths: string[]) => void
}

export function WorkspaceSuggestions({ value, selected, disabled, close, add }: Props) {
  const [checked, setChecked] = useState<string[]>([])
  const { suggestions, selectedBytes, truncated } = value
  const count = selected.length + checked.length
  const bytes = selectedBytes + suggestions.reduce((n, f) => n + (checked.includes(f.path) ? f.bytes : 0), 0)
  const full = count > 32 || bytes > 256 * 1024
  return (
    <Modal title={t('推荐项目文件', 'Suggested project files')} close={close}>
      <div className="ws-suggest">
        <p>
          {t(
            '在本机匹配任务、文件名、正文和依赖。勾选后加入待发送范围，不会立即调用模型。',
            'Matched the task, names, text and imports locally. Select files for the preview. No model is called.',
          )}
        </p>
        {truncated && (
          <small>{t('只检索了项目列表中的部分文件。', 'Only part of the project could be searched.')}</small>
        )}
        {suggestions.length ? (
          <>
            <div className="ws-suggest-list">
              {suggestions.map(({ path, reason, bytes }) => (
                <label key={path}>
                  <input
                    type="checkbox"
                    checked={checked.includes(path)}
                    disabled={disabled || (count >= 32 && !checked.includes(path))}
                    onChange={(e) =>
                      setChecked(e.target.checked ? [...checked, path] : checked.filter((p) => p !== path))
                    }
                  />
                  <span>
                    {path}
                    <small>
                      {explain(reason)} · {bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KiB'}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            <div className="ws-row">
              <button
                type="button"
                className="text"
                disabled={disabled || (!checked.length && selected.length >= 32)}
                onClick={() =>
                  setChecked(
                    checked.length ? [] : suggestions.slice(0, 32 - selected.length).map((f) => f.path),
                  )
                }
              >
                {checked.length ? t('取消勾选', 'Uncheck all') : t('选择推荐文件', 'Select suggestions')}
              </button>
              <small className={full ? 'error' : ''}>
                {t('合计 ', 'Total ')}
                {count} / 32 · {Math.ceil((bytes / 1024) * 10) / 10} / 256 KiB
              </small>
            </div>
            {full && (
              <small className="error">
                {t('文件过多或过大，请减少选择。', 'Reduce the file count or size.')}
              </small>
            )}
          </>
        ) : (
          <small role="status">
            {t(
              '没有更多匹配。试试输入文件名、函数名或报错关键词，也可手动选择。',
              'No more matches. Try a file name, symbol or error keyword, or select files manually.',
            )}
          </small>
        )}
        <div className="actions">
          <button className="outline" onClick={close}>
            {t('返回', 'Back')}
          </button>
          {!!suggestions.length && (
            <button
              className="primary"
              disabled={disabled || full || !checked.length}
              onClick={() => add(checked)}
            >
              {t('加入选择', 'Add to selection')} · {checked.length}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

export function WorkspaceSteps({
  mode,
  running,
  team,
  pending,
  verifying,
  verified,
  applied,
  answered,
}: {
  mode: string
  running: boolean
  team: boolean
  pending: boolean
  verifying: boolean
  verified: boolean
  applied: boolean
  answered: boolean
}) {
  const read = answered || (!pending && !applied && mode === 'read')
  const labels = [
    t('确认范围', 'Review scope'),
    team ? t('分工协作', 'Collaborate') : read ? t('分析', 'Analyze') : t('生成方案', 'Propose'),
    ...(read
      ? [t('查看结果', 'Read answer')]
      : mode === 'auto' && !pending
        ? [t('自动写入', 'Auto-write')]
        : [
            verifying
              ? t('正在验证', 'Verifying')
              : verified
                ? t('副本已验证', 'Checks passed')
                : applied
                  ? t('审阅差异', 'Review')
                  : t('审阅与验证', 'Review & verify'),
            t('确认应用', 'Apply'),
          ]),
  ]
  const current = running ? 1 : pending ? (verified ? 3 : 2) : applied || answered ? labels.length : 0
  return (
    <ol className="ws-steps" aria-label={t('项目任务流程', 'Project task steps')}>
      {labels.map((label, index) => (
        <li key={index} aria-current={index === current ? 'step' : undefined}>
          {index > 0 && <ChevronRight />}
          <span>{index < current ? <Check /> : index + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  )
}
