import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import type { Selection } from '../shared/browser-quote.mjs'
import { t } from './i18n'
import { onDemand } from './onDemand'

const QuoteDialog = onDemand(() => import('./QuoteDialog').then((m) => m.default))

type Target = { label: string; insert: (text: string) => void; reply?: boolean; limit?: number }
export type Fields = Map<HTMLTextAreaElement, Target>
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

export function available(field: HTMLTextAreaElement) {
  return field.isConnected && !field.disabled && !field.readOnly && !!field.getClientRects().length
}

type Destination = Target & { field: HTMLTextAreaElement; previous: string }
export type Preview = Selection & { choices: Destination[] }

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
    let revision = 0
    async function receive(event: Event) {
      const current = ++revision
      const { host, text } = (event as CustomEvent).detail ?? {}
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
      // Load source classification only when quoting. Keep the original targets
      // so a focus change while loading cannot transfer text to another editor.
      try {
        const { browserSelection } = await import('../shared/browser-quote.mjs')
        const selected = browserSelection({ host, text })
        if (selected && current === revision && !document.querySelector('dialog[open]'))
          show({ ...selected, choices })
      } catch {
        if (current === revision)
          notify(t('无法加载引用工具，请重试。', 'Could not load the quote tool. Try again.'))
      }
    }
    window.addEventListener('concentus:quote', receive)
    return () => {
      revision++
      window.removeEventListener('concentus:quote', receive)
    }
  }, [desktop, fields, notify])
  return (
    <Inbox.Provider value={desktop ? fields : null}>
      {children}
      {desktop && preview && <QuoteDialog preview={preview} fields={fields} close={() => show(undefined)} />}
    </Inbox.Provider>
  )
}
