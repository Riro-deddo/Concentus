import { useEffect, useRef, useState } from 'react'
import {
  AtSign,
  Clipboard,
  FileText,
  Files,
  FolderOpen,
  History,
  Image,
  LoaderCircle,
  MessagesSquare,
  Pencil,
  Plus,
  X,
} from 'lucide-react'
import { allocateMaterials, materialName } from '../shared/materials.mjs'
import { question } from '../shared/conversation.mjs'
import { display, exportStage, type Run, type Slot } from './data'
import { changeHistory, isSummary, readHistory, sameRun } from './historyStore'
import { localMaterial, type Material } from './materialDraft'
import { t } from './i18n'
import { Modal } from './ui'
import './materials.css'

type Props = {
  files?: File[]
  items: Material[]
  steps: Slot[]
  prompt: string
  project?: boolean
  openProject?: (pick: boolean) => void
  openBoard?: () => void
  close: () => void
  commit: (items: Material[]) => void
}
const maxCount = 12
const textIcon = (kind: Material['kind']) =>
  kind === 'ocr' ? <Image /> : kind === 'board' ? <MessagesSquare /> : <FileText />
const blank = () => t('请先输入文字。', 'Enter some text first.')
function assignment(item: Material, steps: Slot[], change: (to: string) => void) {
  return (
    <select
      aria-label={t('文件接收人 ', 'Recipients for ') + item.name}
      value={item.to}
      onChange={(e) => change(e.target.value)}
    >
      <option value="">{t('仅自己', 'Only me')}</option>
      {!!steps.length && <option value="*">{t('全部参与模型', 'All participants')}</option>}
      {steps.map((s, i) => (
        <option key={s.id} value={s.id}>
          #{i + 1} {display(s)}
        </option>
      ))}
    </select>
  )
}
function suggest(list: Material[]) {
  if (!list.length) return
  const names = list.map((i) => i.name).join(' ')
  if (/\.(log|trace|crash)\b/i.test(names))
    return t(
      '从日志中定位最早的关键错误，说明依据并给出最小修复和验证步骤。',
      'Find the earliest critical error, cite evidence, and explain the smallest fix and how to verify it.',
    )
  if (list.some((x) => x.kind === 'ocr'))
    return t(
      '根据截图识别出的文字分析问题，标明不确定的内容并列出核对步骤。',
      'Analyze the text recognized in the screenshots. Flag uncertainties and list verification steps.',
    )
  if (/\.(csv|xlsx|tsv)\b/i.test(names))
    return t(
      '请检查数据中的异常和缺失，列出关键发现及对应的行或字段。',
      'Check for missing values and anomalies. Summarize findings with supporting rows or fields.',
    )
  if (/\.(ts|tsx|jsx?|py|rs|swift|cs|go|java|cpp|c)\b/i.test(names))
    return t(
      '只读审阅代码，列出问题、依据和建议的回归测试。',
      'Review this code without editing it. List issues, evidence and regression tests.',
    )
  return list.length > 1
    ? t(
        '对比各份资料，标出一致结论、分歧和需要核实的问题。',
        'Compare these sources, identifying agreements, differences, and open questions.',
      )
    : t(
        '提炼材料的关键结论、未解决的问题和下一步行动，标明依据。',
        'Summarize key findings, open questions, and next steps, with evidence.',
      )
}

