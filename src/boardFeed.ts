import { useLayoutEffect, useRef, useState } from 'react'

// Filtering is temporary. It must not turn a user following live replies
// into a reader who intentionally scrolled away from the latest message.
export function useBoardFeed(latest?: number) {
  const [query, setQuery] = useState('')
  const [pinned, setPinned] = useState(false)
  const [filter, setFilter] = useState('')
  const filtered = !!query || !!filter || pinned
  const [newPosts, setNewPosts] = useState(false)
  const [target, setTarget] = useState<number>()
  const feed = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const previous = useRef<number>(undefined)
  const position = useRef(0)

  function resetFilters() {
    setQuery('')
    setPinned(false)
    setFilter('')
  }
  function showMessage(id: number) {
    resetFilters()
    setTarget(id)
  }
  function showLatest() {
    resetFilters()
    following.current = true
    setNewPosts(false)
    const el = feed.current
    if (el) el.scrollTop = el.scrollHeight
  }
  function track() {
    const el = feed.current
    if (filtered || !el) return
    position.current = el.scrollTop
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
    if (following.current) setNewPosts(false)
  }
  useLayoutEffect(() => {
    const el = feed.current
    if (!el) return
    if (filtered) el.scrollTop = 0
    else el.scrollTop = following.current ? el.scrollHeight : position.current
  }, [pinned, query, filter])
  useLayoutEffect(() => {
    const el = feed.current
    if (!el) return
    if (!filtered && following.current) {
      el.scrollTop = el.scrollHeight
      setNewPosts(false)
    } else if (latest && latest > (previous.current ?? latest)) setNewPosts(true)
    if (target) {
      const node = el.querySelector<HTMLElement>('[data-message="' + target + '"]')
      node?.focus({ preventScroll: true })
      node?.scrollIntoView({ block: 'nearest' })
      track()
      setTarget(undefined)
    }
    previous.current = latest
  }, [latest, filtered, target])
  return {
    feed,
    query,
    setQuery,
    filter,
    setFilter,
    pinned,
    setPinned,
    filtered,
    track,
    newPosts,
    showLatest,
    showMessage,
    resetFilters,
  }
}
