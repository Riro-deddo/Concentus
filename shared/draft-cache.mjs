// Keep consent separate from history, settings and saved model combinations.
export const preferenceKey = 'concentus:keep-drafts:v1'
const prefix = 'concentus:draft:v1:'
const lifetime = 7 * 24 * 60 * 60 * 1000

export function draftCache(storage, now = Date.now) {
  function enabled() {
    try {
      return storage.getItem(preferenceKey) === 'yes'
    } catch {
      return false
    }
  }
  function drop(id) {
    try {
      storage.removeItem(prefix + id)
    } catch {
      // Storage may have been disabled by the browser.
    }
  }
  function record(id) {
    const raw = storage.getItem(prefix + id)
    if (raw === null) return
    try {
      const record = JSON.parse(raw)
      if (Number.isFinite(record.expires) && record.expires > now()) return record
    } catch {
      // Ignore malformed records without affecting other drafts.
    }
    drop(id)
  }
  function read(id) {
    try {
      if (enabled()) return record(id)?.value
    } catch {
      // An unavailable store must not be treated as an empty draft.
    }
  }
  function keys() {
    // Removing even one item can reorder the remaining Storage keys.
    const names = []
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i)
      if (name?.startsWith(prefix)) names.push(name)
    }
    return names
  }
  function sweep(clear = false) {
    const purge = clear || storage.getItem(preferenceKey) !== 'yes'
    let next
    for (const key of keys()) {
      if (purge) storage.removeItem(key)
      else {
        const expires = record(key.slice(prefix.length))?.expires
        if (expires !== undefined && (next === undefined || expires < next)) next = expires
      }
    }
    if (purge && keys().length) throw Error('Draft cleanup incomplete')
    return next
  }
  function setEnabled(on) {
    try {
      if (on) {
        if (storage.getItem(preferenceKey) !== 'yes') sweep(true)
        storage.setItem(preferenceKey, 'yes')
      } else {
        sweep(true)
        storage.removeItem(preferenceKey)
      }
      return true
    } catch {
      return false
    }
  }
  function save(id, value) {
    if (!enabled()) return false
    try {
      storage.setItem(prefix + id, JSON.stringify({ expires: now() + lifetime, value }))
      return true
    } catch {
      return false
    }
  }
  return { enabled, setEnabled, save, read, drop, sweep }
}

// A draft may be half configured. Keep the selected routes, never the full
// account catalog, reply history, current run or a previous approval.
export function portableDraft(input, providers) {
  if (
    !input ||
    typeof input.prompt !== 'string' ||
    input.prompt.length > 12000 ||
    !['single', 'parallel', 'relay'].includes(input.mode) ||
    typeof input.demo !== 'boolean' ||
    !Array.isArray(input.selected) ||
    !Array.isArray(input.slots)
  )
    return
  const byId = new Map(input.slots.map((s) => [s?.id, s]))
  const selected = [...new Set(input.selected)]
  if (selected.length !== input.selected.length) return
  const slots = []
  for (const id of selected) {
    const s = byId.get(id)
    if (
      typeof id !== 'string' ||
      !s ||
      typeof s.provider !== 'string' ||
      !Object.hasOwn(providers, s.provider) ||
      typeof s.model !== 'string' ||
      (s.policy !== undefined && !['fixed', 'latest', 'smart', 'value', 'domestic'].includes(s.policy))
    )
      return
    slots.push({
      id,
      provider: s.provider,
      model: s.model,
      instruction: '',
      policy: s.policy,
      ...(Number.isFinite(s.budget) && { budget: s.budget }),
    })
  }
  const { prompt, mode, demo } = input
  const copy = { prompt, mode, demo, slots, selected }
  // A reminder is sufficient. Never persist cards, names, counts or recipients.
  if (input.missingCards === true || (Array.isArray(input.materials) && input.materials.length))
    copy.missingCards = true
  // Retain an explicit author-only selection, never consent to wider sharing.
  if (mode === 'single' && input.shareAnswers === false) copy.shareAnswers = false
  if (Array.isArray(input.excludedRounds) && input.excludedRounds.every(Number.isSafeInteger))
    copy.excludedRounds = [...new Set(input.excludedRounds)]
  if (input.auto === true && mode === 'parallel' && !input.compare && !input.blind) copy.auto = true
  for (const key of ['compare', 'live', 'blind']) if (typeof input[key] === 'boolean') copy[key] = input[key]
  for (const key of ['lead', 'reviewer']) if (selected.includes(input[key])) copy[key] = input[key]
  for (const key of ['callBudget', 'rounds', 'tokenLimit'])
    if (Number.isSafeInteger(input[key]) && input[key] >= 0) copy[key] = input[key]
  if (
    Array.isArray(input.answerSelection) &&
    input.answerSelection.every((n) => Number.isSafeInteger(n) && n > 0)
  )
    copy.answerSelection = [...new Set(input.answerSelection)]
  return copy
}
