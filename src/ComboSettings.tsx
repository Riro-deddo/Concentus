import { t } from './i18n'
import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Search, X } from 'lucide-react'
import { comboMode, comboMove, comboToggle } from '../shared/combo-selection.mjs'
import type { Draft } from './Composer'
import { blindHint, CallBudget, executionModes, DiscussionSelect } from './TaskControls'
import { ModelLogo } from './ModelLogo'
import { policyLabels } from './catalog'
import {
  available,
  defaultRounds,
  display,
  fromList,
  initialSlots,
  isWeb,
  modelName,
  routeAvailable,
  slot,
  sources,
  type Client,
  type Slot,
} from './data'

export type ComboSources = { clients: Client[]; custom: Slot[] }

// Keep saved entries (including repeated models) intact, then add distinct routes from this device.
function choices(saved: Slot[], clients: Client[], custom: Slot[]) {
  const key = (s: Slot) => JSON.stringify([s.provider, s.model, s.policy ?? 'fixed', s.budget])
  const seen = new Set(saved.map(key))
  const rows = [...saved]
  const add = (s: Slot) => {
    if (seen.has(key(s))) return
    seen.add(key(s))
    rows.push(s)
  }
  for (const s of custom) {
    if (s.detected || isWeb(s.provider)) continue
    if (
      (s.policy && s.policy !== 'fixed') ||
      routeAvailable(
        s,
        clients.find((c) => c.id === s.provider),
      )
    )
      add(s)
  }
  if (clients.length) for (const s of initialSlots(clients)) add(s)
  for (const c of clients) {
    if (!available(c)) continue
    if (fromList(c.id)) for (const model of c.models) add(slot(c.id, model))
    if (isWeb(c.id)) add(slot(c.id))
  }
  return rows
}

type Props = ComboSources & { draft: Draft; change: (draft: Draft) => void }

