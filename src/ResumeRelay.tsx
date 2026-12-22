import { useState } from 'react'
import { Play } from 'lucide-react'
import { joinedRelay, relayParts, validateResume, type CheckpointPart } from '../shared/relay-checkpoint.mjs'
import { maxContext } from '../shared/discussion-context.mjs'
import { display, isWeb, routeAvailable, type Client, type Run, type Spec, type Step } from './data'
import { locale, systemText, t } from './i18n'
import { Modal } from './ui'
import './resume-relay.css'

type ResumeProps = {
  source: Run
  clients: Client[]
  native: boolean
  execute: (spec: Spec) => void
}

export function ResumeRelay(props: ResumeProps) {
  const [open, setOpen] = useState(false)
  const parts = relayParts(props.source)
  if (!parts.length) return null
  return (
    <section className="resume-relay">
      <span>
        {t('已保留前 ' + parts.length + ' 棒的正文。', 'Draft kept through step ' + parts.length + '.')}
      </span>
      <button type="button" onClick={() => setOpen(true)}>
        <Play />
        {t('继续接力', 'Resume relay')}
      </button>
      {open && <ResumeDialog {...props} parts={parts} close={() => setOpen(false)} />}
    </section>
  )
}

function ResumeDialog({
  source,
  clients,
  native,
  execute,
  parts,
  close,
}: ResumeProps & { parts: CheckpointPart[]; close: () => void }) {
  const [selected, setSelected] = useState('remaining')
  const [error, setError] = useState('')
  const { prompt, tokenLimit, demo } = source
  const remaining = source.steps.slice(parts.length)
  const available = (step: Step) =>
    demo ||
    routeAvailable(
      step,
      clients.find((c) => c.id === step.provider),
    )
  const options = new Map<string, Step>()
  const add = (s: Step) => {
    if (available(s))
      options.set(JSON.stringify([s.provider, s.model]), {
        provider: s.provider,
        model: s.model,
        instruction: '',
      })
  }
  for (const s of [...remaining, ...source.steps]) add(s)
  if (!demo)
    for (const c of clients) {
      for (const model of isWeb(c.id) ? [''] : (c.verifiedModels ?? []))
        add({ provider: c.id, model, instruction: '' })
    }
  const canContinue = remaining.length > 0 && remaining.every(available)
  const chosen = options.get(selected)
  const next = selected === 'remaining' && canContinue ? remaining : chosen ? [chosen] : []
  const automatic = demo ? 0 : next.filter((s) => !isWeb(s.provider)).length
  const manual = demo ? 0 : next.length - automatic
  const outdated = !!automatic && !native
  const { content } = joinedRelay(parts)
  const last = parts.at(-1)?.handoff
  const start = () => {
    if (!next.length || outdated) return
    const steps = [...source.steps.slice(0, parts.length), ...next].map(({ model, provider }) => ({
      model,
      provider,
      instruction: '',
    }))
    try {
      const resume = validateResume(parts, 'relay', tokenLimit, steps.length)
      execute({ mode: 'relay', steps, prompt, demo, language: source.language, tokenLimit, resume })
      close()
    } catch (err) {
      setError(systemText((err as Error).message))
    }
  }
  return (
    <Modal title={t('继续接力', 'Resume relay')} close={close}>
      <p>
        {t(
          '已完成的部分不会重跑。续写会另存一条记录。',
          'Completed steps will not run again. The continuation is saved as a separate task.',
        )}
      </p>
      <div className="resume-preview">
        <small>
          {t('正文末尾', 'End of draft')} · {content.length.toLocaleString(locale())}
          {t(' 字符', ' characters')}
        </small>
        <pre>
          {content.length > 240 ? '…' : ''}
          {content.slice(-240).replace(/^[\udc00-\udfff]/, '')}
        </pre>
        {last && (
          <p>
            <b>{t('下一步', 'Next step')}</b> {last.next}
          </p>
        )}
      </div>
      <label className="resume-model">
        {t('接手模型', 'Continue with')}
        <select
          aria-label={t('接手模型', 'Continue with')}
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="remaining" disabled={!canContinue}>
            {canContinue
              ? t('按原顺序继续', 'Follow remaining order')
              : t('选择一位模型续写', 'Choose one model')}
          </option>
          <optgroup label={t('只调用一位模型', 'Run one model only')}>
            {[...options].map(([id, s]) => (
              <option value={id} key={id}>
                {display(s)}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {!!next.length && <p className="summary">{next.map(display).join(' → ')}</p>}
      <p>
        {t('每棒预算 ', 'Per step · ')}
        {tokenLimit?.toLocaleString(locale())}
        {t(' Token', ' tokens')}
      </p>
      {demo ? (
        <p>{t('离线演练，不会调用模型。', 'Offline demo. No model calls.')}</p>
      ) : (
        <>
          <p>
            {t(
              '所选模型会收到原始任务、交接进度和已有正文。',
              'Selected models receive the original task, progress notes and draft. ',
            )}
            {content.length > maxContext &&
              t(
                '正文过长，只传递首尾节选。',
                'Only the beginning and end of this long draft will be shared. ',
              )}
          </p>
          {!!automatic && (
            <p>
              {t(
                '最多自动调用 ' + automatic + ' 次，可能消耗额度或产生费用。',
                'Up to ' +
                  automatic +
                  ' automatic ' +
                  (automatic === 1 ? 'call' : 'calls') +
                  ' may use credits or incur charges.',
              )}
            </p>
          )}
          {!!manual && (
            <p>
              {t(
                '最多 ' + manual + ' 步由你手动发送和回填。',
                'Up to ' + manual + ' manual ' + (manual === 1 ? 'step.' : 'steps.'),
              )}
            </p>
          )}
          {outdated && (
            <p className="error">
              {t(
                '请重启新版服务后再使用自动接力。',
                'Restart the updated service before resuming automatic steps.',
              )}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="outline" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
        <button className="primary" onClick={start} disabled={!next.length || outdated}>
          {t('确认续写', 'Confirm continuation')}
        </button>
      </div>
    </Modal>
  )
}
