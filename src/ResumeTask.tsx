import { usePrivacyRevision } from './privacySession'
import { MaterialSummary } from './MaterialSummary'
import { ApiSummary } from './ApiSummary'
import { correctionRequest } from '../shared/answer-review.mjs'
import { reviewDecision } from '../shared/conversation.mjs'
import { useState } from 'react'
import { Play } from 'lucide-react'
import { teamCheckpoint, teamRemaining } from '../shared/team-checkpoint.mjs'
import { maskCredentials, teamSources } from '../shared/privacy-review.mjs'
import { comparisonPlan, comparisonRequest } from '../shared/task-checkpoint.mjs'
import { planConnections, resumeBlock } from './ConnectionBudget'
import { relayParts } from '../shared/relay-checkpoint.mjs'
import {
  display,
  isCloud,
  isWeb,
  routeAvailable,
  runRows,
  sources,
  type Client,
  type Run,
  type Spec,
} from './data'
import { ResumeRelay } from './ResumeRelay'
import { Modal } from './ui'
import { t } from './i18n'

type Props = {
  source: Run
  clients: Client[]
  native: boolean
  teamSupported: boolean
  execute: (spec: Spec, pins?: Record<string, string>) => void
}

function resumeContext(spec: Spec, indices: number[]) {
  return teamSources(spec, indices).map(({ kind, index, text, slots }) => {
    const title =
      kind === 'criteria'
        ? t('评判标准', 'Criteria')
        : (kind === 'assignment' ? t('分工', 'Assignment') : t('沿用回复', 'Saved reply')) + ' #' + index
    const to = slots.map((i) => '#' + (i + 1) + ' ' + sources[spec.steps[i].provider].name)
    return { label: title + ' → ' + to.join(t('、', ', ')), text }
  })
}

