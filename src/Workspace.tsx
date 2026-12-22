import { useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  FileText,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  SquareTerminal,
} from 'lucide-react'
import { diffLines } from 'diff'
import { api, type Client } from './data'
import { language, t } from './i18n'
import { Modal } from './ui'
import {
  memberName,
  ModelProgress,
  ModelReports,
  useWorkspaceModels,
  WorkspaceModels,
} from './WorkspaceModels'
import { runWorkspace, type WorkspaceProgress, type WorkspaceResult as Result } from './workspaceRun'
import './workspace.css'

type Props = { clients: Client[]; busy: boolean; connect: () => void; onBusy?: (busy: boolean) => void }
type Folder = { id: string; root: string; files: string[]; truncated: boolean }
type Change = Result['changes'][number]
type ConsoleResult = { command: string; output: string; exitCode: number | null }
type Confirmation = {
  title: string
  message: string
  label: string
  details: string[]
  requiresModels?: boolean
  accept: () => void
}

function Changes({ changes }: { changes: Change[] }) {
  const diffs = useMemo(
    () =>
      changes.map(({ before, after }) =>
        diffLines(before ?? '', after ?? '', { maxEditLength: 500, timeout: 20 }),
      ),
    [changes],
  )
  return changes.map(({ path, before, after }, i) => (
    <details className="ws-diff" key={path} open={i === 0}>
      <summary>
        {path}{' '}
        <small>
          {before === null ? t('新增', 'New') : after === null ? t('删除', 'Deleted') : t('修改', 'Modified')}
        </small>
      </summary>
      <pre>
        {diffs[i]?.map(({ value, added, removed }, index) => {
          const Tag = added ? 'ins' : removed ? 'del' : 'span'
          return <Tag key={index}>{value}</Tag>
        }) ?? (
          <>
            <del>{before}</del>
            <ins>{after}</ins>
          </>
        )}
      </pre>
    </details>
  ))
}

