import { usePrivacyRevision } from './privacySession'
import { recordPrivacyEvent } from './privacyEvents'
import { scanPrivacy } from '../shared/privacy-review.mjs'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { autoDescription, type autoPlan } from '../shared/auto-plan.mjs'
import { exceedsLegacyCapacity } from '../shared/web-tasks.mjs'
import {
  display,
  isWeb,
  routeAvailable,
  runRows,
  type Client,
  type Provider,
  type Spec,
  type Step,
} from './data'
import type { Catalog } from './catalog'
import { t } from './i18n'
import { Modal } from './ui'
import { BudgetControls, RelayLimitPreview } from './BudgetControls'
import { ConnectionBudget, planConnections, useReservations } from './ConnectionBudget'
import { TokenEstimate } from './TokenEstimate'
import { MaterialSummary } from './MaterialSummary'
import { ApiSummary, outboundFields } from './ApiSummary'
import type { PriorPlan } from '../shared/conversation.mjs'
import { newRecipient } from './dispatchScope'
import { PrivacyDecision, useDecision } from './PrivacyDecision'
import { cascading, hasInputs } from './materialDraft'
import type { useBudgetPlan } from './useWorkspacePlan'

type Props = {
  baseline?: PriorPlan
  review: Spec
  redacted?: boolean
  scopeChanged?: boolean
  applyCopy: (s: Spec) => void
  temporary?: boolean
  setReview: (s: Spec | null) => void
  missing: Step[]
  only: Step[]
  useOnlineMembers: (index?: number) => void
  demo: () => void
  connect: (provider: Provider) => void
  plan?: ReturnType<typeof autoPlan>
  backup?: Step
  allowCorrection: boolean
  setAllowCorrection: (on: boolean) => void
  clients: Client[]
  budgetSupported: boolean
  budgetStatus: ReactNode
  budgetPlan: ReturnType<typeof useBudgetPlan>
  catalog?: Catalog
  adaptive: boolean
  supportsBlind: boolean
  supportsDiscussions: boolean
  englishService: boolean
  reviewNote: string[]
  submit: (backup?: Step, pins?: Record<string, string>) => void
}