// Use only the original fixed routes. Recovering a task never applies a newer
// model policy, switches providers, or upgrades an offline demo to a real run.
export function ResumeTask(props: Props) {
  const [open, setOpen] = useState(false)
  const stamp = usePrivacyRevision()
  const [seen, markSeen] = useState(stamp)
  const [checked, setChecked] = useState(false)
  const launch = () => {
    markSeen(stamp)
    setChecked(false)
    setOpen(true)
  }
  const changed = !stamp || stamp !== seen
  const warning = changed && !props.source.demo && (
    <p className="error" role="alert">
      {t('连接已变化，请关闭后重新核对。', 'Connection changed. Close and review again.')}
    </p>
  )
  const [showSaved, setShowSaved] = useState(false)
  const { source, clients, execute, teamSupported, native } = props
  if (source.results.some((r) => r.privacyRemoved))
    return (
      <p className="resume-relay">
        {t(
          '部分内容已被隐私检查移除，无法沿用。请核对后另建任务。',
          'Privacy checks removed part of this task. Review it and start a new one.',
        )}
      </p>
    )
  const failedReview = reviewDecision(source) === 'pending'
  if (source.resumedBy || (!failedReview && source.results.some((r) => r.final && r.status === 'done')))
    return null
  if (
    (source.apiTaskId || !source.steps.some(({ provider }) => isCloud(provider))) &&
    source.mode === 'single' &&
    source.automatic &&
    source.steps.length === 2 &&
    (failedReview || source.results[1]?.status !== 'done') &&
    source.results[0]?.status === 'done'
  ) {
    const reviewer = source.steps[1]
    const correction = correctionRequest({ ...source, steps: [source.steps[0]] }, source.results[0], reviewer)
    if (!correction) return null
    const client = clients.find((c) => c.id === reviewer.provider)
    const available = routeAvailable(reviewer, client, true)
    const block = resumeBlock(planConnections(correction, clients, source.apiCalls))
    const close = () => setOpen(false)
    return (
      <section className="resume-relay resume-task">
        <span>
          {!failedReview && t('首答已保留，复核未完成。', 'First answer saved. Review incomplete. ')}
          {t(
            '可手动重试 1 次，只向原复核模型发送一次请求，可能产生费用。',
            'One manual retry is available. It makes one request to the original reviewer and may incur charges.',
          )}
        </span>
        <button type="button" onClick={launch}>
          <Play />
          {t('仅重试复核', 'Retry review only')}
        </button>
        {open && (
          <Modal title={t('仅重试复核', 'Retry review only')} close={close}>
            <p>
              {display(reviewer)} ·{' '}
              {t(
                '展开「发送预览」核对复核文字。首答不会转发。之前的请求可能已计费。',
                'Open Send preview to check the review text. Your first answer stays local. Earlier calls may have incurred charges.',
              )}
              {correction.prompt === source.prompt &&
                t(
                  ' 原题接近长度上限，只发送完整原题，不附加纠错提示。',
                  ' The question is near the length limit. Only the full original question will be sent, without a correction hint.',
                )}
            </p>
            {warning}
            <ApiSummary
              onChecked={setChecked}
              clients={clients}
              steps={correction.steps}
              spec={correction}
              prior={source.apiCalls}
            />
            {block && (
              <p className="error" role="alert">
                {block}
              </p>
            )}
            {!available && (
              <p className="error">{t('请先检查复核模型的连接。', 'Check the reviewer connection first.')}</p>
            )}
            <div className="actions">
              <button className="outline" onClick={close}>
                {t('取消', 'Cancel')}
              </button>
              <button
                className="primary"
                disabled={!available || changed || !checked || !!block}
                onClick={() => {
                  close()
                  execute(correction)
                }}
              >
                {t('确认重试', 'Confirm retry')}
              </button>
            </div>
          </Modal>
        )}
      </section>
    )
  }
  const parts = source.tokenLimit && relayParts(source)
  if (parts && parts.length) return <ResumeRelay {...props} parts={parts} />
  if (!source.interrupted || typeof source.demo !== 'boolean') return null
  const { mode, prompt, language, demo, tokenLimit, team } = source
  if (mode === 'relay' && !tokenLimit) return null
  const steps = source.steps.map(({ provider, model, material }) => ({
    provider,
    model,
    material,
    instruction: '',
  }))
  const spec: Spec = {
    mode,
    prompt,
    steps,
    language,
    demo,
    tokenLimit,
    relayPrefix: source.relayPrefix,
    sharedMaterial: source.sharedMaterial,
    materialCounts: source.materialCounts,
    thread: source.thread,
    ...(team && source.materialEnds && { materialEnds: source.materialEnds }),
    automatic: source.automatic,
    routing: source.routing,
  }
  const all = runRows(source)
  let oversized = false
  const teamData =
    team &&
    teamCheckpoint(source, () => {
      oversized = true
    })
  const comparison = comparisonPlan(source)
  const saved =
    teamData?.rows ??
    comparison?.carried.flatMap((row, index) => (row?.output ? [{ index, output: row.output }] : [])) ??
    []
  const retained = saved.length
  const skipped = teamData?.quiet?.length ?? 0
  if (team) {
    const { lead, reviewer, rounds, live, blind, callBudget, independent, auto } = team
    spec.team = { lead, reviewer, rounds, live, blind, callBudget, independent, auto }
    if (teamData) spec.resumeTeam = teamData
  }
  if (!retained && source.results.some((r) => r.status === 'done')) {
    return (
      <p className="resume-relay">
        {oversized
          ? t(
              '提取讨论摘要后仍超过 2 MiB 续跑上限。可导出本机保存的完整结果。',
              'Even with discussion excerpts, this checkpoint exceeds 2 MiB. You can export the full saved results.',
            )
          : t(
              '无法验证这份断点。已保存的结果仍可导出。',
              'This checkpoint could not be verified. Saved results can still be exported.',
            )}
      </p>
    )
  }
  const indices = teamData ? teamRemaining(spec, teamData) : (comparison?.remaining ?? all.map((_, i) => i))
  const routes = indices.filter((i) => !team?.auto || i !== 0).map((i) => all[i])
  const limit = Math.min(
    routes.length,
    (team?.callBudget ?? Infinity) - retained - skipped - (team?.auto && !teamData ? 1 : 0),
  )
  const unique = [...new Map(routes.map((s) => [JSON.stringify([s.provider, s.model]), s])).values()]
  const missing = demo
    ? []
    : unique.filter(
        (s) =>
          !routeAvailable(
            s,
            clients.find((c) => c.id === s.provider),
          ),
      )
  const incompatible = (team && !teamSupported) || (tokenLimit && !native)
  // A live participant with only optional replies left must not lock the
  // budget dialog. A smaller cap keeps every opening and the final review.
  const mandatory =
    team?.live && teamData && missing.length
      ? teamRemaining({ ...spec, limits: { calls: 1 } }, teamData).map((i) => all[i])
      : []
  const canAdjust =
    mandatory.length > 0 &&
    mandatory.every(
      (s) =>
        !isWeb(s.provider) &&
        routeAvailable(
          s,
          clients.find((c) => c.id === s.provider),
        ),
    )
  const close = () => {
    setOpen(false)
    setShowSaved(false)
  }
  const pendingSteps = steps.filter((_, i) => routes.includes(source.steps[i]))
  const reservation = planConnections(
    comparison?.remaining.length ? comparisonRequest(spec, comparison.remaining) : spec,
    clients,
    source.apiCalls,
  )
  const block = resumeBlock(reservation)
  const automatic = block
    ? 0
    : Math.min(limit, reservation.maximum, routes.filter((s) => !isWeb(s.provider)).length)
  return (
    <section className="resume-relay resume-task">
      <span>
        {retained
          ? t('可沿用 ' + retained + ' 项已完成结果。', 'Saved results to reuse · ' + retained)
          : t('第一步尚未完成，可重新请求。', 'The first step did not finish. Retry when ready.')}
      </span>
      <button onClick={launch}>
        <Play />
        {t('从断点继续', 'Resume task')}
      </button>
      {open && (
        <Modal title={t('从断点继续', 'Resume task')} close={close}>
          {demo && (
            <div className="resume-preview">
              <small>{t('原始任务', 'Original task')}</small>
              <pre>{maskCredentials(prompt)}</pre>
            </div>
          )}
          <p>
            {t(
              '沿用 ' + retained + ' 项结果，最多再执行 ' + limit + ' 步。续跑将另存一条记录。',
              'Saved results reused · ' +
                retained +
                '. Up to ' +
                limit +
                ' further steps. This run gets a new history entry.',
            )}
          </p>
          {teamData?.rows.some((row) => row.shortened) && (
            <p>
              {t(
                '长回复只传递下方可预览的节选，与原讨论的上下文范围一致。完整回复仍保存在本机。',
                'Long answers use the same excerpts as the original discussion. Preview them below. Full answers stay on this device.',
              )}
            </p>
          )}
          {!!retained && (
            <details className="resume-used" onToggle={(e) => setShowSaved(e.currentTarget.open)}>
              <summary>{t('查看沿用结果', 'Review saved results')}</summary>
              {showSaved && (
                <div className="resume-preview">
                  {saved.map(({ index, output }) => (
                    <div key={index}>
                      <b>
                        {index + 1} ·{' '}
                        {team?.auto && index === 0 ? t('本地规划', 'Local plan') : display(all[index])}
                      </b>
                      <pre>{maskCredentials(output)}</pre>
                    </div>
                  ))}
                </div>
              )}
            </details>
          )}
          {teamData && source.results.filter((row) => row.status === 'done').length > retained && (
            <p>
              {t(
                '前一轮缺少回答，依赖这些回答的后续轮次需要重做。',
                'An earlier round is incomplete. Later rounds that depend on it will run again.',
              )}
            </p>
          )}
          <div className="resume-routes">
            <small>{t('后续可能调用的模型', 'Models for the remaining steps')}</small>
            {unique.map((step, i) => (
              <div key={i}>{display(step)}</div>
            ))}
          </div>
          {demo ? (
            <p>{t('离线演练，不会向模型发送内容。', 'Offline demo. Nothing will be sent to models.')}</p>
          ) : (
            <>
              <p>
                {teamData
                  ? t(
                      '原任务及沿用的结果会按原分工分享。未完成的请求会重新发送，中断前的调用可能已计费。',
                      'The original task and saved results will be shared according to the original plan. Unfinished requests will be retried. Previous calls may already have been billed.',
                    )
                  : t(
                      '只重新发送未完成的任务。中断前的调用可能已计费。',
                      'Only unfinished requests will be retried. Previous calls may already have been billed.',
                    )}
              </p>
              {!!automatic && (
                <p>
                  {t(
                    '最多自动调用 ' + automatic + ' 次，可能产生费用。',
                    'Up to ' + automatic + ' automatic calls may incur charges.',
                  )}
                </p>
              )}
              {routes.some((s) => isWeb(s.provider)) && (
                <p>
                  {t('网页模型需要手动提交和回填。', 'Web models need manual submission and reply entry.')}
                </p>
              )}
            </>
          )}
          {!!incompatible && (
            <p className="error" role="alert">
              {t('请先重启新版服务。', 'Please restart the updated local service.')}
            </p>
          )}
          {canAdjust ? (
            <p className="resume-optional">
              {t(
                '仅可选的回应需要离线模型。可先调整预算，保留必要步骤和最终检验。批准前不会发送请求。',
                'Only optional replies need the offline models. Adjust the budget to keep required steps and the final review. No requests are sent until you approve.',
              )}{' '}
              {missing.map(display).join(' / ')}
            </p>
          ) : (
            !!missing.length && (
              <p className="error" role="alert">
                {t('请先重新连接 ', 'Reconnect ')}
                {missing.map(display).join(' / ')}
              </p>
            )
          )}
          {demo ? (
            <MaterialSummary spec={{ ...spec, steps: pendingSteps }} />
          ) : (
            <>
              {warning}
              <ApiSummary
                onChecked={setChecked}
                clients={clients}
                steps={pendingSteps}
                spec={spec}
                context={resumeContext(spec, indices)}
                prior={source.apiCalls}
              />
              {block && (
                <p className="error" role="alert">
                  {block}
                </p>
              )}
            </>
          )}
          <div className="actions">
            <button className="outline" onClick={close}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="primary resume-confirm"
              disabled={
                (!demo && (changed || !checked || !!block)) ||
                !!incompatible ||
                (!!missing.length && !canAdjust) ||
                !(limit > 0)
              }
              onClick={() => {
                close()
                execute(
                  canAdjust
                    ? {
                        ...spec,
                        limits: {
                          ...source.limits,
                          calls: Math.min(source.limits?.calls ?? Infinity, mandatory.length),
                        },
                      }
                    : spec,
                )
              }}
            >
              {canAdjust ? t('调整续跑预算', 'Adjust resume budget') : t('确认继续', 'Confirm and resume')}
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
