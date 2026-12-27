import { mergeDraft } from './materialDraft'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Composer, type Draft } from './Composer'
import { reconcileSlots, type Client } from './data'

type Props = Omit<React.ComponentProps<typeof Composer>, 'draft' | 'patch' | 'start' | 'saveFlow'> & {
  turns: Draft['turns']
  initial: () => Draft
  remember: (draft: Draft) => void
  onPending: (pending: boolean) => void
  start: (draft: Draft, patch: (change: Partial<Draft>) => void) => void
  saveFlow: (draft: Draft) => void
}

// Keep this draft separate from New task. It starts with the models and roles
// that produced the result. The parent holds the last edit in memory while
// the user steps away to reconnect a model.
export function FollowUp({ initial, remember, onPending, start, saveFlow, turns, ...props }: Props) {
  // Keep the same textarea and selection while the previous answer completes.
  const [pending, setDraft] = useState(initial)
  // A restored or still visible reply survives clearing the storage preference.
  // Track it without writing it back to the draft cache.
  const hasInput = !!(pending.prompt.trim() || pending.materials?.length)
  useLayoutEffect(() => {
    onPending(hasInput)
    return () => onPending(false)
  }, [hasInput, onPending])
  const draft = { ...pending, turns }
  const { clients }: { clients: Client[] } = props
  useEffect(() => {
    setDraft((d) => ({ ...d, slots: reconcileSlots(d.slots, d.selected, clients) }))
  }, [clients])
  const patch = (change: Partial<Draft>) => {
    const next = mergeDraft(draft, change)
    remember(next)
    setDraft(next)
  }
  return (
    <Composer
      {...props}
      followUp
      draft={draft}
      patch={patch}
      start={() => start(draft, patch)}
      saveFlow={() => saveFlow(draft)}
    />
  )
}
