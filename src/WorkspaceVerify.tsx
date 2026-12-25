import { useState } from 'react'
import { Plus, Square, Trash2 } from 'lucide-react'
import { t } from './i18n'
import { Modal } from './ui'
import { pairedFiles, isTestPath } from '../shared/workspace-tests.mjs'
import './workspace-verify.css'

type Check = { kind: 'check' | 'test'; path: string }
type Step = {
  command: string
  output: string
  exitCode: number | null
  reason?: 'missing' | 'timeout' | 'output' | 'empty' | 'unconfirmed' | 'reduced' | 'regression'
  counts?: { passed: number; failed: number; skipped: number; todo: number; cancelled: number }
}
export type VerificationSummary = { status: 'passed' | 'failed' | 'interrupted' }
export type Verification = VerificationSummary & {
  results: { baseline: Step; candidate: Step; originalTests?: Step }[]
}
type Request = { checks: Check[]; paths: string[]; confirm: true }
export type VerificationPlan = Pick<Request, 'checks' | 'paths'>
type Props = {
  files: string[]
  selected: string[]
  changes: { path: string; after: string | null }[]
  initial?: VerificationSummary
  priorPlan?: VerificationPlan
  locked: boolean
  running: boolean
  onCancel: () => void
  onVerify: (request: Request, done: (result: Verification) => void) => void
}

function suggest(path: string): Check {
  return { kind: /\.(?:test|spec)\.[cm]?js$/i.test(path) ? 'test' : 'check', path }
}

function command({ kind, path }: Check) {
  return 'node --' + kind + ' ' + (/\s/.test(path) ? JSON.stringify('./' + path) : './' + path)
}

function outcome(step: Step) {
  if (step.reason === 'empty') return t('未有效验证，无实际通过的测试', 'No tests actually passed')
  if (step.reason === 'unconfirmed')
    return t(
      '脚本运行成功，验证未确认。请使用 node:test 注册测试',
      'Script ran, but tests are unconfirmed. Register tests with node:test',
    )
  if (step.reason === 'reduced') return t('原有测试缺失或被替换', 'Original tests are missing or replaced')
  if (step.reason === 'regression')
    return t('修改版未通过原有测试', 'The proposed code failed the original tests')
  if (step.reason === 'missing') return t('原版没有此文件', 'New file, no baseline')
  if (step.reason === 'timeout') return t('超时', 'Timed out')
  if (step.reason === 'output') return t('输出过长', 'Output limit reached')
  if (step.exitCode === 0) return t('通过', 'Passed')
  if (step.exitCode === null) return t('已中止', 'Stopped')
  return t('退出码 ', 'Exit code ') + step.exitCode
}

