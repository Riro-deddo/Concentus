import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Search, X } from 'lucide-react'
import { comboMode, comboMove, comboToggle } from '../shared/combo-selection.mjs'
import type { Draft } from './Composer'
import { CallBudget, executionModes, DiscussionSelect } from './TaskControls'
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
      <div className="combo-modes" role="group" aria-label="执行模式">
        {executionModes.map(([id, label, Icon, description]) => (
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
        <b>参与模型</b>
        <small>
          {single ? '单选' : '已选 ' + selected.length + ' 个' + (selected.length < 2 ? ' · 至少 2 个' : '')}
        </small>
        <div className="combo-query">
          <Search />
          <input
            type="search"
            placeholder="搜索模型"
            aria-label="搜索组合模型"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
          />
        </div>
      </div>
      <div className="combo-pool" role="group" aria-label="参与模型">
        {matches.map((s) => {
          const checked = selectedIds.has(s.id)
          const policy = s.policy && s.policy !== 'fixed' ? policyLabels[s.policy] : undefined
          const client = clients.find((c) => c.id === s.provider)
          const hint =
            policy ||
            (isWeb(s.provider) ? '手动回填' : routeAvailable(s, client) ? sources[s.provider].name : '待连接')
          return (
            <button
              type="button"
              key={s.id}
              aria-pressed={checked}
              aria-label={'选择 ' + display(s) + (policy ? ' · ' + policy : '')}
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
          <p>{rows.length ? '没有匹配的模型' : '未找到可用模型，请检查「我的模型」中的连接。'}</p>
        )}
      </div>
      {selected.length > 0 && (
        <div
          className={'combo-chosen' + (relay ? ' ordered' : '')}
          aria-label={relay ? '接力顺序' : '已选模型'}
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
                    aria-label={'上移 ' + display(s)}
                    onClick={() => change(comboMove(draft, i, -1))}
                  >
                    <ArrowUp />
                  </button>
                  <button
                    type="button"
                    disabled={i === selected.length - 1}
                    aria-label={'下移 ' + display(s)}
                    onClick={() => change(comboMove(draft, i, 1))}
                  >
                    <ArrowDown />
                  </button>
                </>
              )}
              {!single && (
                <button type="button" aria-label={'移除 ' + display(s)} onClick={() => toggle(s.id)}>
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
            主模型
            <select
              aria-label="主模型"
              value={draft.lead ?? selected[0]?.id ?? ''}
              disabled={!selected.length}
              onChange={(e) => change({ ...draft, lead: e.target.value })}
            >
              {!selected.length && <option value="">请先选择模型</option>}
              {roleOptions()}
            </select>
          </label>
          <label>
            检验模型
            <select
              aria-label="检验模型"
              value={draft.reviewer ?? ''}
              disabled={!selected.length}
              onChange={(e) => change({ ...draft, reviewer: e.target.value || undefined })}
            >
              <option value="">跟随主模型</option>
              {roleOptions()}
            </select>
          </label>
          <label className="combo-rounds">
            讨论方式
            <DiscussionSelect
              rounds={draft.rounds}
              live={draft.live}
              change={(value) => change({ ...draft, ...value })}
            />
          </label>
          <CallBudget draft={draft} patch={(value) => change({ ...draft, ...value })} />
        </div>
      )}
      {relay && (
        <label className="combo-budget">
          每棒输出预算
          <input
            type="number"
            min={256}
            max={32768}
            step={1}
            required
            aria-label="每棒输出预算"
            value={draft.tokenLimit === 0 ? '' : (draft.tokenLimit ?? 4096)}
            onChange={(e) => change({ ...draft, tokenLimit: Number(e.target.value) })}
          />
          <span>Token</span>
        </label>
      )}
    </>
  )
}
