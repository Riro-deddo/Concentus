import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { t, systemText } from './i18n'
import {
  available,
  fromList,
  isCloud,
  isWeb,
  slot,
  sources,
  type Slot,
  type Provider,
  type Client,
} from './data'
import { Modal } from './ui'
import { policyLabels } from './catalog'

export default function Editor({
  original,
  clients,
  close,
  save,
  remove,
  connect,
}: {
  original?: Slot
  clients: Client[]
  close: () => void
  save: (s: Slot) => void
  remove: () => void
  connect: (provider: Provider) => void
}) {
  const [provider, source] = useState<Provider>(original?.provider || clients.find(available)?.id || 'codex')
  const [model, setModel] = useState(
    original?.model ?? clients.find((c) => c.id === provider)?.models[0] ?? '',
  )
  const client = clients.find((c) => c.id === provider)
  const [policy, setPolicy] = useState(original?.policy ?? 'fixed')
  const [budget, setBudget] = useState(String(original?.budget ?? 2))
  const budgetOk =
    policy !== 'value' || (budget.trim() !== '' && Number.isFinite(Number(budget)) && Number(budget) >= 0)
  const valid = fromList(provider)
    ? !!client?.models.includes(model)
    : !model.trim()
      ? !isCloud(provider)
      : /^[a-z0-9][a-z0-9_.:/-]{0,127}(?:\[1m\])?$/i.test(model.trim())
  return (
    <Modal title={original ? t('模型设置', 'Model settings') : t('添加模型', 'Add model')} close={close}>
      <label>
        {t('模型来源', 'Provider')}
        <select
          value={provider}
          onChange={(e) => {
            const next = e.target.value as Provider
            source(next)
            setPolicy('fixed')
            setModel(clients.find((c) => c.id === next)?.models[0] || '')
          }}
        >
          {clients.map((c) => (
            <option value={c.id} key={c.id}>
              {sources[c.id].name}
            </option>
          ))}
        </select>
      </label>
      {!isWeb(provider) && (
        <label>
          {provider === 'pangu' ? t('模型部署 ID', 'Deployment ID') : t('模型 ID', 'Model ID')}
          {fromList(provider) ? (
            <select value={valid ? model : ''} onChange={(e) => setModel(e.target.value)}>
              {!valid && (
                <option value="">
                  {client?.models.length
                    ? t('请选择模型', 'Choose a model')
                    : t('请先连接并获取模型', 'Connect to load models')}
                </option>
              )}
              {client?.models.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              placeholder={
                isCloud(provider)
                  ? t('输入平台提供的模型 ID', 'Enter the provider’s model ID')
                  : t('留空使用客户端默认模型', 'Leave blank for the client default')
              }
              list={isCloud(provider) || client?.verifiedModels?.length ? 'model-ids' : undefined}
              autoComplete="off"
              value={model}
              maxLength={132}
              onChange={(e) => setModel(e.target.value)}
            />
          )}
        </label>
      )}
      {(isCloud(provider) || !!client?.verifiedModels?.length) && !fromList(provider) && (
        <datalist id="model-ids">
          {(isCloud(provider) ? client?.models : client?.verifiedModels)?.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      )}
      {model && !valid && (
        <p className="error">
          {t('请选用当前账号支持的模型 ID。', 'Choose a model ID available to this account.')}
        </p>
      )}
      {!isWeb(provider) && !fromList(provider) && (
        <>
          <label>
            {t('选模策略', 'Model selection')}
            <select value={policy} onChange={(e) => setPolicy(e.target.value as keyof typeof policyLabels)}>
              {Object.entries(policyLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {policy === 'value' && (
            <label>
              {t('单价上限（美元）', 'Price limit (USD)')}
              <input
                type="number"
                min={0}
                step="any"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
          )}
          <small className="policy-help">
            {
              {
                fixed: t(
                  '始终使用指定的模型 ID。服务商的滚动别名可能更新。',
                  'Always use this model ID. Providers may change which version an alias points to.',
                ),
                latest: t(
                  '仅在相同渠道和系列中跟随可确认的新版本。请先选定具体模型。',
                  'Choose a model first. Use newer verified versions from the same provider and model family.',
                ),
                smart: t(
                  '在已配置的云端账号和已登录的官方客户端中选择指数最高的可用候选。',
                  'Use the highest-scoring model available through connected cloud accounts and signed-in clients.',
                ),
                value: t(
                  '按 OpenRouter 每百万输入与每百万输出的合计单价筛选，优先高分。上限不代表实际任务费用。',
                  'Rank models by score after filtering on the combined OpenRouter price for 1M input and 1M output tokens. Actual task costs vary.',
                ),
                domestic: t(
                  '只在已配置的国内直连 API 中选择评分最高的候选。',
                  'Use the highest-scoring model available through a connected API in China.',
                ),
              }[policy]
            }
          </small>
          {policy !== 'fixed' && (
            <small>
              {t(
                '执行前会列出最终渠道和模型 ID，确认后生效。',
                'You can review the provider and model ID before confirming the run.',
              )}
            </small>
          )}
        </>
      )}
      <p>{sources[provider].hint}</p>
      <div className="line">
        <span className="muted">{client?.detail && systemText(client.detail)}</span>
        <button className="text" onClick={() => connect(provider)}>
          {t('管理连接', 'Manage connections')}
        </button>
      </div>
      <div className="actions">
        {original && (
          <button className="danger left" onClick={remove}>
            <Trash2 />
            {t('移除', 'Remove')}
          </button>
        )}
        <button className="outline" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
        <button
          className="primary"
          disabled={!valid || !budgetOk || (policy === 'latest' && !model.trim())}
          onClick={() =>
            save({
              ...(original
                ? { ...original, detected: false, provider, model: model.trim() }
                : slot(provider, model.trim())),
              policy,
              budget: policy === 'value' ? Number(budget) : undefined,
            })
          }
        >
          {original ? t('保存', 'Save') : t('添加并选择', 'Add and select')}
        </button>
      </div>
    </Modal>
  )
}
