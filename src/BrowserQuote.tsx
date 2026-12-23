import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Globe } from 'lucide-react'
import { appendSelection, browserSelection, maxSelection, type Selection } from '../shared/browser-quote.mjs'
import { t } from './i18n'
import { Modal } from './ui'
import './browser-quote.css'

type Target = { label: string; insert: (text: string) => void; reply?: boolean; limit?: number }
type Fields = Map<HTMLTextAreaElement, Target>
const Inbox = createContext<Fields | null>(null)

// Register only task editors. Project notes, account credentials and search boxes
// can never receive a quotation, even if they have keyboard focus.
export function useQuoteTarget(ref: RefObject<HTMLTextAreaElement | null>, target: Target) {
  const fields = useContext(Inbox)
  useLayoutEffect(() => {
    const field = ref.current
    if (!fields || !field) return
    fields.set(field, target)
    return () => {
      fields.delete(field)
    }
  })
}

function available(field: HTMLTextAreaElement) {
  return field.isConnected && !field.disabled && !field.readOnly && !!field.getClientRects().length
}

type Destination = Target & { field: HTMLTextAreaElement; previous: string }
type Preview = Selection & { choices: Destination[] }

export function BrowserQuotes({
  desktop,
  notify,
  children,
}: {
  desktop: boolean
  notify: (text: string) => void
  children: ReactNode
}) {
  const [fields] = useState<Fields>(() => new Map())
  const [preview, show] = useState<Preview>()
  useEffect(() => {
    if (!desktop) return
    function receive(event: Event) {
      const selected = browserSelection((event as CustomEvent).detail)
      if (!selected) return
      if (document.querySelector('dialog[open]'))
        return notify(
          t('请先关闭当前对话框，再引用网页。', 'Close the current dialog before quoting a page.'),
        )
      const choices = [...fields]
        .filter(([field]) => available(field))
        .map(([field, target]) => ({ ...target, field, previous: field.value }))
      if (!choices.length)
        return notify(
          t(
            '请先打开任务、追问、网页回复或工作区输入框。',
            'Open a task, follow-up, website reply or workspace editor first.',
          ),
        )
      show({ ...selected, choices })
    }
    window.addEventListener('concentus:quote', receive)
    return () => window.removeEventListener('concentus:quote', receive)
  }, [desktop, fields, notify])
  return (
    <Inbox.Provider value={desktop ? fields : null}>
      {children}
      {desktop && preview && <QuoteDialog preview={preview} fields={fields} close={() => show(undefined)} />}
    </Inbox.Provider>
  )
}

function QuoteDialog({ preview, fields, close }: { preview: Preview; fields: Fields; close: () => void }) {
  const [index, select] = useState(preview.choices.length === 1 ? 0 : -1)
  const [text, edit] = useState(preview.text)
  const [comment, annotate] = useState('')
  const [stale, changed] = useState(false)
  const to = preview.choices[index]
  const selection = browserSelection({ host: preview.host, text })
  const next =
    to && selection
      ? appendSelection(to.previous, selection, !!to.reply, comment, t('网页摘录', 'Web excerpt'))
      : ''
  const over =
    !!to &&
    (to.reply
      ? new TextEncoder().encode(next).length > 1024 * 1024
      : next.length > (to.limit ?? to.field.maxLength))
  function apply() {
    if (!to || !next || over || stale) return
    const field = to.field
    const target = fields.get(field)
    if (!target || !available(field) || target.label !== to.label || field.value !== to.previous)
      return changed(true)
    target.insert(next)
    close()
    requestAnimationFrame(() => {
      if (!field.isConnected) return
      field.focus()
      field.setSelectionRange(next.length, next.length)
      field.scrollIntoView({ block: 'nearest' })
    })
  }

  return (
    <Modal title={t('引用网页选段', 'Quote selection')} close={close}>
      <div className="browser-quote">
        <div className="quote-origin">
          <Globe />
          <b className="quote-host" dir="ltr">
            {preview.host}
          </b>
          <small>
            {text.length} / {maxSelection}
          </small>
        </div>
        <textarea
          className="quote-text"
          rows={5}
          value={text}
          maxLength={maxSelection}
          aria-label={t('选中文字', 'Selected text')}
          onChange={(e) => edit(e.target.value)}
        />
        {preview.choices.length > 1 ? (
          <select
            value={index}
            aria-label={t('填入位置', 'Destination')}
            onChange={(e) => select(Number(e.target.value))}
          >
            <option value={-1} disabled>
              {t('选择要回填的步骤', 'Choose a reply step')}
            </option>
            {preview.choices.map(({ label }, i) => (
              <option value={i} key={i}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <div className="quote-destination">
            {t('填入', 'Add to')} · {to.label}
          </div>
        )}
        {to && !to.reply && (
          <textarea
            className="quote-comment"
            rows={2}
            aria-label={t('补充说明', 'Comment')}
            placeholder={t(
              '想让模型对这段话做什么？（可选）',
              'What should the model do with this excerpt? (optional)',
            )}
            maxLength={2000}
            value={comment}
            onChange={(e) => annotate(e.target.value)}
          />
        )}
        <small>
          {to?.reply || !to
            ? t(
                '仅追加选中文字。核对回复后，再手动提交。',
                'Only the text is appended. Review the reply before submitting.',
              )
            : t(
                '选段和来源域名会加入草稿，确认发送前请检查敏感信息。',
                'The excerpt and hostname will go into your draft. Check for sensitive details before sending.',
              )}
        </small>
        {(over || stale) && (
          <small role="alert" className="error">
            {stale
              ? t(
                  '输入框已变更，请关闭后重新引用。',
                  'The editor changed. Close this dialog and select the text again.',
                )
              : t(
                  '加入后会超过输入上限，请缩短内容。',
                  'This would exceed the input limit. Shorten the excerpt or comment.',
                )}
          </small>
        )}
        <div className="actions">
          <button className="outline quote-cancel" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button className="primary quote-apply" disabled={!next || over || stale} onClick={apply}>
            {to?.reply ? t('填入回复', 'Insert reply') : t('加入草稿', 'Add to draft')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