export function MaterialCards({
  items,
  steps,
  prompt,
  commit,
  fill,
}: Pick<Props, 'items' | 'steps' | 'prompt' | 'commit'> & { fill: (s: string) => void }) {
  const [edit, setEdit] = useState<Material>()
  function save(item: Material) {
    commit(items.map((m) => (m.id === item.id ? item : m)))
  }
  const shared = items.filter((i) => i.to)
  let limit = false
  try {
    allocateMaterials(
      items,
      steps.map((s) => s.id),
    )
  } catch {
    limit = true
  }
  const idea = !prompt.trim() && suggest(items)
  return (
    <div className="material-tray">
      <div className="material-cards">
        {items.map((item) => (
          <div key={item.id} className="material-card">
            {textIcon(item.kind)}
            <div>
              <button className="material-read" title={item.name} onClick={() => setEdit(item)}>
                <span>{item.name}</span>
                <Pencil />
              </button>
              {assignment(item, steps, (to) => save({ ...item, to }))}
            </div>
            <button
              className="icon"
              aria-label={t('移除 ', 'Remove ') + item.name}
              onClick={() => commit(items.filter((m) => m.id !== item.id))}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      {idea && (
        <button className="material-idea" onClick={() => fill(idea)}>
          {t('建议任务', 'Suggested task')} · {idea}
        </button>
      )}
      <small className={limit ? 'error' : ''} role="status">
        {limit
          ? t(
              '共享内容过长或无收件人，点文件名选取节选。合计上限 12000 字符。',
              'Shorten or reassign the selection. Click a file to edit. The combined limit is 12,000 characters.',
            )
          : shared.length
            ? t(
                '已选 ' + shared.length + ' / ' + items.length + ' 份 · 点击名称核对文字，附件仅在本页暂存。',
                shared.length +
                  ' / ' +
                  items.length +
                  ' selected · Click a name to check text. Attachments stay in this tab until submitted.',
              )
            : t(
                '资料仅自己可见。请选择收件人后再发送，刷新将清除附件。',
                'Only you can see these. Choose recipients before sending. Reloading clears attachments.',
              )}
      </small>
      {edit && (
        <Modal title={edit.name} close={() => setEdit(undefined)}>
          <div className="material-panel">
            <p>
              {edit.kind === 'ocr'
                ? t(
                    '截图仅使用本地识别的文字。请核对识别结果，原图不会发送。',
                    'Only locally recognized text is used. Review it before sharing. The image is not sent.',
                  )
                : t(
                    '可直接编辑，只保留需要的部分。不会修改原文件。',
                    'Keep just the passages you need. The source file stays unchanged.',
                  )}
            </p>
            <textarea
              aria-label={t('附件文字', 'Attachment text')}
              value={edit.text}
              onChange={(e) => setEdit({ ...edit, text: e.target.value })}
            />
            <div className="material-row">
              <small>{edit.text.length.toLocaleString()}</small>
              <button
                className="primary"
                disabled={!edit.text.trim()}
                onClick={() => {
                  save(edit)
                  setEdit(undefined)
                }}
              >
                {t('保存节选', 'Save excerpt')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

export default function Materials({
  items,
  steps,
  prompt,
  files,
  project,
  openProject,
  openBoard,
  commit,
  close,
}: Props) {
  const [screen, show] = useState<'pick' | 'history' | 'paste' | 'review'>('pick')
  const [pending, setPending] = useState<Material[]>([])
  const [busy, setBusy] = useState('')
  const [problem, error] = useState('')
  const [history, setHistory] = useState<Run>()
  const [filter, search] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const initial = useRef(false)
  const working = useRef(false)
  const max = maxCount - items.length
  const msg = t('最多添加 12 份资料。', 'Attach up to 12 items.')
  function preview(batch: Material[]) {
    if (items.length + batch.length > maxCount) {
      error(msg)
      return
    }
    setPending(batch)
    show('review')
  }
  async function upload(batch: File[]) {
    if (!batch.length || working.current) return
    error('')
    if (batch.length > max) {
      error(msg)
      return
    }
    working.current = true
    const good: Material[] = [],
      failed: string[] = []
    try {
      for (const file of batch) {
        if (!alive.current) return
        const image = /\.(png|jpg|jpeg|webp)$/i.test(file.name) || file.type.startsWith('image/')
        setBusy(
          (image
            ? t('本地识别截图文字', 'Recognizing text locally')
            : t('本地提取文字', 'Extracting text locally')) +
            ' · ' +
            file.name,
        )
        try {
          const { extractAttachment } = await import('./extractAttachment')
          if (!alive.current) return
          const value = await extractAttachment(file)
          good.push(localMaterial(materialName(file.name), value, image ? 'ocr' : 'file'))
        } catch (e) {
          failed.push(file.name + ' · ' + (e as Error).message)
        }
      }
      if (!alive.current) return
      if (good.length) preview(good)
      if (failed.length) error(failed.join('\n'))
    } finally {
      working.current = false
      if (alive.current) setBusy('')
    }
  }
  useEffect(() => {
    alive.current = true
    if (files?.length && !initial.current) {
      initial.current = true
      void upload(files)
    }
    return () => {
      alive.current = false
    }
  }, [])
  async function select(row: Run) {
    error('')
    setBusy(t('正在读取…', 'Loading…'))
    try {
      const r = isSummary(row)
        ? (await changeHistory(undefined, false, [row.id])).find((x) => x.id === row.id)
        : row
      if (!r || isSummary(r) || !sameRun(row, r)) throw Error()
      setHistory(r)
    } catch {
      error(t('记录已变更，请重新选择。', 'Record changed. Select it again.'))
    } finally {
      setBusy('')
    }
  }
  function add() {
    if (pending.some((x) => !x.text.trim())) {
      error(blank())
      return
    }
    if (
      project &&
      pending.map((x) => x.text.length + x.name.length + 6).reduce((a, b) => a + b, 0) + prompt.length + 2 >
        12000
    ) {
      error(
        t('加入后会超出 12000 字符，请先缩短。', 'Shorten the excerpt to fit the 12,000 character limit.'),
      )
      return
    }
    commit([...items, ...pending])
    close()
  }
  const rows =
    screen === 'history' && !history
      ? readHistory().filter((r) => question(r).toLowerCase().includes(filter.trim().toLowerCase()))
      : []
  const back = () => {
    error('')
    show('pick')
    setHistory(undefined)
  }
  return (
    <Modal
      title={
        screen === 'review'
          ? t('核对资料', 'Review material')
          : screen === 'history'
            ? t('引用历史任务', 'Quote a task')
            : screen === 'paste'
              ? t('引用网页文字', 'Quote a web page')
              : t('添加到任务', 'Add to task')
      }
      close={close}
    >
      <div className="material-panel">
        <input
          hidden
          type="file"
          ref={input}
          multiple
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        {busy ? (
          <p className="line" role="status">
            <LoaderCircle className="spinner" />
            {busy}
          </p>
        ) : screen === 'pick' ? (
          <>
            <div className="material-menu">
              <button onClick={() => input.current?.click()}>
                <Files />
                <span>
                  {t('添加文件或图片', 'Files or images')}
                  <small>
                    PDF · DOCX · XLSX · CSV · {t('代码、文本、截图识字', 'code, text, image OCR')}
                  </small>
                </span>
              </button>
              {openProject && (
                <button
                  onClick={() => {
                    close()
                    openProject(true)
                  }}
                >
                  <FolderOpen />
                  <span>
                    {t('打开项目文件夹', 'Open project folder')}
                    <small>
                      {t(
                        '带入任务描述，在工作区推荐相关文件',
                        'Carry the description into Workspace for file suggestions',
                      )}
                    </small>
                  </span>
                </button>
              )}
              <button onClick={() => show('history')}>
                <History />
                {t('引用历史任务', 'Quote a past task')}
              </button>
              {openBoard && (
                <button
                  onClick={() => {
                    close()
                    openBoard()
                  }}
                >
                  <MessagesSquare />
                  {t('引用留言或开始讨论', 'Quote a note or discuss')}
                </button>
              )}
              <button
                onClick={() => {
                  setPending([localMaterial(t('网页选段', 'Web excerpt'), '', 'web')])
                  show('paste')
                }}
              >
                <Clipboard />
                {t('引用网页文字', 'Quote web text')}
              </button>
            </div>
            <small>
              {t(
                '可拖入文件、粘贴截图。文字在本机提取。文本最多 1 MiB，文档和图片每份最多 12 MiB，扫描页请转为图片。',
                'Drop files or paste screenshots. Text is extracted locally. Text files up to 1 MiB, documents and images up to 12 MiB. Convert scanned pages to images.',
              )}
            </small>
          </>
        ) : screen === 'history' ? (
          <>
            {!history ? (
              <>
                <input
                  type="search"
                  value={filter}
                  placeholder={t('搜索任务', 'Search tasks')}
                  onChange={(e) => search(e.target.value)}
                />
                <div className="material-menu material-history">
                  {rows.map((row) => (
                    <button key={row.id} onClick={() => void select(row)}>
                      <History />
                      <span>{question(row).slice(0, 144)}</span>
                    </button>
                  ))}
                  {!rows.length && <small>{t('没有匹配的任务。', 'No matching tasks.')}</small>}
                </div>
              </>
            ) : (
              <>
                <div className="material-menu material-history">
                  <button
                    onClick={() =>
                      preview([localMaterial(t('任务原文', 'Task'), question(history), 'history')])
                    }
                  >
                    <FileText />
                    {question(history).slice(0, 130)}
                  </button>
                  {history.results.map((r, i) =>
                    r.status === 'done' && r.output ? (
                      <button
                        key={i}
                        onClick={() =>
                          preview([localMaterial(exportStage(history, i), r.output!, 'history')])
                        }
                      >
                        <AtSign />
                        <span>
                          {exportStage(history, i)}
                          <small>{r.output.slice(0, 96)}</small>
                        </span>
                      </button>
                    ) : null,
                  )}
                </div>
              </>
            )}
            <button className="text" onClick={() => (history ? setHistory(undefined) : back())}>
              {t('返回', 'Back')}
            </button>
          </>
        ) : (
          <>
            {screen === 'paste' && (
              <p>
                {t(
                  '粘贴要引用的网页正文。桌面端还可打开右上角浏览器，选中正文后点「引用」。',
                  'Paste a passage. On desktop you can also select text and use Quote in the side browser.',
                )}
              </p>
            )}
            <small>
              {project
                ? t(
                    '标题和节选将插入项目任务草稿，确认后发给参与模型。文件标题只含文件名，不附加目录。',
                    'The project team will receive the titles and excerpts after confirmation. File titles omit folders.',
                  )
                : t(
                    '核对标题和节选，再选择收件人。文件标题不含目录。所有资料卡仅在本页暂存，刷新后请重新添加并选择收件人。',
                    'Review titles and excerpts before choosing recipients. File titles omit folders. All cards stay in this tab. Add them and select recipients again after reloading.',
                  )}
            </small>
            {pending.map((m) => (
              <div className="material-entry" key={m.id}>
                <div className="material-row">
                  <b>
                    {textIcon(m.kind)} {m.name}
                  </b>
                  {pending.length > 1 && (
                    <button
                      className="icon"
                      aria-label={t('移除', 'Remove')}
                      onClick={() => setPending(pending.filter((x) => x !== m))}
                    >
                      <X />
                    </button>
                  )}
                </div>
                {m.kind === 'ocr' && (
                  <small>
                    {t(
                      '请核对识别文字，只发送文字，不发送原图。',
                      'Check recognized text. Only the text will be sent, not the image.',
                    )}
                  </small>
                )}
                <textarea
                  aria-label={m.name}
                  value={m.text}
                  maxLength={200000}
                  onChange={(e) =>
                    setPending(pending.map((x) => (x === m ? { ...m, text: e.target.value } : x)))
                  }
                />
                <div className="material-row">
                  <small>
                    {m.text.length.toLocaleString()}{' '}
                    {m.text.length > 12000 && t('· 请选取节选', '· Choose an excerpt')}
                  </small>
                  {!project &&
                    assignment(m, steps, (to) =>
                      setPending(pending.map((x) => (x === m ? { ...m, to } : x))),
                    )}
                </div>
              </div>
            ))}
            <div className="material-row">
              <button className="text" onClick={back}>
                {t('返回', 'Back')}
              </button>
              <button
                className="primary"
                onClick={add}
                disabled={!pending.length || pending.some((x) => !x.text.trim())}
              >
                <Plus />
                {project ? t('插入草稿', 'Insert draft') : t('添加到任务', 'Add to task')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
