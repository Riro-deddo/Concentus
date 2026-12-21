function withSelection(draft, selected) {
  // A removed role must not silently return when its model is selected again.
  const keep = (id) => (draft.selected.includes(id) && selected.includes(id) ? id : undefined)
  return { ...draft, selected, lead: keep(draft.lead), reviewer: keep(draft.reviewer) }
}

export function comboMode(draft, mode) {
  const compare = mode === 'compare'
  return {
    ...withSelection(draft, mode === 'single' ? draft.selected.slice(0, 1) : draft.selected),
    mode: compare ? 'parallel' : mode,
    compare,
  }
}

export function comboToggle(draft, id) {
  if (!draft.slots.some((slot) => slot.id === id)) return draft
  if (draft.mode === 'single') return withSelection(draft, [id])
  if (draft.selected.includes(id))
    return withSelection(
      draft,
      draft.selected.filter((key) => key !== id),
    )
  if (draft.selected.length >= 6) return draft
  return withSelection(draft, [...draft.selected, id])
}

export function comboMove(draft, index, by) {
  if (draft.mode !== 'relay' || !Number.isInteger(index) || (by !== -1 && by !== 1)) return draft
  const target = index + by
  if (Math.min(index, target) < 0 || Math.max(index, target) >= draft.selected.length) return draft
  const selected = draft.selected.slice()
  selected.splice(target, 0, selected.splice(index, 1)[0])
  return withSelection(draft, selected)
}
