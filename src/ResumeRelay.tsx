import { MaterialSummary } from './MaterialSummary'
import { usePrivacyRevision } from './privacySession'
import { ApiSummary } from './ApiSummary'
import { useState } from 'react'
import { Play } from 'lucide-react'
import { joinedRelay, validateResume, type CheckpointPart } from '../shared/relay-checkpoint.mjs'
import { excerpt, maxContext } from '../shared/discussion-context.mjs'
import { translator } from '../shared/language.mjs'
import { display, isWeb, routeAvailable, type Client, type Run, type Spec, type Step } from './data'
import { locale, systemText, t } from './i18n'
import { Modal } from './ui'
import { ConnectionBudget, useReservations } from './ConnectionBudget'
import './resume-relay.css'

type ResumeProps = {
  source: Run
  clients: Client[]
  native: boolean
  parts: CheckpointPart[]
  execute: (spec: Spec, pins?: Record<string, string>) => void
}

export function ResumeRelay(props: ResumeProps) {
  const [open, setOpen] = useState(false)
  const { parts } = props
  const hasDraft = parts.some((part) => part.text.trim())
  return (
    <section className="resume-relay">
      <span>
        {hasDraft
          ? t('已保留前 ' + parts.length + ' 棒的正文。', 'Draft kept through step ' + parts.length + '.')
          : parts.some((part) => part.handoff)
            ? t('已保留交接说明，尚无正文。', 'Handoff notes saved. No draft text yet.')
            : t('前面的模型已触及上限，尚无正文。', 'Token limit reached before any draft was written.')}
      </span>
      <button type="button" onClick={() => setOpen(true)}>
        <Play />
        {t('继续接力', 'Resume relay')}
      </button>
      {open && <ResumeDialog {...props} close={() => setOpen(false)} />}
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
}: ResumeProps & { close: () => void }) {
  const stamp = usePrivacyRevision()
  const [seen] = useState(stamp)
  const [checked, setChecked] = useState(false)
  const [selected, setSelected] = useState('remaining')
  const [reuse, setReuse] = useState(false)
  const [prefix, setPrefix] = useState<number>()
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
  const original = remaining[0]
  const retryOriginal = selected === 'original' && !!original && available(original)
  const chosen = options.get(selected)
  const next =
    selected === 'remaining' && canContinue
      ? remaining.slice(0, prefix)
      : retryOriginal
        ? [{ ...original, material: reuse ? original.material : undefined }]
        : chosen
          ? [chosen]
          : []
  const materialCounts = source.materialCounts?.slice(0, parts.length + next.length + 1)
  if (materialCounts && next.length && !next[0].material) materialCounts[parts.length + 1] = 0
  const preview = {
    ...source,
    steps: [...source.steps.slice(0, parts.length), ...next],
    resume: parts,
    limits: undefined,
    materialCounts,
  }
  const reservations = useReservations(preview, clients, source.apiCalls)
  const automatic = demo ? 0 : next.filter((s) => !isWeb(s.provider)).length
  const manual = demo ? 0 : next.length - automatic
  const outdated = !!automatic && !native
  const { content } = joinedRelay(parts)
  const context = [
    {
      label: t('续写正文', 'Draft for continuation'),
      text: excerpt(content, maxContext, translator(source.language)),
    },
    ...parts.flatMap(({ handoff }, i) =>
      handoff
        ? [
            { label: t('交接进度', 'Handoff progress') + ' #' + (i + 1), text: handoff.progress },
            { label: t('下一步', 'Next step') + ' #' + (i + 1), text: handoff.next },
          ]
        : [],
    ),
  ]
  const start = (pins?: Record<string, string>) => {
    if (!next.length || outdated || reservations.blocked) return
    const steps = [...source.steps.slice(0, parts.length), ...next].map(({ model, provider, material }) => ({
      material,
      model,
      provider,
      instruction: '',
    }))
    try {
      const resume = validateResume(parts, 'relay', tokenLimit, steps.length)
      execute(
        {
          mode: 'relay',
          steps,
          prompt,
          demo,
          sharedMaterial: source.sharedMaterial,
          materialCounts,
          language: source.language,
          tokenLimit,
          resume,
        },
        pins,
      )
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
          'Completed steps stay saved. This creates a new history entry.',
        )}
      </p>
      <div className="resume-preview">
        <small>
          {content
            ? t('已有正文', 'Saved draft') +
              ' · ' +
              content.length.toLocaleString(locale()) +
              t(' 字符', ' characters')
            : t('尚无正文，接手模型将从头撰写。', 'No draft yet. Start from the beginning.')}
        </small>
        {demo && <pre>{content ? content.slice(-240).replace(/^[\udc00-\udfff]/, '') : prompt}</pre>}
      </div>
      <label className="resume-model">
        {t('接手模型', 'Continue with')}
        <select
          aria-label={t('接手模型', 'Continue with')}
          value={selected}
          disabled={reservations.pending}
          onChange={(e) => {
            setReuse(false)
            setSelected(e.target.value)
            setPrefix(undefined)
          }}
        >
          <option value="remaining" disabled={!canContinue}>
            {canContinue
              ? t('按原顺序继续', 'Follow remaining order')
              : t('选择一位模型续写', 'Choose one model')}
          </option>
          {original && (
            <option value="original" disabled={!available(original)}>
              {t(
                '仅重试原第 ' + (parts.length + 1) + ' 棒',
                'Retry original step ' + (parts.length + 1) + ' only',
              )}{' '}
              · {display(original)}
            </option>
          )}
          <optgroup label={t('换人接手 · 不沿用定向资料', 'New assignment · No directed material')}>
            {[...options].map(([id, s]) => (
              <option value={id} key={id}>
                {display(s)}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {!!next.length && <p className="summary">{next.map(display).join(' → ')}</p>}
      {retryOriginal && original.material && (
        <label className="material-consent">
          <input
            type="checkbox"
            checked={reuse}
            disabled={reservations.pending}
            onChange={(e) => setReuse(e.target.checked)}
          />
          {t('沿用原步骤的定向资料', 'Include directed material from this original step')}
          {' · '}
          {source.materialCounts?.[parts.length + 1] ?? t('数量未知', 'Count unknown')}
        </label>
      )}
      {chosen && original?.material && (
        <small>
          {t(
            '重新分配不会附带原定向资料。需要沿用时请选择仅重试原步骤。',
            'Reassignment omits directed material. Retry the original step to include it.',
          )}
        </small>
      )}
      {demo ? (
        <MaterialSummary spec={{ ...source, steps: next }} />
      ) : (
        <>
          {(!stamp || seen !== stamp) && (
            <p className="error" role="alert">
              {t('连接已变化，请关闭后重新核对。', 'Connection changed. Close and review again.')}
            </p>
          )}
          <ApiSummary
            onChecked={setChecked}
            clients={clients}
            steps={next}
            prior={source.apiCalls}
            spec={preview}
            context={context}
          />
          {!!next.length && (
            <ConnectionBudget
              spec={preview}
              plan={reservations}
              trim={(plan) => setPrefix(plan.steps.length - parts.length)}
            />
          )}
        </>
      )}
      <p>
        {t('每棒申请预算 ', 'Requested per step · ')}
        {tokenLimit?.toLocaleString(locale())}
        {t(' Token', ' tokens')}
      </p>
      {demo ? (
        <p>{t('离线演练，不会调用模型。', 'Offline demo. No model calls.')}</p>
      ) : (
        <>
          <p>
            {content
              ? t(
                  '所选模型会收到原始任务、交接进度和已有正文。',
                  'Selected models receive the original task, progress notes and draft. ',
                )
              : t(
                  '所选模型会收到原始任务和交接记录。上次请求可能已计费。',
                  'The task and notes go to the selected models. Earlier calls may have been billed.',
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
        <button
          className="primary"
          onClick={() => void reservations.approve(start)}
          disabled={
            !next.length ||
            outdated ||
            reservations.blocked ||
            (!demo && (!stamp || stamp !== seen || !checked))
          }
        >
          {content ? t('确认续写', 'Confirm continuation') : t('确认继续', 'Confirm and resume')}
        </button>
      </div>
    </Modal>
  )
}