export default function Workspace({ clients, busy, connect, onBusy }: Props) {
  const [folder, setFolder] = useState<Folder>()
  const [path, setPath] = useState('')
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<{ path: string; content: string }>()
  const [prompt, setPrompt] = useState('')
  const [mode, setMode] = useState('review')
  const models = useWorkspaceModels(clients)
  const { steps, team, ready } = models
  const [progress, setProgress] = useState<WorkspaceProgress[]>([])
  const [result, setResult] = useState<Result>()
  const [undo, setUndo] = useState<Result>()
  const [kind, setKind] = useState('check')
  const [script, setScript] = useState('')
  const [output, setOutput] = useState<ConsoleResult>()
  const [confirm, setConfirm] = useState<Confirmation>()
  const [operation, setOperation] = useState('')
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const pending = result?.status === 'pending'
  const locked = !!operation || busy
  const scripts = folder?.files.filter((p) => /\.[cm]?js$/i.test(p)) ?? []
  const file = scripts.includes(script)
    ? script
    : (scripts.find((p) => selected.includes(p)) ?? scripts[0] ?? '')
  const visible = folder?.files.filter((p) => p.toLowerCase().includes(query.trim().toLowerCase())) ?? []
  const request = async <T,>(action: string, data: object = {}): Promise<T> => {
    const response = await api(
      'workspace',
      { action, language: language(), id: folder?.id, ...data },
      controller.current?.signal,
    )
    return response.json()
  }
  async function perform(action: string, work: (signal: AbortSignal) => Promise<void>) {
    if (controller.current || busy) return
    const current = new AbortController()
    controller.current = current
    const active = ['run', 'terminal', 'apply', 'undo'].includes(action)
    if (active) onBusy?.(true)
    setOperation(action)
    setError('')
    try {
      await work(current.signal)
    } catch (e) {
      setError(
        current.signal.aborted
          ? t('已停止。', 'Stopped.')
          : e instanceof Error
            ? e.message
            : t('操作失败。', 'Operation failed.'),
      )
    } finally {
      controller.current = null
      setOperation('')
      if (active) onBusy?.(false)
    }
  }
  function open(pick: boolean) {
    void perform('open', async () => {
      const root = pick ? (await request<{ path: string | null }>('pick')).path : path.trim()
      if (!root) return
      const next = await request<Folder>('open', { path: root })
      setFolder(next)
      // A new project may have a different audience. Choose recipients explicitly.
      models.change({ steps: [], lead: 0, reviewer: 0 })
      setEditing(false)
      setPath(next.root)
      setSelected([])
      setQuery('')
      setMode('review')
      setPrompt('')
      setResult(undefined)
      setUndo(undefined)
      setScript('')
      setOutput(undefined)
    })
  }
  function refresh(changes: Change[] = []) {
    return request<Pick<Folder, 'files' | 'truncated'>>('list').then((data) => {
      setFolder((current) => current && { ...current, ...data })
      const written = changes.filter((c) => c.after !== null).map((c) => c.path)
      setSelected((current) =>
        Array.from(new Set([...current, ...written]))
          .filter((p) => data.files.includes(p))
          .slice(0, 32),
      )
      if (changes.length) setQuery('')
    })
  }
  function run() {
    if (!folder || pending || !ready) return
    const start = () =>
      void perform('run', async (signal) => {
        setProgress([])
        setResult(undefined)
        const response = await runWorkspace(
          { id: folder.id, prompt, paths: selected, mode, steps, team },
          signal,
          (event) =>
            setProgress((current) => [
              ...current.filter((p) => p.phase !== event.phase || p.index !== event.index),
              event,
            ]),
        )
        setResult(response)
        if (response.status === 'applied') {
          setUndo(response)
          setOutput(undefined)
          setOperation('list')
          await refresh(response.changes)
        }
      })
    if (mode !== 'auto') return start()
    setConfirm({
      title: t('允许自动写入？', 'Allow automatic writes?'),
      message: t(
        '允许按最终方案创建文件或改写所选文件。涉及删除时仍需确认。只能撤销最近一次写入。',
        'Allow the final proposal to create files or update selected files. Deletions still need review. Only the latest write can be undone.',
      ),
      details: [folder.root, ...steps.map(memberName)],
      requiresModels: true,
      label: t('允许并执行', 'Allow and run'),
      accept: start,
    })
  }
  function resolve(action: 'apply' | 'discard' | 'undo') {
    const target = action === 'undo' ? undo : result
    if (!folder || !target?.token) return
    const accept = () =>
      void perform(action, async () => {
        await request(action, { token: target.token })
        if (action === 'discard') {
          setResult(undefined)
          return
        }
        if (action === 'undo') {
          setUndo(undefined)
          if (result?.token === target.token) setResult(undefined)
        } else {
          const applied = { ...target, status: 'applied' as const }
          setResult(applied)
          setUndo(applied)
        }
        setOutput(undefined)
        await refresh(action === 'apply' ? target.changes : [])
      })
    const labels = {
      apply: [
        t('应用修改？', 'Apply changes?'),
        t(
          '将以下修改写入工作目录。只能撤销最近一次写入。',
          'Write these changes to the folder. Only the latest write can be undone.',
        ),
        t('确认应用', 'Confirm apply'),
      ],
      undo: [
        t('撤销修改？', 'Undo changes?'),
        t(
          '恢复上次写入前的内容，并移除该次新增的文件。',
          'Restore previous contents and remove files created by this write.',
        ),
        t('确认撤销', 'Confirm undo'),
      ],
      discard: [
        t('放弃修改？', 'Discard changes?'),
        t(
          '将丢弃本次方案，磁盘文件保持不变。',
          'Discard this proposal and keep the files on disk unchanged.',
        ),
        t('确认放弃', 'Confirm discard'),
      ],
    }
    const [title, message, label] = labels[action]
    setConfirm({
      title,
      message,
      label,
      details: [folder.root, ...target.changes.map((c) => c.path)],
      accept,
    })
  }
  function terminal() {
    if (!folder || !file) return
    const paths = kind === 'check' ? [] : selected.filter((p) => p !== file && /\.(?:[cm]?js|json)$/i.test(p))
    const entry = './' + file
    setConfirm({
      title: t('执行本地命令？', 'Run local command?'),
      message:
        kind === 'check'
          ? t('仅检查 JavaScript 语法。', 'Check JavaScript syntax only.')
          : t(
              '仅运行可信代码。网络未隔离，命令产生的副作用无法撤销。运行上限 15 秒。',
              'Run trusted code only. Network access is not isolated. Side effects cannot be undone. Time limit 15 seconds.',
            ),
      details: [
        folder.root,
        'node ' +
          (kind === 'check' ? '--check ' : kind === 'test' ? '--test ' : '') +
          (/\s/.test(entry) ? JSON.stringify(entry) : entry),
        ...(paths.length ? ['', t('可读取的依赖', 'Readable dependencies'), ...paths] : []),
      ],
      label: t('确认执行', 'Confirm run'),
      accept: () =>
        void perform('terminal', async () => {
          setOutput(undefined)
          setOutput(await request<ConsoleResult>('terminal', { path: file, paths, kind, confirm: true }))
          setOperation('list')
          await refresh()
        }),
    })
  }
  const finalCallDone = progress.some(
    (p) => (p.phase === 'review' || p.phase === 'single') && p.status === 'done',
  )
  const cancel = (operation === 'run' && !finalCallDone) || operation === 'terminal'
  const errorMessage = error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
  const openForm = (
    <form
      className="ws-open"
      onSubmit={(e) => {
        e.preventDefault()
        if (path.trim() && !locked) open(false)
      }}
    >
      <button className="primary" type="button" onClick={() => open(true)} disabled={locked}>
        <FolderOpen />
        {t('选择文件夹', 'Choose folder')}
      </button>
      <div className="ws-row">
        <input
          aria-label={t('工作目录', 'Project folder')}
          placeholder={t('或粘贴文件夹的绝对路径', 'Or paste an absolute folder path')}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          disabled={locked}
        />
        <button className="outline" disabled={locked || !path.trim()}>
          {t('打开', 'Open')}
        </button>
      </div>
      {errorMessage}
    </form>
  )
  if (!folder)
    return (
      <div className="workspace ws-welcome">
        <FolderOpen aria-hidden />
        <h1>{t('打开项目文件夹', 'Open a project folder')}</h1>
        <p>
          {t(
            '选择项目文件，交给一个或多个模型协作，审阅后再保存修改。',
            'Choose project files, work with one or more models and review changes before saving.',
          )}
        </p>
        {openForm}
      </div>
    )
  return (
    <div className="workspace">
      <div className="ws-title">
        <FolderOpen />
        <div>
          <h1>{folder.root.split(/[\\/]/).pop()}</h1>
          <small>{folder.root}</small>
        </div>
        <button
          className="outline"
          disabled={locked}
          onClick={() => {
            setEditing(true)
            setPath(folder.root)
            setError('')
          }}
        >
          {t('切换目录', 'Switch folder')}
        </button>
      </div>
      <div className="ws-grid">
        <div className="ws-browser">
          <div className="line">
            <h3>{t('项目文件', 'Project files')}</h3>
            <button
              className="icon"
              aria-label={t('刷新文件', 'Refresh files')}
              disabled={locked}
              onClick={() => void perform('list', () => refresh())}
            >
              <RefreshCw className={operation === 'list' ? 'spin' : ''} />
            </button>
          </div>
          <label className="ws-search">
            <Search />
            <input
              type="search"
              placeholder={t('筛选文件', 'Filter files')}
              aria-label={t('筛选文件', 'Filter files')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="ws-files">
            {visible.map((p) => (
              <div className="ws-file" key={p}>
                <input
                  type="checkbox"
                  checked={selected.includes(p)}
                  aria-label={t('选择 ', 'Select ') + p}
                  disabled={locked || (!selected.includes(p) && selected.length >= 32)}
                  onChange={(e) =>
                    setSelected(e.target.checked ? [...selected, p] : selected.filter((v) => v !== p))
                  }
                />
                <button
                  title={p}
                  aria-label={t('预览 ', 'Preview ') + p}
                  disabled={locked}
                  onClick={() =>
                    void perform('read', async () =>
                      setPreview({ path: p, ...(await request<{ content: string }>('read', { path: p })) }),
                    )
                  }
                >
                  <FileText />
                  <span>{p}</span>
                </button>
              </div>
            ))}
            {!visible.length && (
              <small>
                {query ? t('没有匹配的文件', 'No matching files') : t('暂无可选文件', 'No eligible files')}
              </small>
            )}
          </div>
          <div className="line">
            <small>
              {t('已选 ', 'Selected ')}
              {selected.length} / 32
            </small>
            {selected.length > 0 && (
              <button className="text" disabled={locked} onClick={() => setSelected([])}>
                {t('清空选择', 'Clear')}
              </button>
            )}
          </div>
          {folder.truncated && (
            <small>
              {t(
                '仅显示部分文件，请打开更小的子目录。',
                'Some files are hidden. Open a smaller folder to see more.',
              )}
            </small>
          )}
        </div>
        <div className="ws-main">
          <div className="ws-compose">
            <textarea
              aria-label={t('工作区任务', 'Workspace task')}
              value={prompt}
              disabled={!!operation || pending}
              maxLength={12000}
              placeholder={t(
                '描述要完成的工作，例如为所选模块添加测试。',
                'Describe the task, e.g. add tests for the selected module.',
              )}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <WorkspaceModels models={models} disabled={locked || pending} connect={connect} />
            <div className="ws-row">
              <select
                aria-label={t('执行权限', 'Permissions')}
                value={mode}
                onChange={(e) => setMode(e.target.value)}
                disabled={locked || pending}
              >
                <option value="read">{t('只读', 'Read only')}</option>
                <option value="review">{t('修改前确认', 'Review edits')}</option>
                <option value="auto">{t('自动写入', 'Auto-write')}</option>
              </select>
              {team && (
                <small>{t(`预计 ${steps.length + 2} 次调用`, `Est. ${steps.length + 2} calls`)}</small>
              )}
              <button
                className="primary"
                disabled={locked || pending || !ready || !prompt.trim()}
                onClick={run}
              >
                <ArrowUp />
                {t('开始执行', 'Run task')}
              </button>
            </div>
          </div>
          {ready && (
            <small>
              {team
                ? t(
                    '主模型分工，所有成员并行处理，检验模型汇总。任务、所选文件和协作内容将在所选模型间共享。',
                    'The lead assigns work, everyone contributes in parallel and the reviewer integrates. Selected models share the task, selected files and contributions.',
                  )
                : t(
                    '运行时会将任务和所选文件发送给所选模型。',
                    'The selected model receives the task and selected files.',
                  )}{' '}
              {mode === 'read'
                ? t('只分析，不修改文件。', 'Analysis only.')
                : mode === 'review'
                  ? t('确认后才会写入。', 'Review before saving.')
                  : t('修改会直接写入工作目录。', 'Changes are written automatically.')}
            </small>
          )}
          {operation && (
            <div role="status" className="ws-row">
              <i className="spinner" />
              {operation === 'run' ? (
                <ModelProgress steps={steps} events={progress} />
              ) : operation === 'terminal' ? (
                t('正在执行命令…', 'Running command…')
              ) : (
                t('正在处理…', 'Working…')
              )}
              {cancel && (
                <button className="outline" onClick={() => controller.current?.abort()}>
                  <Square />
                  {t('停止', 'Stop')}
                </button>
              )}
            </div>
          )}
          {!editing && errorMessage}
          {result && (
            <div className="ws-result">
              <div className="line">
                <h3>
                  {pending
                    ? t('待确认的修改', 'Review changes')
                    : result.status === 'applied'
                      ? t('已应用修改', 'Changes applied')
                      : t('执行结果', 'Result')}
                </h3>
                {result.usage?.inputTokens != null && result.usage.outputTokens != null && (
                  <small>{result.usage.inputTokens + result.usage.outputTokens} Tokens</small>
                )}
              </div>
              <ModelReports reports={result.reports} />
              <pre>{result.summary}</pre>
              <Changes changes={result.changes} />
              {pending && (
                <div className="actions">
                  <button className="outline" disabled={locked} onClick={() => resolve('discard')}>
                    {t('放弃修改', 'Discard changes')}
                  </button>
                  <button className="primary" disabled={locked} onClick={() => resolve('apply')}>
                    {t('应用修改', 'Apply changes')}
                  </button>
                </div>
              )}
            </div>
          )}
          {undo && !pending && (
            <div className="ws-row">
              <button className="text" disabled={locked} onClick={() => resolve('undo')}>
                <RotateCcw />
                {t('撤销修改', 'Undo changes')}
              </button>
              <small>
                {t('限本次会话，闲置两小时后失效。', 'Available this session until two hours of inactivity.')}
              </small>
            </div>
          )}
          <div className="ws-terminal">
            <h3>
              <SquareTerminal />
              {t('终端', 'Terminal')}
            </h3>
            {scripts.length ? (
              <div className="ws-row">
                <select
                  aria-label={t('终端文件', 'Terminal file')}
                  value={file}
                  disabled={locked}
                  onChange={(e) => setScript(e.target.value)}
                >
                  {scripts.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
                <select
                  aria-label={t('终端操作', 'Terminal action')}
                  value={kind}
                  disabled={locked}
                  onChange={(e) => setKind(e.target.value)}
                >
                  <option value="check">{t('语法检查', 'Check syntax')}</option>
                  <option value="test">{t('运行测试', 'Run test')}</option>
                  <option value="run">{t('运行脚本', 'Run script')}</option>
                </select>
                <button className="outline" disabled={locked || pending} onClick={terminal}>
                  {t('执行命令', 'Run command')}
                </button>
              </div>
            ) : (
              <small>
                {t(
                  '工作目录中有 JavaScript 文件时，可在这里检查语法或运行测试。',
                  'Add a JavaScript file to check syntax or run tests here.',
                )}
              </small>
            )}
            {!!scripts.length && kind !== 'check' && (
              <small>
                {t(
                  '在文件列表中勾选需要读取的 JavaScript 和 JSON 依赖。',
                  'Select any JavaScript and JSON dependencies in the file list.',
                )}
              </small>
            )}
            {output && (
              <pre className="ws-output" role="status">
                $ {output.command}
                {'\n'}
                {output.output}
                {'\n'}
                {t('退出码', 'Exit code')} {output.exitCode ?? '—'}
              </pre>
            )}
          </div>
        </div>
      </div>
      {editing && (
        <Modal
          title={t('切换目录', 'Switch folder')}
          close={() => {
            if (!operation) setEditing(false)
          }}
        >
          <p>
            {t(
              '打开目录将清空当前任务、待确认的修改和撤销记录。',
              'Opening a folder clears the current task, pending changes and undo history.',
            )}
          </p>
          {openForm}
        </Modal>
      )}
      {preview && (
        <Modal title={t('文件预览', 'File preview')} close={() => setPreview(undefined)}>
          <p>{preview.path}</p>
          <pre className="ws-code">{preview.content || t('空文件', 'Empty file')}</pre>
        </Modal>
      )}
      {confirm && (
        <Modal title={confirm.title} close={() => setConfirm(undefined)}>
          <p>{confirm.message}</p>
          <pre className="ws-code">{confirm.details.join('\n')}</pre>
          {confirm.requiresModels && !ready && (
            <p className="error" role="alert">
              {t(
                '有模型已不可用，请返回重新选择。',
                'A model is unavailable. Go back and update your selection.',
              )}
            </p>
          )}
          <div className="actions">
            <button className="outline" onClick={() => setConfirm(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="primary"
              onClick={() => {
                confirm.accept()
                setConfirm(undefined)
              }}
              disabled={locked || (confirm.requiresModels && !ready)}
            >
              {confirm.label}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
