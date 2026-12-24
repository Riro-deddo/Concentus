import { useState } from 'react'
import {
  contextKey,
  localMember,
  normalizeContext,
  type ContextMember,
  type ContextOptions,
  type ContextPlan,
} from '../shared/context-plan.mjs'
import { locale, t } from './i18n'
import { memberName } from './WorkspaceModels'
import './workspace-context.css'

type Props = {
  paths: readonly string[]
  steps: readonly ContextMember[]
  value: ContextOptions
  onChange: (value: ContextOptions) => void
  plan?: ContextPlan
  disabled?: boolean
}

const tokenCount = (n: number) =>
  t('约 ', '~') + n.toLocaleString(locale()) + t(' 个输入 Token', ' input tokens')
const fileCount = (n: number) => n + t(' 个文件', n === 1 ? ' file' : ' files')
function toggle<T>(items: T[] = [], item: T) {
  return items.includes(item) ? items.filter((x) => x !== item) : [...items, item]
}

export function WorkspaceContext({ paths, steps, value, onChange, plan, disabled }: Props) {
  const [editing, setEditing] = useState('')
  if (!paths.length && !plan) return null
  const path = paths.includes(editing) ? editing : paths[0]
  const { mode, localOnly = [], excluded = [], assignments } = normalizeContext(value, paths, steps)
  const activeLocal = localOnly.filter((p) => !excluded.includes(p))
  const blocked = activeLocal.length > 0 && steps.some((m) => !localMember(m))
  const multiple = steps.length > 1
  const automatic = mode === 'smart'
  const explicit = assignments?.[path]
  const recipients = explicit ?? plan?.members.filter((m) => m.workPaths.includes(path)).map((m) => m.index)
  const badge = (p: string) =>
    [
      localOnly.includes(p) && t('仅本地', 'Local only'),
      excluded.includes(p) && t('已排除', 'Excluded'),
      multiple && assignments?.[p] && t('指定成员', 'Custom'),
      p,
    ]
      .filter(Boolean)
      .join(' · ')

  function assign(ids?: number[]) {
    // Keep hidden overrides when files are temporarily unchecked. Remap
    // all saved recipient lists by model identity before editing one file.
    const existing =
      normalizeContext({ ...value, mode: 'smart', excluded: [] }, Object.keys(value.assignments ?? {}), steps)
        .assignments ?? {}
    if (ids) existing[path] = ids
    else delete existing[path]
    onChange({ ...value, assignments: existing, memberKeys: steps.map(contextKey) })
  }
  return (
    <details className="ws-context">
      <summary>
        <strong>{t('文件分配', 'File access')}</strong>
        {multiple && paths.length > 0 && (
          <span>{automatic ? t('智能分配', 'Smart') : t('全量共享', 'Share all')}</span>
        )}
        {paths.length > 0 && <span>{fileCount(paths.length - excluded.length)}</span>}
        {!!excluded.length && <span>{excluded.length + t(' 个已排除', ' excluded')}</span>}
        {!!activeLocal.length && (
          <span className={blocked ? 'error' : ''}>{activeLocal.length + t(' 个仅本地', ' local only')}</span>
        )}
        {plan && <span>{tokenCount(plan.inputTokens)}</span>}
      </summary>
      {blocked && (
        <div className="ws-context-alert">
          <small className="error">
            {t(
              '仅本地文件要求所有成员都使用本机 Ollama，或本次排除这些文件。',
              'Use local Ollama models for every role or exclude local-only files for this task.',
            )}
          </small>
          <button
            type="button"
            className="text"
            disabled={disabled}
            onClick={() => onChange({ ...value, excluded: [...(value.excluded ?? []), ...activeLocal] })}
          >
            {t('排除仅本地文件', 'Exclude local-only files')}
          </button>
        </div>
      )}
      {multiple && paths.length > 0 && (
        <>
          <div className="ws-context-actions" role="group" aria-label={t('共享范围', 'Sharing mode')}>
            {(['smart', 'all'] as const).map((option) => (
              <button
                type="button"
                disabled={disabled}
                key={option}
                aria-pressed={option === mode}
                onClick={() => onChange({ ...value, mode: option })}
              >
                {option === 'smart' ? t('智能分配', 'Smart') : t('全量共享', 'Share all')}
              </button>
            ))}
          </div>
          <small>
            {automatic
              ? t(
                  '根据任务和文件职责分配原文。最终检验读取全部参与文件。分工和成员回复可能互相引用。',
                  'Sources follow tasks and file roles. Final review reads every included file. Assignments and replies may quote each other.',
                )
              : t(
                  '每位成员都能读取所有未排除的文件。仅本地限制仍然有效。',
                  'Every member reads all included files. Local-only restrictions still apply.',
                )}
          </small>
        </>
      )}
      {steps.length === 1 && paths.length > 0 && (
        <small>
          {t(
            '单模型直接读取全部未排除文件。仅本地文件只可交给本机 Ollama。',
            'A solo model reads every included file. Local-only files require local Ollama.',
          )}
        </small>
      )}
      {plan && (
        <>
          <div className="ws-context-members">
            {plan.members.map((m) => (
              <details key={contextKey(m)}>
                <summary>
                  <strong>
                    #{m.index + 1} {memberName(m)}
                  </strong>
                  {m.reviewer && <span>{t('检验', 'Review')}</span>}
                  <span>{fileCount(m.paths.length)}</span>
                  <span>{tokenCount(m.inputTokens)}</span>
                </summary>
                <div>{m.paths.join(' · ') || t('不发送文件原文', 'No source files')}</div>
                {m.reviewer && m.calls > 1 && m.workPaths.length < m.paths.length && (
                  <div>
                    {t('检验前只读取 ', 'Before review, reads only ') +
                      (m.workPaths.join(' · ') || t('任务描述', 'task instructions'))}
                  </div>
                )}
              </details>
            ))}
          </div>
          <small>
            {t(
              '输入量按各次调用估算，未计入随后生成的内容。',
              'Estimates cover all calls and exclude content generated later.',
            )}
          </small>
        </>
      )}
      {path && (
        <div className="ws-context-file">
          <label>
            {t('调整文件', 'Adjust file')}
            <select value={path} disabled={disabled} onChange={(e) => setEditing(e.target.value)}>
              {paths.map((p) => (
                <option key={p} value={p}>
                  {badge(p)}
                </option>
              ))}
            </select>
          </label>
          <div className="ws-context-checks">
            <label>
              <input
                type="checkbox"
                checked={localOnly.includes(path)}
                disabled={disabled}
                onChange={() => onChange({ ...value, localOnly: toggle(value.localOnly, path) })}
              />
              {t('仅本地 Ollama', 'Local Ollama only')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={excluded.includes(path)}
                disabled={disabled}
                onChange={() => onChange({ ...value, excluded: toggle(value.excluded, path) })}
              />
              {t('排除此文件', 'Exclude this file')}
            </label>
          </div>
          {multiple && automatic && !excluded.includes(path) && (
            <div className="ws-context-checks">
              <small>{t('检验前发送给', 'Send before review')}</small>
              {steps.map((m, i) => {
                const member = plan?.members[i]
                if (member?.reviewer && member.calls === 1) return null
                return (
                  <label key={contextKey(m)}>
                    <input
                      type="checkbox"
                      checked={!!recipients?.includes(i)}
                      disabled={disabled || !recipients}
                      onChange={() => assign(toggle(recipients, i))}
                    />
                    #{i + 1} {memberName(m)}
                  </label>
                )
              })}
              {explicit && (
                <button type="button" className="text" disabled={disabled} onClick={() => assign()}>
                  {t('恢复自动', 'Reset to smart')}
                </button>
              )}
              {plan &&
                !plan.members.some((m) => (!m.reviewer || m.calls > 1) && m.workPaths.includes(path)) && (
                  <small>{t('仅在最终检验时读取', 'Only read during final review')}</small>
                )}
            </div>
          )}
        </div>
      )}
    </details>
  )
}
