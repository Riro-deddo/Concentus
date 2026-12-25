function withSelection(draft, selected) {
  // A removed role must not silently return when its model is selected again.
  const keep = (id) => (draft.selected.includes(id) && selected.includes(id) ? id : undefined)
  return { ...draft, selected, lead: keep(draft.lead), reviewer: keep(draft.reviewer) }
}

export function comboMode(draft, mode) {
  const compare = mode === 'compare'
  return {
    ...withSelection(draft, mode === 'single' ? draft.selected.slice(0, 1) : draft.selected),
    mode: compare || mode === 'auto' ? 'parallel' : mode,
    ...(mode === 'auto'
      ? { auto: true, lead: undefined, reviewer: undefined, callBudget: undefined }
      : draft.auto
        ? { auto: undefined, live: true, rounds: 2 }
        : {}),
    compare,
    // Blind review is opt-in. Its fixed round count is not an ordinary discussion preference.
    ...(draft.blind &&
      mode !== 'parallel' && {
        blind: undefined,
        live: undefined,
        rounds: undefined,
        callBudget: undefined,
      }),
  }
}

export function discussionChoice(value) {
  if (value === 'blind') return { blind: true, live: false, rounds: 1, callBudget: undefined }
  if (!/^(?:0|(?:live-)?[1-3])$/.test(value)) throw Error('请重新选择讨论方式。')
  return { blind: undefined, live: value.startsWith('live-'), rounds: Number(value.replace('live-', '')) }
}

export function comboToggle(draft, id) {
  if (!draft.slots.some((slot) => slot.id === id)) return draft
  if (draft.mode === 'single') return withSelection(draft, [id])
  if (draft.selected.includes(id))
    return withSelection(
      draft,
      draft.selected.filter((key) => key !== id),
    )
  return withSelection(draft, [...draft.selected, id])
}

export function comboMove(draft, index, by) {
  if ((!draft.auto && draft.mode !== 'relay') || !Number.isInteger(index) || (by !== -1 && by !== 1))
    return draft
  const target = index + by
  if (Math.min(index, target) < 0 || Math.max(index, target) >= draft.selected.length) return draft
  const selected = draft.selected.slice()
  selected.splice(target, 0, selected.splice(index, 1)[0])
  return withSelection(draft, selected)
}