export default function WorkspaceVerify({
  files,
  selected,
  changes,
  initial,
  priorPlan,
  locked,
  running,
  onCancel,
  onVerify,
}: Props) {
  const included = new Set([...changes.map((c) => c.path), ...selected])
  const removed = new Set(changes.filter((c) => c.after === null).map((c) => c.path))
  const readable = [...new Set([...included, ...files])].filter(
    (p) => !removed.has(p) && !/[*,?\[\]{}]/.test(p) && /\.(?:[cm]?js|json)$/i.test(p),
  )
  const scripts = readable.filter((p) => /\.[cm]?js$/i.test(p))
  const [open, setOpen] = useState(false)
  const [checks, setChecks] = useState<Check[]>(() => {
    if (priorPlan?.checks.length) return priorPlan.checks
    const paths = scripts.filter((p) => included.has(p))
    const test = paths.find((p) => suggest(p).kind === 'test')
    return [suggest(test ?? paths[0] ?? '')]
  })
  const [extra, setExtra] = useState<string[]>(() => priorPlan?.paths ?? [])
  const [query, setQuery] = useState('')
  const [report, setReport] = useState<Verification>()
  const status = initial?.status ?? report?.status
  if (!scripts.length && !status) return null
  const entries = new Set(checks.map((c) => c.path).filter(Boolean))
  const relatedTests = [
    ...new Set(
      changes
        .filter((c) => c.after !== null && !isTestPath(c.path))
        .flatMap((c) => pairedFiles(c.path, scripts))
        .filter((path) => !entries.has(path)),
    ),
  ].slice(0, 4)
  const paths = extra.filter((p) => !entries.has(p))
  const all = new Set([...included, ...entries, ...paths])
  const options = readable.filter((p) => !included.has(p) && !entries.has(p))
  const duplicate = new Set(checks.map(command)).size !== checks.length
  const required = (i: number) => i < (priorPlan?.checks.length ?? 0)
  const update = (index: number, value: Check) =>
    setChecks(checks.map((check, i) => (i === index ? value : check)))
  function start() {
    setOpen(false)
    setReport(undefined)
    onVerify({ checks, paths, confirm: true }, setReport)
  }
  return (
    <section className="ws-verify">
      <div className="ws-row">
        {running ? (
          <button className="outline" onClick={onCancel}>
            <Square />
            {t('停止验证', 'Stop verification')}
          </button>
        ) : (
          <button className="outline" onClick={() => setOpen(true)} disabled={locked || !scripts.length}>
            {status ? t('重新验证', 'Verify again') : t('在副本中验证', 'Verify in copies')}
          </button>
        )}
        <small role="status" className={!running && status && status !== 'passed' ? 'error' : undefined}>
          {running
            ? t('正在分别检查原版和修改版…', 'Checking the original and proposed versions…')
            : status === 'passed'
              ? t(
                  '修改版已通过所选检查。尚未写入项目。',
                  'Proposed changes passed the selected checks. Nothing was applied.',
                )
              : status
                ? t(
                    '验证未通过或已中断。请重新验证通过后再应用，或放弃方案。',
                    'Verification failed or stopped. Verify successfully before applying, or discard the proposal.',
                  )
                : t('写入前对比两版的语法或测试结果。', 'Compare syntax checks or tests before applying.')}
        </small>
      </div>
      {!running &&
        status === report?.status &&
        report?.results.map(({ baseline, candidate, originalTests }) => (
          <details key={candidate.command} className="ws-verification-log">
            <summary>
              <code>{candidate.command}</code>
              <small>
                {t('原版', 'Original')} {outcome(baseline)} → {t('修改版', 'Proposed')} {outcome(candidate)}
              </small>
            </summary>
            {[baseline, candidate, ...(originalTests ? [originalTests] : [])].map((step, index) => (
              <div key={index}>
                <b>
                  {index === 2
                    ? t('修改版运行原有测试', 'Proposed code with original tests')
                    : index
                      ? t('修改版', 'Proposed')
                      : t('原版', 'Original')}
                </b>{' '}
                · {outcome(step)}
                {step.counts && (
                  <p>
                    {t('通过 ', 'Passed ')}
                    {step.counts.passed}
                    {' · '}
                    {t('失败 ', 'Failed ')}
                    {step.counts.failed}
                    {' · '}
                    {t('跳过 ', 'Skipped ')}
                    {step.counts.skipped}
                    {' · '}
                    {t('待办 ', 'Todo ')}
                    {step.counts.todo}
                    {step.counts.cancelled > 0 && ' · ' + t('取消 ', 'Cancelled ') + step.counts.cancelled}
                  </p>
                )}
                {step.output && <pre className="ws-output">{step.output}</pre>}
              </div>
            ))}
          </details>
        ))}
      {open && (
        <Modal title={t('在临时副本中验证', 'Verify in temporary copies')} close={() => setOpen(false)}>
          <div className="ws-verification-plan">
            <p>
              {t(
                '分别检查原版和修改版。若测试文件有改动，还会用原有测试检查修改版。新增脚本仅在修改版运行。每条最多 15 秒，结束后删除副本。',
                'Check both versions. If tests change, also run the original tests on the proposed code. New scripts run only on the proposed version. Each command has 15 seconds. Copies are deleted afterwards.',
              )}
            </p>
            {priorPlan && (
              <small>
                {t(
                  '已保留上次检查。可补充检查、调整依赖。',
                  'Previous checks were kept. Add checks or adjust dependencies as needed.',
                )}
              </small>
            )}
            {checks.map(({ kind, path }, i) => (
              <div className="ws-check" key={i}>
                <select
                  disabled={locked || required(i)}
                  aria-label={t('检查方式 ', 'Check type ') + (i + 1)}
                  value={kind}
                  onChange={(e) => update(i, { kind: e.target.value === 'test' ? 'test' : 'check', path })}
                >
                  <option value="check">{t('语法检查', 'Syntax')}</option>
                  <option value="test">{t('运行测试', 'Test')}</option>
                </select>
                <select
                  disabled={locked || required(i)}
                  aria-label={t('检查文件 ', 'Check file ') + (i + 1)}
                  value={path}
                  onChange={(e) => update(i, suggest(e.target.value))}
                >
                  <option value="" disabled>
                    {t('选择文件', 'Select a file')}
                  </option>
                  {scripts.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
                {checks.length > 1 && !required(i) && (
                  <button
                    className="icon"
                    disabled={locked}
                    aria-label={t('移除检查 ', 'Remove check ') + (i + 1)}
                    onClick={() => setChecks(checks.filter((_, j) => i !== j))}
                  >
                    <Trash2 />
                  </button>
                )}
              </div>
            ))}
            {checks.length < 4 && relatedTests.length > 0 && (
              <div className="ws-row">
                <small>{t('与修改文件同名的测试', 'Tests matching the changed modules')}</small>
                {relatedTests.map((path) => (
                  <button
                    className="text ws-related-test"
                    key={path}
                    disabled={locked || checks.some((c) => !c.path)}
                    onClick={() => setChecks([...checks, { kind: 'test', path }])}
                  >
                    <Plus />
                    {path}
                  </button>
                ))}
              </div>
            )}
            {checks.length < 4 && (
              <button
                className="text"
                disabled={locked || checks.some((c) => !c.path)}
                onClick={() => {
                  const next = scripts.find((p) => !entries.has(p))
                  setChecks([
                    ...checks,
                    next
                      ? suggest(next)
                      : { path: checks[0].path, kind: checks[0].kind === 'test' ? 'check' : 'test' },
                  ])
                }}
              >
                <Plus />
                {t('添加检查', 'Add check')}
              </button>
            )}
            {!!options.length && (
              <details>
                <summary>
                  {t('额外依赖', 'Additional dependencies')} · {paths.length}
                </summary>
                <input
                  type="search"
                  value={query}
                  placeholder={t('搜索 JS 或 JSON 文件', 'Find JS or JSON files')}
                  aria-label={t('搜索额外依赖', 'Search additional dependencies')}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <div className="ws-verification-files">
                  {options
                    .filter((p) => p.toLowerCase().includes(query.trim().toLowerCase()))
                    .map((p) => (
                      <label key={p}>
                        <input
                          type="checkbox"
                          checked={extra.includes(p)}
                          disabled={locked}
                          onChange={(e) =>
                            setExtra(e.target.checked ? [...extra, p] : extra.filter((v) => v !== p))
                          }
                        />
                        {p}
                      </label>
                    ))}
                </div>
              </details>
            )}
            <pre className="ws-code">
              {[
                ...checks.filter((c) => c.path).map(command),
                '',
                t('允许复制的文件', 'Files approved for copying'),
                ...all,
              ].join('\n')}
            </pre>
            <small>
              {t(
                '只运行可信代码。Node 限制文件访问，不提供系统级隔离，网络仍可访问。开始后，修改版须通过所选检查才能应用。',
                'Run trusted code only. Node restricts file access. There is no OS sandbox and network access is possible. Once started, the proposed version must pass before you can apply.',
              )}
            </small>
            {duplicate && (
              <small className="error">{t('请移除重复检查。', 'Remove duplicate checks.')}</small>
            )}
            {all.size > 32 && (
              <small className="error">{t('最多复制 32 个文件。', 'Copy up to 32 files.')}</small>
            )}
            <div className="actions">
              <button className="outline" onClick={() => setOpen(false)}>
                {t('取消', 'Cancel')}
              </button>
              <button
                className="primary"
                disabled={locked || duplicate || all.size > 32 || checks.some((c) => !c.path)}
                onClick={start}
              >
                {t('确认验证', 'Run checks')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
