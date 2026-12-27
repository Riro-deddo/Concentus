import { ArrowDown } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from './i18n'

export type SendOrigin = { id: string; parent?: string; box?: DOMRect; questionTop?: number }

// Survive switching screens in this tab, never a reload. Do not retain a run,
// its messages, a DOM node or clipboard text, including for temporary chats.
type ReplyPosition = { index: number; start: number; end: number; top: number }
type ReadingPosition = { top: number; following: boolean; reply?: ReplyPosition }
const positions = new Map<string, ReadingPosition>()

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
    const saved = positions.get(id)
    let reply = saved?.reply
    function rememberReply(event: Event) {
      const node = event.target
      if (!(node instanceof HTMLTextAreaElement) || !/^reply-\d+$/.test(node.id)) return
      reply = {
        index: Number(node.id.slice(6)),
        start: node.selectionStart,
        end: node.selectionEnd,
        top: node.scrollTop,
      }
    }
    // A handoff textarea scrolls independently. Restore only the same step
    // without focusing it, so returning on a phone won't open the keyboard.
    if (reply) {
      const area = flow.querySelector<HTMLTextAreaElement>('#reply-' + reply.index)
      if (area) {
        area.setSelectionRange(reply.start, reply.end)
        area.scrollTop = reply.top
      } else reply = undefined
    }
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

    // A first visit starts at the question. Return to an existing conversation
    // where the reader left it, even if more output arrived in the background.
    el.scrollTop = saved
      ? saved.following
        ? el.scrollHeight
        : saved.top
      : latest.getBoundingClientRect().top - flow.getBoundingClientRect().top
    measure()
    if (!saved && active && origin?.box && field && !document.querySelector('dialog[open]')) {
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
    flow.addEventListener('scroll', rememberReply, true)
    flow.addEventListener('focusout', rememberReply)
    return () => {
      resize.disconnect()
      el.removeEventListener('scroll', track)
      flow.removeEventListener('scroll', rememberReply, true)
      flow.removeEventListener('focusout', rememberReply)
      // React may already have replaced the child nodes. Save the last
      // measurement for this ID, not the new transcript's scroll position.
      positions.delete(id)
      positions.set(id, { top: lastTop, following: following.current, reply })
      if (positions.size > 64) positions.delete(positions.keys().next().value!)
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
