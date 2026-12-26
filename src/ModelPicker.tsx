import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Search, Settings2 } from 'lucide-react'
import { t } from './i18n'
import { display, modelName, sources, routeAvailable, isWeb, type Slot, type Client } from './data'
import { ModelLogo } from './ModelLogo'
import { Modal } from './ui'
import { policyLabels } from './catalog'
import type { Draft } from './Composer'

type PickerProps = {
  draft: Draft
  clients: Client[]
  toggle: (id: string) => void
  edit: (id: string) => void
  close: () => void
  connect: () => void
  patch: (change: Partial<Draft>) => void
}

export function ModelPicker({ draft, clients, toggle, edit, connect, close, patch }: PickerProps) {
  const { mode, selected, slots } = draft
  const [search, searchFor] = useState('')
  const relay = mode === 'relay'
  function move(index: number, by: number) {
    const ids = selected.slice()
    ids.splice(index + by, 0, ids.splice(index, 1)[0])
    patch({ selected: ids })
  }
  const list = slots.filter((s) =>
    [display(s), modelName(s)].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const indices = new Map(selected.map((id, i) => [id, i]))
  const order = (s: Slot) => indices.get(s.id) ?? Infinity
  const ordered = relay || draft.auto
  if (ordered) list.sort((a, b) => order(a) - order(b))
  return (
    <Modal title={relay ? t('接力顺序', 'Relay order') : t('参与模型', 'Models')} close={close}>
      <div className="choose-list">
        <div className="line">
          <small>
            {draft.auto
              ? t('至少选 1 个，同分时按顺序', 'Choose at least one. Order breaks ties.')
              : mode === 'single'
                ? t('选择一个模型', 'Choose one model')
                : relay
                  ? t('按顺序续写，可用箭头调整', 'Use the arrows to reorder models')
                  : t('至少选择 2 个模型', 'Choose at least two models')}
          </small>
          <button className="text" onClick={() => edit('new')}>
            {t('添加模型', 'Add model')}
          </button>
        </div>
        {slots.length > 6 && (
          <div className="model-search">
            <Search />
            <input
              type="search"
              placeholder={t('搜索已连接的模型', 'Search models')}
              aria-label={t('搜索模型', 'Search models')}
              value={search}
              onChange={(e) => searchFor(e.target.value)}
            />
          </div>
        )}
        <div className="pick-list">
          {list.map((s) => {
            const i = indices.get(s.id) ?? -1
            const client = clients.find((c) => c.id === s.provider)
            const ready = routeAvailable(s, client)
            const source = sources[s.provider].name
            const policy = s.policy && s.policy !== 'fixed' ? policyLabels[s.policy] : undefined
            return (
              <div className="pick-row" key={s.id}>
                <button
                  aria-label={t('选择 ', 'Select ') + display(s)}
                  aria-pressed={i >= 0}
                  onClick={() => toggle(s.id)}
                >
                  <i>{i >= 0 && (ordered ? i + 1 : <Check />)}</i>
                  <ModelLogo model={s} />
                  <span>
                    <b title={display(s)}>{modelName(s)}</b>
                    <small>
                      {policy ||
                        (isWeb(s.provider)
                          ? t('手动回填', 'Manual reply')
                          : !ready
                            ? t('待连接', 'Not connected')
                            : s.model
                              ? source
                              : t('客户端默认模型', 'Client default'))}
                    </small>
                  </span>
                </button>
                {ordered && i >= 0 && (
                  <>
                    <button
                      className="icon"
                      aria-label={t('上移 ', 'Move up ') + display(s)}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      className="icon"
                      aria-label={t('下移 ', 'Move down ') + display(s)}
                      disabled={i === selected.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </>
                )}
                <button
                  className="icon"
                  title={t('模型设置', 'Model settings')}
                  aria-label={t('设置 ', 'Settings for ') + display(s)}
                  onClick={() => edit(s.id)}
                >
                  <Settings2 />
                </button>
              </div>
            )
          })}
          {!list.length && (
            <p>
              {t(
                '没有匹配的模型，可添加模型或前往模型库。',
                'No matches. Add a model or open the model library.',
              )}
            </p>
          )}
        </div>
        <div className="actions">
          <button className="text left" onClick={connect}>
            {t('模型库与连接', 'Model library')}
          </button>
          <button className="primary" onClick={close}>
            {t(`完成（${selected.length}）`, `Done (${selected.length})`)}
          </button>
        </div>
      </div>
    </Modal>
  )
}