export function ComboSettings({ draft, change, clients, custom }: Props) {
  const [query, setQuery] = useState('')
  const rows = useMemo(() => choices(draft.slots, clients, custom), [draft.slots, clients, custom])
  const modelsLabel = t('参与模型', 'Models')
  const leadLabel = t('主模型', 'Lead model')
  const reviewerLabel = t('检验模型', 'Reviewer')
  const stepBudget = t('每棒输出预算', 'Output per step')
  const single = draft.mode === 'single'
  const relay = draft.mode === 'relay'
  const team = draft.mode === 'parallel' && !draft.compare
  const byId = new Map(rows.map((s) => [s.id, s]))
  const selectedIds = new Set(draft.selected)
  const selected = draft.selected.map((id) => byId.get(id)!)
  const counts = new Map<string, number>()
  for (const s of selected) counts.set(modelName(s), (counts.get(modelName(s)) ?? 0) + 1)
  const needle = query.trim().toLowerCase()
  const matches = rows.filter(
    (s) => !needle || (display(s) + ' ' + modelName(s)).toLowerCase().includes(needle),
  )
  const mode = draft.mode === 'parallel' && draft.compare ? 'compare' : draft.mode
  function toggle(id: string) {
    change(comboToggle({ ...draft, slots: rows }, id))
  }
  function roleOptions() {
    return selected.map((s, i) => {
      const name = modelName(s)
      const repeated = counts.get(name)! > 1
      return (
        <option key={s.id} value={s.id} title={display(s)}>
          {repeated ? i + 1 + '. ' + name + ' · ' + sources[s.provider].name : name}
        </option>
      )
    })
  }
  return (
    <>
      <div className="combo-modes" role="group" aria-label={t('执行模式', 'Run mode')}>
        {executionModes().map(([id, label, Icon, description]) => (
          <button
            key={id}
            type="button"
            title={description}
            aria-pressed={id === mode}
            onClick={() =>
              change(
                comboMode({ ...draft, rounds: draft.rounds ?? defaultRounds, live: draft.live ?? true }, id),
              )
            }
          >
            <Icon />
            {label}
          </button>
        ))}
      </div>
      <div className="combo-pool-heading">
        <b>{modelsLabel}</b>
        <small>
          {single
            ? t('单选', 'Choose one')
            : t(`已选 ${selected.length} 个`, `${selected.length} selected`) +
              (selected.length < 2 ? t(' · 至少 2 个', ' · Min. 2') : '')}
        </small>
        <div className="combo-query">
          <Search />
          <input
            type="search"
            placeholder={t('搜索模型', 'Search')}
            aria-label={t('搜索组合模型', 'Search preset models')}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
          />
        </div>
      </div>
      <div className="combo-pool" role="group" aria-label={modelsLabel}>
        {matches.map((s) => {
          const checked = selectedIds.has(s.id)
          const policy = s.policy && s.policy !== 'fixed' ? policyLabels[s.policy] : undefined
          const client = clients.find((c) => c.id === s.provider)
          const hint =
            policy ||
            (isWeb(s.provider)
              ? t('手动回填', 'Manual reply')
              : routeAvailable(s, client)
                ? sources[s.provider].name
                : t('待连接', 'Not connected'))
          return (
            <button
              type="button"
              key={s.id}
              aria-pressed={checked}
              aria-label={t('选择 ', 'Select ') + display(s) + (policy ? ' · ' + policy : '')}
              title={display(s)}
              onClick={() => toggle(s.id)}
            >
              <ModelLogo model={s} />
              <span>{modelName(s)}</span>
              <small>
                {hint}
                {s.policy === 'value' && ' ≤ $' + s.budget}
              </small>
              <i>{checked && <Check />}</i>
            </button>
          )
        })}
        {matches.length === 0 && (
          <p>
            {rows.length
              ? t('没有匹配的模型', 'No matching models')
              : t(
                  '未找到可用模型，请检查「我的模型」中的连接。',
                  'No models available. Check your connections in My models.',
                )}
          </p>
        )}
      </div>
      {selected.length > 0 && (
        <div
          className={'combo-chosen' + (relay ? ' ordered' : '')}
          aria-label={relay ? t('接力顺序', 'Relay order') : t('已选模型', 'Selected models')}
        >
          {selected.map((s, i) => (
            <div key={s.id}>
              {relay && <b>{i + 1}</b>}
              <span title={display(s)}>{modelName(s)}</span>
              {relay && (
                <>
                  <button
                    type="button"
                    disabled={!i}
                    aria-label={t('上移 ', 'Move up ') + display(s)}
                    onClick={() => change(comboMove(draft, i, -1))}
                  >
                    <ArrowUp />
                  </button>
                  <button
                    type="button"
                    disabled={i === selected.length - 1}
                    aria-label={t('下移 ', 'Move down ') + display(s)}
                    onClick={() => change(comboMove(draft, i, 1))}
                  >
                    <ArrowDown />
                  </button>
                </>
              )}
              {!single && (
                <button
                  type="button"
                  aria-label={t('移除 ', 'Remove ') + display(s)}
                  onClick={() => toggle(s.id)}
                >
                  <X />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {team && (
        <div className="combo-roles">
          <label>
            {leadLabel}
            <select
              aria-label={leadLabel}
              value={draft.lead ?? selected[0]?.id ?? ''}
              disabled={!selected.length}
              onChange={(e) => change({ ...draft, lead: e.target.value })}
            >
              {!selected.length && <option value="">{t('请先选择模型', 'Choose')}</option>}
              {roleOptions()}
            </select>
          </label>
          <label>
            {reviewerLabel}
            <select
              aria-label={reviewerLabel}
              value={draft.reviewer ?? ''}
              disabled={!selected.length}
              onChange={(e) => change({ ...draft, reviewer: e.target.value || undefined })}
            >
              <option value="">{t('跟随主模型', 'Use lead')}</option>
              {roleOptions()}
            </select>
          </label>
          <label className="combo-rounds">
            {t('讨论方式', 'Discussion')}
            <DiscussionSelect
              rounds={draft.rounds}
              live={draft.live}
              blind={draft.blind}
              change={(value) => change({ ...draft, ...value })}
            />
          </label>
          <CallBudget draft={draft} patch={(value) => change({ ...draft, ...value })} />
          {draft.blind && <small className="budget-hint">{blindHint()}</small>}
        </div>
      )}
      {relay && (
        <label className="combo-budget">
          {stepBudget}
          <input
            type="number"
            min={256}
            max={32768}
            step={1}
            required
            aria-label={stepBudget}
            value={draft.tokenLimit === 0 ? '' : (draft.tokenLimit ?? 4096)}
            onChange={(e) => change({ ...draft, tokenLimit: Number(e.target.value) })}
          />
          <span>{t('Token', 'tokens')}</span>
        </label>
      )}
    </>
  )
}