export default function RunReview({
  baseline,
  review,
  redacted,
  scopeChanged,
  applyCopy,
  temporary,
  setReview,
  missing,
  only,
  useOnlineMembers,
  demo,
  connect,
  plan,
  backup,
  allowCorrection,
  setAllowCorrection,
  clients,
  budgetSupported,
  budgetStatus,
  budgetPlan,
  catalog,
  adaptive,
  supportsBlind,
  supportsDiscussions,
  englishService,
  reviewNote,
  submit,
}: Props) {
  const stamp = usePrivacyRevision()
  const [seen, markSeen] = useState({ stamp, clients })
  const changed = !review.demo && (!stamp || seen.stamp !== stamp)
  const [consent, setConsent] = useState<Spec>()
  const leadMissing = !!review.team && !only.includes(review.steps[review.team.lead])
  const localPlan = review.team?.auto ? 1 : 0
  const calls = runRows(review).slice(localPlan)
  const backupRoute = backup && planConnections(review, clients).routes.get(backup.provider)
  const backupCapped = !!backupRoute && backupRoute.left <= backupRoute.required
  const approvedBackup =
    allowCorrection &&
    !backupCapped &&
    !review?.limits &&
    backup &&
    routeAvailable(
      backup,
      clients.find((c) => c.id === backup.provider),
    )
      ? backup
      : undefined
  const reservations = useReservations(review, clients, undefined, approvedBackup, budgetPlan)
  // Reserve opening, proposals and review before counting optional replies in each channel.
  const legacyEnglish = review?.language === 'en' && !englishService
  const fixed = review?.team?.live
    ? [...(localPlan ? [] : [calls[0]]), ...review.steps, calls[calls.length - 1]]
    : calls
  const budget = Math.min(
    (review?.team?.callBudget ?? calls.length) - localPlan,
    calls.length,
    reservations.maximum,
    budgetPlan.plan?.budget.calls ?? Infinity,
  )
  const confirmRecipients =
    !!review &&
    (scopeChanged ||
      !!review.thread?.sharedAnswers?.length ||
      (!!review.thread &&
        !review.thread.isolated &&
        !!baseline &&
        review.steps.some((s) => newRecipient(baseline, s))) ||
      cascading(review) ||
      (review.automatic && hasInputs(review)))
  const proposedPlan = review?.automatic ? plan : undefined
  const recipients = review ? [...review.steps, ...(approvedBackup ? [approvedBackup] : [])] : []
  const texts = outboundFields({ spec: review, steps: recipients }).map((f) => f.text)
  const decision = useDecision(missing.length || review.demo ? [] : texts)
  const [editingCopy, setEditingCopy] = useState(false)
  const freshCopy = useRef(false)
  const passed =
    decision &&
    !decision.failed &&
    !decision.hidden.size &&
    !decision.identity.size &&
    !decision.text.some((text) => scanPrivacy(text).length)
  useEffect(() => {
    if (redacted && passed && freshCopy.current && !changed) {
      freshCopy.current = false
      if (!temporary) recordPrivacyEvent('redacted')
    }
  }, [redacted, passed, temporary, changed])
  const changes = [...new Set(recipients.map((s) => s.provider))].flatMap((id) => {
    const before = seen.clients.find((c) => c.id === id)?.apiStatus
    const after = clients.find((c) => c.id === id)?.apiStatus
    if (!before || !after) return []
    const name = display(recipients.find((s) => s.provider === id)!) + ' · '
    const diff: string[] = []
    if (before.accountLabel !== after.accountLabel) diff.push(name + t('账号已更换', 'Account changed'))
    if (before.enabled !== after.enabled)
      diff.push(
        name +
          (after.enabled
            ? t('将使用自定义代理', 'Will use a custom proxy')
            : t('将沿用当前网络', 'Will use the current network')),
      )
    else if (before.revision !== after.revision)
      diff.push(
        name +
          (after.enabled
            ? t('代理或限额已变化', 'Proxy or limits changed')
            : t('连接设置已变化', 'Connection settings changed')),
      )
    return diff
  })
  const reachable = review.tokenLimit ? calls.slice(0, budget) : calls
  const manual = reachable.filter((s) => isWeb(s.provider)).length
  const fixedManual = review.tokenLimit ? manual : fixed.filter((s) => isWeb(s.provider)).length
  const manualCount = review.tokenLimit ? manual : Math.min(manual, budget - fixed.length + fixedManual)
  const autoCount = Math.min(calls.length - manual, budget - fixedManual) + (approvedBackup ? 1 : 0)
  return (
    <Modal
      title={
        missing.length ? t('还有模型未连接', 'Some models are unavailable') : t('确认执行', 'Confirm run')
      }
      close={() => setReview(null)}
    >
      {missing.length ? (
        <>
          <p>
            {missing.map(display).join(t('、', ', '))}{' '}
            {t(
              '尚不可用。请先连接，或返回任务页改选已连接的模型。',
              ' unavailable. Connect first or return and choose other models.',
            )}
          </p>
          <p>
            {t(
              '也可以先用离线演练查看流程，不会调用模型或消耗额度。',
              'You can also try an offline demo without calling any models or using credits.',
            )}
          </p>
          {!review.automatic && only.length === 1 && (
            <button className="text" onClick={() => useOnlineMembers()}>
              {t('仅用', 'Run with')} {display(only[0])} {t('执行', 'only')}
            </button>
          )}
          {!review.automatic &&
            only.length > 1 &&
            (leadMissing ? (
              <div className="replacement-list">
                <p>
                  {t('保留已连接的成员，选择新的主模型。', 'Keep connected members and choose a new lead.')}
                </p>
                {only.map((s, i) => (
                  <button key={i} className="outline" onClick={() => useOnlineMembers(i)}>
                    {display(s)}
                  </button>
                ))}
              </div>
            ) : (
              <button className="text" onClick={() => useOnlineMembers()}>
                {t('仅用剩余模型重新核算', 'Review with connected models only')}
              </button>
            ))}
          <div className="actions">
            <button className="outline" onClick={demo}>
              {t('离线演练', 'Offline demo')}
            </button>
            <button className="primary" onClick={() => connect(missing[0].provider)}>
              {t('模型连接', 'Connections')}
            </button>
          </div>
        </>
      ) : (
        <>
          {changed && (
            <div className="privacy-decision" role="alert">
              <b>
                {t(
                  '连接或网络设置已变化，原确认已失效。',
                  'Connections or network settings changed. Previous approval expired.',
                )}
              </b>
              {changes.map((line) => (
                <small key={line}>{line}</small>
              ))}
              {!stamp ? (
                <small>
                  {t(
                    '请刷新本机服务，重新确认连接。',
                    'Refresh the local service and check your connections.',
                  )}
                </small>
              ) : hasInputs(review) ? (
                <button className="outline" onClick={() => setReview(null)}>
                  {t('返回编辑并核对资料', 'Edit and review materials')}
                </button>
              ) : (
                <button
                  className="outline review-route-again"
                  disabled={!stamp}
                  onClick={() => {
                    markSeen({ stamp, clients })
                    setConsent(undefined)
                    setAllowCorrection(false)
                  }}
                >
                  {t('重新核对当前连接', 'Review current connections')}
                </button>
              )}
            </div>
          )}
          {scopeChanged && (
            <p role="status">
              {t(
                '任务已重新规划，接收模型或调用范围有变化。请核对下方名单和预算。',
                'Replanned. Recipients or calls changed. Check the list and budget below.',
              )}
            </p>
          )}
          {proposedPlan && (
            <p className="auto-plan">
              {t('自动 · ', 'Auto · ')}
              {autoDescription(
                {
                  ...proposedPlan,
                  backup: approvedBackup ? proposedPlan.backup : undefined,
                  maxCalls: approvedBackup
                    ? 2
                    : Math.max(proposedPlan.base, Math.min(proposedPlan.maxCalls, budget)),
                },
                t,
              )}
            </p>
          )}
          {backup && (
            <label className="material-consent">
              <input
                type="checkbox"
                checked={!!approvedBackup}
                disabled={
                  backupCapped ||
                  !!review.limits ||
                  !routeAvailable(
                    backup,
                    clients.find((c) => c.id === backup.provider),
                  )
                }
                onChange={(e) => setAllowCorrection(e.target.checked)}
              />
              <span>
                {t('本地校验失败时，允许以下模型复核一次', 'If a local check fails, allow one review by')}{' '}
                <b>{display(backup)}</b>
                <br />
                <small>
                  {backupCapped
                    ? t(
                        '这条连接没有剩余的复核次数。',
                        'No spare call on this connection for a second check.',
                      )
                    : review.limits
                      ? t('任务预算已启用，不追加调用。', 'Disabled while task limits are set.')
                      : t(
                          '仅发送完整原题，长度允许时附加纠错提示，不转发首答。',
                          'Only the question is shared, with a correction hint if it fits. The first reply stays local.',
                        )}
                </small>
              </span>
            </label>
          )}
          {review.demo && <MaterialSummary spec={review} />}
          {temporary && (
            <small className="temporary-notice">
              {t(
                '临时任务 · 不保存对话历史和断点，关闭后无法恢复。',
                'Temporary task · No chat history or checkpoints. Cannot resume after closing.',
              )}
            </small>
          )}
          {!review.demo && (
            <PrivacyDecision
              key={stamp}
              review={review}
              decision={decision}
              temporary={temporary}
              onEditing={setEditingCopy}
              replace={(next) => {
                freshCopy.current = true
                applyCopy(next)
                setConsent(undefined)
              }}
            />
          )}
          {redacted && passed && !changed && (
            <p role="status">{t('已改用副本，将按下方内容执行。', 'Using the reviewed copy below.')}</p>
          )}
          <ApiSummary
            baseline={baseline}
            clients={clients}
            steps={recipients}
            spec={review}
            edit={() => setReview(null)}
            decision={decision ?? null}
            temporary={temporary}
          />
          {confirmRecipients && (
            <label className="material-consent">
              <input
                type="checkbox"
                checked={consent === review}
                onChange={(e) => setConsent(e.target.checked ? review : undefined)}
              />
              <span>
                {review.thread && !review.thread.isolated
                  ? t(
                      '我确认将引用的回答及其引文分享给本次所有接收模型。',
                      'Share the selected answers and their quotations with every recipient in this run.',
                    )
                  : scopeChanged
                    ? t('我已核对新的接收范围和调用预算。', 'I reviewed the new recipients and call budget.')
                    : review.automatic
                      ? t(
                          '确认本次资料接收范围，允许回复在以下模型间流转：',
                          'Confirm the material scope and allow replies to circulate among these models · ',
                        ) + review.steps.map(display).join(t('、', ', '))
                      : t(
                          '允许回复和交接内容在本组内流转。',
                          'Allow answers and handoffs to circulate in this group.',
                        )}
              </span>
            </label>
          )}
          <TokenEstimate
            text={[review.prompt, review.sharedMaterial, ...review.steps.map((s) => s.material)]
              .filter(Boolean)
              .join('\n')}
          />
          {budgetSupported && (
            <BudgetControls
              steps={recipients}
              items={reservations.rates ?? catalog?.items}
              value={review.limits}
              onChange={(limits) => setReview({ ...review, limits })}
            />
          )}
          {review.limits && !review.demo && (
            <small>
              {t(
                '本机服务使用任务内容估算预算，确认前不会调用模型。',
                'The local service uses task content to estimate the budget. Models are called only after confirmation.',
              )}
            </small>
          )}
          {budgetStatus}
          <ConnectionBudget
            spec={review}
            plan={reservations}
            backup={approvedBackup}
            reservedUsd={budgetPlan.plan?.budget.reservedUsd}
            trim={setReview}
          />
          <RelayLimitPreview
            spec={review}
            budget={budgetPlan.plan?.budget}
            items={catalog?.items}
            policies={reservations.policies}
            clients={clients}
          />
          {review.team && (
            <div className="run-plan">
              <span>
                {review.team.auto
                  ? t('本地规划', 'Local plan')
                  : review.team.blind
                    ? t('评判标准', 'Criteria')
                    : review.team.independent
                      ? t('审查重点', 'Review focus')
                      : review.team.rounds
                        ? t('主模型开场', 'Opening')
                        : t('主模型分工', 'Task assignment')}
              </span>
              <b>
                {review.team.auto
                  ? t('不调用模型', 'No model call')
                  : display(review.steps[review.team.lead])}
              </b>
              <span>
                {review.team.independent
                  ? t('独立首答', 'Independent drafts')
                  : review.team.blind
                    ? t('独立作答', 'Answers')
                    : review.team.rounds
                      ? t('各自提案', 'Proposals')
                      : t('并行执行', 'In parallel')}
              </span>
              <b>{review.steps.map(display).join(t('、', ', '))}</b>
              {!!review.team.rounds && (
                <>
                  <span>
                    {review.team.blind
                      ? t('匿名互评', 'Blind review')
                      : review.team.live
                        ? t('实时讨论', 'Live discussion')
                        : t('相互讨论', 'Discussion')}
                  </span>
                  <b>
                    {review.team.auto
                      ? t(
                          '按需追加最多 ' +
                            Math.max(0, budget - review.steps.length - 1) +
                            ' 次核对，含检验共不超过 ' +
                            budget +
                            ' 次调用',
                          'Up to ' +
                            Math.max(0, budget - review.steps.length - 1) +
                            ' additional checks, ' +
                            budget +
                            ' calls including review',
                        )
                      : review.team.blind
                        ? t('每人一次，只评其他答案', 'One review each, excluding own answer')
                        : review.team.live
                          ? t('每人最多回应 ', 'Up to ') +
                            review.team.rounds +
                            t(
                              ' 次，整场最多 ',
                              review.team.rounds === 1 ? ' reply per model and ' : ' replies per model and ',
                            ) +
                            budget +
                            t(' 次调用', ' calls in total')
                          : review.team.rounds +
                            t(
                              ' 轮，每轮每个模型回应一次',
                              review.team.rounds === 1
                                ? ' round, one reply per model'
                                : ' rounds, one reply per model per round',
                            )}
                  </b>
                </>
              )}
              <span>{t('检验与汇总', 'Final review')}</span>
              <b>{display(review.steps[review.team.reviewer])}</b>
            </div>
          )}
          {review.team?.independent && (
            <p>
              {t(
                '首答阶段不共享本轮分工或其他回答。首答结束后再交叉核对，网页模型请另开对话。',
                'Drafts receive no current assignments or peer answers. Cross-checks start after drafting. Use fresh web chats.',
              )}
            </p>
          )}
          {review.team?.live && (
            <p>
              {review.team.auto
                ? t(
                    '为最终检验保留一次调用。必要时追加反例检查，未发言的请求和失败也计入预算。',
                    'One call is reserved for review. Additional checks run as needed. Passes and failures count too.',
                  )
                : t(
                    '仅发布新观点。全员同意、没有新观点或用尽讨论预算后，进入最终检验。预算含开场和检验，表态、跳过和失败也各占一次。',
                    'Only new ideas are shared. Review starts when everyone agrees, no one has more to add or the discussion budget runs out. The opening, review, votes, skipped requests and failures all count toward the limit.',
                  )}
            </p>
          )}
          {review.team?.live && autoCount > 0 && (
            <p>
              {!adaptive || legacyEnglish
                ? t(
                    '兼容模式下自动模型依次调用，发言完成后立即显示。启动新版服务可同时调用多个模型。',
                    'The older service runs models one at a time and shows each reply when complete. Restart the updated service for concurrent calls.',
                  )
                : review.steps.every((s) => isWeb(s.provider) || s.provider === 'codex')
                  ? t(
                      '工作台会自动调节并发数。Codex 在发言完成后整条显示回复。',
                      'Concurrency adjusts automatically. Codex replies appear when complete.',
                    )
                  : t(
                      '工作台会自动调节并发数。支持流式输出的接口会逐段显示，其他模型完成后整条显示。',
                      'Concurrency adjusts automatically. Supported providers stream replies as they are written. Other replies appear when complete.',
                    )}
            </p>
          )}
          {review.team &&
            !review.team.live &&
            (legacyEnglish ||
              (review.team.blind && !supportsBlind) ||
              (!adaptive &&
                (exceedsLegacyCapacity(review) || (!!review.team.rounds && !supportsDiscussions)))) &&
            autoCount > 0 && (
              <p>
                {t(
                  '当前服务为兼容模式，同一轮的自动模型依次发言，彼此只看到前几轮的内容。重启新版服务后可同时发言。',
                  'The older service calls one model at a time. Models see only previous rounds. Restart the updated service for concurrent calls.',
                )}
              </p>
            )}
          {legacyEnglish && review.tokenLimit && autoCount > 0 && (
            <p>
              Restart the updated local service for English relay instructions. The current service still uses
              Chinese handoff instructions.
            </p>
          )}
          {review.tokenLimit && !reservations.invalid && (
            <p>
              {t('每棒申请预算', 'Requested per step ·')}{' '}
              {Math.min(review.tokenLimit, review.limits?.outputTokens ?? Infinity)}{' '}
              {t(
                'Token。任务完成即停止。支持限额的接口会设置输出上限，其他客户端和网页依靠模型主动交接，可能超过预算。',
                'tokens. The relay ends when the task is complete. Supported APIs enforce the limit. Other clients and web models follow instructions and may exceed it.',
              )}
            </p>
          )}
          {manualCount > 0 && (
            <p>
              {(review.tokenLimit || !!review.team?.rounds) && t('最多 ', 'Up to ')}
              {manualCount}{' '}
              {recipients.some((s) => s.provider === 'museManual')
                ? t(
                    '个步骤需在官网或 Muse Code 手动发送并回填。',
                    manualCount === 1
                      ? ' step requires manual submission on the website or in Muse Code. Paste the reply here.'
                      : ' steps require manual submission on the website or in Muse Code. Paste each reply here.',
                  )
                : t(
                    '个网页步骤由你在官网发送，再将回复粘贴回来。工作台不会读取网页登录信息或自动发送。',
                    (manualCount === 1 ? ' web step requires' : ' web steps require') +
                      ' you to send the task and paste the reply. Concentus never reads your sign-in details or sends messages on your behalf.',
                  )}
            </p>
          )}
          {autoCount > 0 && (
            <p>
              {t('最多发起', 'Up to')} {autoCount}{' '}
              {t(
                '次自动调用，可能消耗账号额度或产生 API 费用。',
                autoCount === 1
                  ? 'automatic call may use account credits or incur API charges.'
                  : 'automatic calls may use account credits or incur API charges.',
              )}
            </p>
          )}
          {reviewNote.map((text) => (
            <small key={text}>{text}</small>
          ))}
          {recipients.some((s) => s.provider === 'openrouter') && (
            <p>
              {t(
                'OpenRouter 会把任务转发给模型服务商。单价上限用于筛选，实际费用取决于用量和供应商。',
                'OpenRouter forwards the task to model providers. Price caps filter models. Actual charges depend on usage and provider rates.',
              )}
            </p>
          )}
          {!review.team && (
            <p className="summary">
              {review.steps.map(display).join(review.mode === 'relay' ? ' → ' : ' / ')}
            </p>
          )}
          <p>
            {t('执行时会发送任务全文。', 'Each call includes the full task. ')}
            {review.mode === 'relay' &&
              t(
                '后续模型还会收到已有正文和交接进度。',
                'Later models also receive the draft and handoff notes. ',
              )}
            {review.team &&
              (review.team.live
                ? t(
                    '完整发言会共享给后续发言的模型和检验模型。长文会节选。',
                    'Completed messages are shared with subsequent speakers and the reviewer. Long messages may be shortened. ',
                  )
                : review.team.blind
                  ? t(
                      '工作台用随机代号分享其他人的答案，检验模型会收到匿名答案和评语。长文可能节选。原文中的身份线索会保留，网页端请为每一步新建对话。',
                      'Participants see other answers under random labels. The reviewer sees anonymous answers and feedback. Long replies may be shortened. Text can still reveal identity. Start a fresh web chat at each step. ',
                    )
                  : review.team.rounds
                    ? t(
                        '提案和每轮发言会在参与模型间共享，最后交给检验模型汇总。过长的内容会节选。',
                        'Proposals and replies are shared with participants and the reviewer. Long messages may be shortened. ',
                      )
                    : t(
                        '主模型也参与并行。分工会发给各参与者，检验模型会收到分工和各方报告。',
                        'The lead also completes a subtask. Each participant gets their own assignment. The reviewer receives all assignments and reports. ',
                      ))}
            {recipients.some(
              (s) => !isWeb(s.provider) && s.provider !== 'ollama' && s.provider !== 'openwebui',
            ) && t('云端模型将收到所选内容。', 'Cloud models receive the selected content. ')}
            {recipients.some((s) => s.provider === 'openwebui') &&
              t(
                '本机 Open WebUI 也可能将内容转发到云端。',
                'Local Open WebUI may also forward content to cloud services.',
              )}
          </p>
          <div className="actions confirm-actions">
            <button className="outline" onClick={() => setReview(null)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="primary"
              disabled={
                changed ||
                editingCopy ||
                (!review.demo && (!decision || decision.failed || !!decision.hidden.size)) ||
                budgetPlan.blocked ||
                reservations.blocked ||
                (confirmRecipients && consent !== review)
              }
              onClick={() => void reservations.approve((pins) => submit(approvedBackup, pins))}
            >
              {t('确认执行', 'Confirm run')}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
