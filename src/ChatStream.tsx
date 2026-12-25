import { ArrowDown } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from './i18n'

export type SendOrigin = { id: string; parent?: string; box?: DOMRect; questionTop?: number }

// Let the transcript scroll independently of the input, side panel and browser.
// A single scroll owner handles every mode, including the live discussion.
export function ChatStream({
  id,
  origin,
  children,
  composer,
  active,
}: {
  id: string
  origin?: SendOrigin
  children: ReactNode
  composer: ReactNode
  active: boolean
}) {
  const list = useRef<HTMLDivElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  const following = useRef(true)
  const end = () => {
    const el = list.current!
    following.current = true
    el.scrollTop = el.scrollHeight
    setAway(false)
  }

  useLayoutEffect(() => {
    const el = list.current!
    const flow = el.firstElementChild as HTMLElement
    const latest = flow.querySelector<HTMLElement>('.chat-latest')!
    const field = dock.current!.querySelector<HTMLTextAreaElement>('.composer textarea')
    const box = dock.current!.querySelector<HTMLElement>('.composer')
    let lastTop = el.scrollTop
    const measure = () => {
      lastTop = el.scrollTop
      following.current = el.scrollHeight - el.clientHeight - lastTop < 32
      setAway(!following.current)
    }
    // A scroll event from the last paint can arrive after the next chunk.
    // Only a change in reading position is evidence that the reader moved.
    const track = () => {
      if (el.scrollTop !== lastTop) measure()
    }

    // On opening a saved task, start at its question. On a follow-up, keep
    // the previous reply in view above the new question.
    el.scrollTop = latest.getBoundingClientRect().top - flow.getBoundingClientRect().top
    measure()
    if (active && origin?.box && field && !document.querySelector('dialog[open]')) {
      if (matchMedia('(pointer: fine)').matches) field.focus({ preventScroll: true })
      const before = origin.box
      if (box && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // Keep the preceding message visually anchored when the new one is
        // appended. Respect reduced motion and avoid flying through a long log.
        const last = flow.querySelector('.earlier-turns > div:last-child > .user-message')
        if (last && origin.questionTop !== undefined) {
          const distance = origin.questionTop - last.getBoundingClientRect().top
          if (distance > 4 && distance < el.clientHeight * 0.8) {
            flow.animate([{ transform: 'translateY(' + distance + 'px)' }, { transform: 'translateY(0)' }], {
              duration: 200,
              easing: 'cubic-bezier(.2,.72,.28,1)',
            })
          }
        }
        const after = box.getBoundingClientRect()
        const delta = before.bottom - after.bottom
        if (Math.abs(delta) > 4 && before.bottom > 0 && before.top < innerHeight)
          dock.current!.animate(
            [{ transform: 'translateY(' + delta + 'px)' }, { transform: 'translateY(0)' }],
            { duration: 240, easing: 'cubic-bezier(.22,.8,.24,1)' },
          )
      }
    }
    let height = flow.offsetHeight
    const resize = new ResizeObserver(() => {
      const next = flow.offsetHeight
      const growth = next - height
      height = next
      if (following.current && window.getSelection()?.isCollapsed !== false) {
        // Some clients deliver an entire long answer at once. Keep its
        // beginning visible instead of skipping straight to the last line.
        if (growth < el.clientHeight * 0.8 || flow.querySelector('[data-streaming]'))
          el.scrollTop = el.scrollHeight
      }
      measure()
    })
    resize.observe(flow)
    resize.observe(el)
    el.addEventListener('scroll', track, { passive: true })
    return () => {
      resize.disconnect()
      el.removeEventListener('scroll', track)
    }
    // This is an entry transition, never replay it when a stream finishes.
  }, [id])

  return (
    <>
      <div className="chat-viewport">
        <div
          className="chat-scroll"
          ref={list}
          tabIndex={0}
          role="region"
          aria-label={t('对话消息', 'Conversation messages')}
        >
          <div className="chat-flow">{children}</div>
        </div>
        {away && (
          <button
            className="chat-jump"
            onClick={end}
            title={t('回到最新消息', 'Jump to latest')}
            aria-label={t('回到最新消息', 'Jump to latest')}
          >
            <ArrowDown />
          </button>
        )}
      </div>
      <div className="chat-dock" ref={dock}>
        {composer}
      </div>
    </>
  )
}
